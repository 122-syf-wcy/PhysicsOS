import { createCliAgent } from './cli-agent.mjs'
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream'
import { createActionRuntime } from './action-runtime.mjs'
import { pythonCallbacks, pythonCallbacksV2, pythonModelRoundV3 } from './callback.mjs'
import {
  Fault, hasFields, isBoundedText, isDecimal, isId, matchesToolArguments, MAX_MODEL_ROUNDS, MAX_TOOL_CALLS, TOOL_NAME,
  V2_MAX_MODEL_ROUNDS, V2_MAX_TOOL_CALLS, V3_MAX_MODEL_ROUNDS, V3_MAX_TOOL_CALLS,
  V4_MAX_MODEL_ROUNDS, V4_MAX_TOOL_CALLS,
} from './protocol.mjs'

const MODEL_TRANSPORT = 'physicsos-python'
const COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
const EMPTY_USAGE = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { ...COST, total: 0 } }

function callbackModel({ id, contextWindow, maxOutputTokens }) {
  return {
    id, name: id, api: MODEL_TRANSPORT, provider: MODEL_TRANSPORT,
    baseUrl: '', input: ['text'], reasoning: false, cost: COST, contextWindow, maxTokens: maxOutputTokens,
  }
}

function pendingAssistant(model) {
  return {
    role: 'assistant', model: model.id, api: model.api, provider: model.provider,
    timestamp: Date.now(), usage: EMPTY_USAGE, stopReason: 'pending', content: [],
  }
}

async function promptForResult(agent, prompt, signal, getFailure, readResult) {
  const abort = () => agent.abort()
  signal.addEventListener('abort', abort, { once: true })
  try {
    signal.throwIfAborted()
    await agent.prompt(prompt)
    signal.throwIfAborted()
    const failure = getFailure()
    if (failure) throw failure
    return readResult(agent.state.messages.at(-1))
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

function promptForDraft(agent, prompt, signal, getFailure) {
  return promptForResult(agent, prompt, signal, getFailure, final => {
    if (final?.role !== 'assistant' || final.stopReason !== 'stop') throw new Fault('PI_INTERNAL_ERROR')
    const text = final.content.filter(block => block.type === 'text').map(block => block.text).join('')
    if (!text.trim()) throw new Fault('MODEL_INCOMPLETE')
    return text
  })
}

function draft(text, receiptId) {
  // The optional machine-readable suffix belongs to the draft, not to the tool's evidence.
  const trimmed = text.trimEnd()
  const marker = '\n```physicsos-claims'
  const start = trimmed.lastIndexOf(marker)
  if (start < 0 || !trimmed.endsWith('\n```')) return { text, claims: [] }
  const newline = trimmed.indexOf('\n', start + marker.length)
  const markerEnd = trimmed.slice(start + marker.length, newline)
  if (newline < 0 || (markerEnd !== '' && markerEnd !== '\r')) return { text, claims: [] }
  const prose = trimmed.slice(0, start).trimEnd()
  const claimsJson = trimmed.slice(newline + 1, -4)
  if (!prose.trim() || Buffer.byteLength(claimsJson) > 2048) return { text, claims: [] }
  try {
    const value = JSON.parse(claimsJson)
    if (hasFields(value, 'claims') && Array.isArray(value.claims) && value.claims.length === 1) {
      const [claim] = value.claims
      if (hasFields(claim, 'quantity', 'value', 'unit', 'receiptId') && claim.quantity === 'common_velocity'
        && isDecimal(claim.value) && claim.unit === 'm/s' && (claim.receiptId === null || claim.receiptId === receiptId)) {
        return { text: prose, claims: [claim] }
      }
    }
  } catch {
    // A claim that cannot be extracted is not evidence; Python still performs verification.
  }
  return { text: prose, claims: [] }
}

export async function runTurn({ origin, runId, input, signal, progress, cliPool }) {
  const callbacks = pythonCallbacks(origin, runId, input.runTicket)
  const model = callbackModel(input.model)
  let rounds = 0
  let toolCalls = 0
  let allowedCallId
  let completedCallId
  let receiptId
  let failure
  const recordFailure = error => {
    failure ??= error instanceof Fault ? error : new Fault('PI_INTERNAL_ERROR')
    return failure
  }

  const allowsTool = (id, args) => !signal.aborted && !failure && rounds === 1 && toolCalls < MAX_TOOL_CALLS
    && isId(id) && id === allowedCallId && hasFields(args)
  const tool = {
    name: TOOL_NAME, label: 'Verify the bound collision', description: 'Ask Python to verify the confirmed collision.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    async execute(id, args, agentSignal) {
      try {
        const actionSignal = agentSignal ? AbortSignal.any([signal, agentSignal]) : signal
        actionSignal.throwIfAborted()
        if (!allowsTool(id, args)) throw new Fault('PI_TOOL_CALL_REJECTED')
        toolCalls++
        progress('tool')
        const result = await callbacks.tool(id, actionSignal)
        actionSignal.throwIfAborted()
        completedCallId = id
        receiptId = result.receiptId
        return { content: [{ type: 'text', text: JSON.stringify(result) }], details: result }
      } catch (error) {
        return { content: [{ type: 'text', text: recordFailure(error).code }], details: {}, isError: true, terminate: true }
      }
    },
  }

  const agent = createCliAgent({
    initialState: { model, tools: [tool] },
    toolExecution: 'sequential',
    beforeToolCall: async ({ toolCall, args, assistantMessage }) => {
      if (assistantMessage.stopReason === 'toolUse' && toolCall.name === TOOL_NAME
        && allowsTool(toolCall.id, toolCall.arguments) && hasFields(args)) return
      recordFailure(new Fault('PI_TOOL_CALL_REJECTED'))
      return { block: true, terminate: true, reason: 'PI_TOOL_CALL_REJECTED' }
    },
    finishTurn: () => failure || signal.aborted ? { action: 'end' } : undefined,
    streamFn: (_model, context, options) => {
      const events = createAssistantMessageEventStream()
      const message = pendingAssistant(model)
      const actionSignal = options?.signal ? AbortSignal.any([signal, options.signal]) : signal
      events.push({ type: 'start', partial: message })
      async function bridge() {
        try {
          actionSignal.throwIfAborted()
          if (failure) throw failure
          if (rounds >= MAX_MODEL_ROUNDS) throw new Fault('MODEL_LIMIT_EXCEEDED')
          let afterToolCallId = null
          if (rounds === 1) {
            const last = context.messages.at(-1)
            if (!completedCallId || last?.role !== 'toolResult' || last.isError
              || last.toolCallId !== completedCallId || last.toolName !== TOOL_NAME) throw new Fault('PI_TOOL_CALL_REJECTED')
            afterToolCallId = completedCallId
          }

          progress('model')
          const result = await callbacks.model(++rounds, afterToolCallId, actionSignal)
          actionSignal.throwIfAborted()
          if (result.stopReason === 'length') throw new Fault('MODEL_LENGTH')
          if (result.stopReason === 'refusal') throw new Fault('MODEL_REFUSAL')
          const content = result.text ? [{ type: 'text', text: result.text }] : []
          let stopReason = 'stop'
          if (result.stopReason === 'tool_use') {
            const [call] = result.toolCalls
            if (rounds !== 1 || result.toolCalls.length !== 1 || !hasFields(call, 'id', 'name', 'arguments')
              || !isId(call.id) || call.name !== TOOL_NAME || !hasFields(call.arguments)) throw new Fault('PI_TOOL_CALL_REJECTED')
            allowedCallId = call.id
            content.push({ type: 'toolCall', id: call.id, name: TOOL_NAME, arguments: {} })
            stopReason = 'toolUse'
          } else {
            if (result.toolCalls.length !== 0) throw new Fault('MODEL_PROTOCOL_ERROR')
            if (!result.text.trim()) throw new Fault('MODEL_INCOMPLETE')
          }
          events.push({ type: 'done', reason: stopReason, message: { ...message, content, stopReason } })
        } catch (error) {
          const errorMessage = recordFailure(error).code
          const reason = actionSignal.aborted ? 'aborted' : 'error'
          events.push({ type: 'error', reason, error: { ...message, stopReason: reason, errorMessage } })
        } finally {
          events.end()
        }
      }
      void bridge()
      return events
    },
  }, signal, cliPool)

  const result = draft(await promptForDraft(agent, input.prompt, signal, () => failure), receiptId)
  if (!isBoundedText(result.text)) throw new Fault('PI_DRAFT_TOO_LARGE')
  return result
}

function selectRecentContext({ items, tokenBudget }, version) {
  const selected = new Set()
  let remaining = tokenBudget
  const newestFirst = items.toReversed()
  const priorities = version === 4 ? ['material', 'memory', 'turn', 'summary'] : ['turn', 'summary']
  // Include all required materials even if they do not fit, so validation fails closed on the budget.
  for (const kind of priorities) {
    for (const item of newestFirst) {
      if (item.kind !== kind || (kind !== 'material' && item.estimatedTokens > remaining)) continue
      remaining -= item.estimatedTokens
      selected.add(item.id)
    }
  }
  return items.filter(item => selected.has(item.id)).map(item => item.id)
}

function checkedContextIds(ids, items, remaining, version) {
  const selected = new Set()
  const invalid = new Fault('PI_CONTEXT_SELECTION_INVALID')
  if (!Array.isArray(ids) || ids.length > items.size) throw invalid
  for (const id of ids) {
    const item = items.get(id)
    if (!item || selected.has(id)) throw invalid
    if (item.estimatedTokens > remaining) throw new Fault('PI_CONTEXT_BUDGET_EXCEEDED')
    remaining -= item.estimatedTokens
    selected.add(id)
  }
  if (version !== 4) return [...selected]

  const ordered = []
  for (const { id, kind } of items.values()) {
    if (selected.has(id)) ordered.push(id)
    else if (kind === 'material') throw invalid
  }
  return ordered
}

export async function runTurnV2({ origin, runId, input, signal, progress, selectContext, cliPool }, version = 2) {
  const { manifest } = input
  const items = new Map(manifest.items.map(item => [item.id, item]))
  const select = selectContext === undefined ? offered => selectRecentContext(offered, version) : selectContext
  const callbacks = pythonCallbacksV2(origin, runId, input.runTicket, version)
  const model = callbackModel(input.model)
  const maxModelRounds = version === 4 ? V4_MAX_MODEL_ROUNDS : V2_MAX_MODEL_ROUNDS
  const maxToolCalls = version === 4 ? V4_MAX_TOOL_CALLS : V2_MAX_TOOL_CALLS
  const actions = createActionRuntime({
    signal, progress, limits: { model: maxModelRounds, tool: maxToolCalls },
    capabilities: {
      model: new Map([['dialogue', {
        validate: ({ arguments: args }) => hasFields(args, 'round', 'contextIds', 'afterToolCallIds'),
        invoke: ({ arguments: { round, contextIds, afterToolCallIds } }, actionSignal) => callbacks.model(
          round, { afterToolCallIds, manifestId: manifest.manifestId, contextIds }, actionSignal,
        ),
        accept(result) {
          if (result.stopReason === 'length') throw new Fault('MODEL_LENGTH')
          if (result.stopReason === 'refusal') throw new Fault('MODEL_REFUSAL')
          return result
        },
      }]]),
      tool: new Map(input.tools.map(({ name, parameters }) => [name, {
        validate: ({ arguments: args }) => matchesToolArguments(args, parameters),
        invoke: callbacks.tool,
      }])),
    },
  })
  let rounds = 0
  let prepared
  let failure
  const recordFailure = error => {
    failure ??= error instanceof Fault ? error : new Fault('PI_INTERNAL_ERROR')
    return failure
  }

  const tools = input.tools.map(definition => ({
    ...definition, label: definition.name,
    async execute(id, args, agentSignal) {
      try {
        if (failure) throw failure
        const actionSignal = agentSignal ? AbortSignal.any([signal, agentSignal]) : signal
        const text = await actions.execute('tool', { id, name: definition.name, arguments: args }, actionSignal)
        return { content: [{ type: 'text', text }], details: {} }
      } catch (error) {
        return { content: [{ type: 'text', text: recordFailure(error).code }], details: {}, isError: true, terminate: true }
      }
    },
  }))

  function completedBatchIds(messages) {
    if (rounds === 0) return []
    const batch = actions.completed('tool')
    const start = messages.length - batch.length
    const assistant = messages[start - 1]
    if (assistant?.role !== 'assistant' || assistant.stopReason !== 'toolUse') {
      throw new Fault('PI_TOOL_CALL_REJECTED')
    }
    return batch.map(({ id, name }, index) => {
      const result = messages[start + index]
      if (result?.role !== 'toolResult' || result.isError || result.toolCallId !== id || result.toolName !== name) {
        throw new Fault('PI_TOOL_CALL_REJECTED')
      }
      return result.toolCallId
    })
  }

  const spec = {
    initialState: { model, tools },
    toolExecution: 'sequential',
    async prepareRequest(actionSignal) {
      try {
        actionSignal.throwIfAborted()
        if (failure) throw failure
        if (rounds >= maxModelRounds) throw new Fault('MODEL_LIMIT_EXCEEDED')
        const round = rounds + 1
        let ids
        try {
          ids = await select(manifest, { round, signal: actionSignal })
        } catch {
          throw new Fault('PI_CONTEXT_SELECTION_FAILED')
        }
        actionSignal.throwIfAborted()
        prepared = { round, contextIds: checkedContextIds(ids, items, manifest.tokenBudget, version) }
      } catch (error) {
        recordFailure(error)
      }
    },
    finishTurn: () => failure || signal.aborted ? { action: 'end' } : undefined,
    streamFn: (_model, context, options) => {
      const events = createAssistantMessageEventStream()
      const message = pendingAssistant(model)
      const actionSignal = options?.signal ? AbortSignal.any([signal, options.signal]) : signal
      events.push({ type: 'start', partial: message })
      async function bridge() {
        try {
          actionSignal.throwIfAborted()
          if (failure) throw failure
          if (prepared?.round !== rounds + 1) throw new Fault('PI_INTERNAL_ERROR')
          const { round, contextIds } = prepared
          prepared = undefined
          const afterToolCallIds = completedBatchIds(context.messages)
          const call = { id: `round-${round}`, name: 'dialogue', arguments: { round, contextIds, afterToolCallIds } }
          actions.offer('model', [call], afterToolCallIds)
          rounds = round
          // Python resolves the chosen IDs and its own saved tool results; no transcript leaves Pi.
          const result = await actions.execute('model', call, actionSignal)
          const content = result.text ? [{ type: 'text', text: result.text }] : []
          let stopReason = 'stop'
          if (result.stopReason === 'tool_use') {
            if (version === 4 && tools.length === 0) throw new Fault('PI_TOOL_CALL_REJECTED')
            if (rounds >= maxModelRounds) throw new Fault('MODEL_LIMIT_EXCEEDED')
            // Pi Core may coerce tool inputs; offer the untouched batch for validation.
            actions.offer('tool', result.toolCalls, [call.id])
            content.push(...result.toolCalls.map(tool => ({ type: 'toolCall', ...tool })))
            stopReason = 'toolUse'
          } else {
            if (result.toolCalls.length !== 0) throw new Fault('MODEL_PROTOCOL_ERROR')
            if (!result.text.trim()) throw new Fault('MODEL_INCOMPLETE')
          }
          events.push({ type: 'done', reason: stopReason, message: { ...message, content, stopReason } })
        } catch (error) {
          const errorMessage = recordFailure(error).code
          const reason = actionSignal.aborted ? 'aborted' : 'error'
          events.push({ type: 'error', reason, error: { ...message, stopReason: reason, errorMessage } })
        } finally {
          events.end()
        }
      }
      void bridge()
      return events
    },
  }
  const agent = createCliAgent(spec, signal, cliPool)

  const text = await promptForDraft(agent, input.prompt, signal, () => failure)
  if (!isBoundedText(text)) throw new Fault('PI_DRAFT_TOO_LARGE')
  return { text, claims: [] }
}

export function runTurnV4(options) {
  return runTurnV2(options, 4)
}

const VIZ_SUBMIT = 'viz_submit'

export async function runTurnV3({ origin, runId, input, signal, progress, cliPool }) {
  const model = callbackModel(input.model)
  let modelRounds = 0
  let offeredId
  let proposedId
  let failure
  const recordFailure = error => {
    failure ??= error instanceof Fault ? error : new Fault('PI_INTERNAL_ERROR')
    return failure
  }

  const allowsTool = (id, args) => !signal.aborted && !failure && !proposedId
    && isId(id) && id === offeredId && hasFields(args)
  const tool = {
    name: VIZ_SUBMIT, label: 'Propose a visualization', description: 'Propose a new standalone teaching animation.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    async execute(id, args, agentSignal) {
      try {
        const actionSignal = agentSignal ? AbortSignal.any([signal, agentSignal]) : signal
        actionSignal.throwIfAborted()
        if (!allowsTool(id, args)) throw new Fault('PI_TOOL_CALL_REJECTED')
        progress('tool')
        // This records only a local proposal. Python owns submission after the turn is frozen.
        proposedId = id
        return { content: [{ type: 'text', text: 'proposal_recorded' }], details: {}, terminate: true }
      } catch (error) {
        return { content: [{ type: 'text', text: recordFailure(error).code }], details: {}, isError: true, terminate: true }
      }
    },
  }

  const agent = createCliAgent({
    initialState: { model, tools: [tool] },
    toolExecution: 'sequential',
    beforeToolCall: ({ toolCall, args, assistantMessage }) => {
      if (assistantMessage.stopReason === 'toolUse' && toolCall.name === VIZ_SUBMIT
        && allowsTool(toolCall.id, toolCall.arguments) && hasFields(args)) return
      recordFailure(new Fault('PI_TOOL_CALL_REJECTED'))
      return { block: true, terminate: true, reason: 'PI_TOOL_CALL_REJECTED' }
    },
    finishTurn: () => failure || signal.aborted ? { action: 'end' } : undefined,
    streamFn: (_model, _context, options) => {
      const events = createAssistantMessageEventStream()
      const message = pendingAssistant(model)
      const actionSignal = options?.signal ? AbortSignal.any([signal, options.signal]) : signal
      events.push({ type: 'start', partial: message })
      async function bridge() {
        try {
          actionSignal.throwIfAborted()
          if (failure) throw failure
          if (modelRounds >= V3_MAX_MODEL_ROUNDS) throw new Fault('MODEL_LIMIT_EXCEEDED')
          modelRounds++
          progress('model')
          const result = await pythonModelRoundV3(origin, runId, input.runTicket, actionSignal)
          actionSignal.throwIfAborted()
          if (result.stopReason === 'length') throw new Fault('MODEL_LENGTH')
          if (result.stopReason === 'refusal') throw new Fault('MODEL_REFUSAL')

          const content = []
          let stopReason = 'stop'
          if (result.stopReason === 'tool_use') {
            if (result.toolCalls.length > V3_MAX_TOOL_CALLS) throw new Fault('PI_TOOL_LIMIT_EXCEEDED')
            const [call] = result.toolCalls
            // Validate the wire arguments before Pi can coerce them or execute any call.
            if (!hasFields(call, 'id', 'name', 'arguments') || !isId(call.id)
              || call.name !== VIZ_SUBMIT || !hasFields(call.arguments)) throw new Fault('PI_TOOL_CALL_REJECTED')
            offeredId = call.id
            content.push({ type: 'toolCall', id: offeredId, name: VIZ_SUBMIT, arguments: {} })
            stopReason = 'toolUse'
          } else if (result.toolCalls.length !== 0) {
            throw new Fault('MODEL_PROTOCOL_ERROR')
          }
          events.push({ type: 'done', reason: stopReason, message: { ...message, content, stopReason } })
        } catch (error) {
          const errorMessage = recordFailure(error).code
          const reason = actionSignal.aborted ? 'aborted' : 'error'
          events.push({ type: 'error', reason, error: { ...message, stopReason: reason, errorMessage } })
        } finally {
          events.end()
        }
      }
      void bridge()
      return events
    },
  }, signal, cliPool)

  return promptForResult(agent, input.prompt, signal, () => failure, final => {
    if (proposedId && final?.role === 'toolResult' && final.isError === false
      && final.toolCallId === proposedId && final.toolName === VIZ_SUBMIT) return { text: VIZ_SUBMIT, claims: [] }
    if (!offeredId && final?.role === 'assistant' && final.stopReason === 'stop') return { text: 'declined', claims: [] }
    throw new Fault('PI_INTERNAL_ERROR')
  })
}
