import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { Fault, hasFields, isDecimal, isId, isWireText, matchesMediaType, parseJson, readJson, TOOL_NAME } from './protocol.mjs'

const NDJSON = 'application/x-ndjson'
const JSON_TYPE = 'application/json'
const MAX_ROUND_BYTES = 1024 * 1024
const MAX_FRAME_BYTES = 256 * 1024
const MAX_ROUND_FRAMES = 8192
const MAX_TOOL_BYTES = 16 * 1024
const MAX_ERROR_BYTES = 8 * 1024
const SAFE_CALLBACK_ERRORS = new Set([
  'MODEL_OUTCOME_UNKNOWN', 'RUN_CONFLICT', 'RUN_DEADLINE_EXCEEDED', 'PROBLEM_SOURCE_CHANGED',
  'PI_LEASE_LOST', 'PI_ACTION_CONFLICT', 'PI_ROUND_IN_PROGRESS', 'PI_TOOL_IN_PROGRESS',
  'PI_TOOL_NOT_OFFERED', 'PI_TOOL_NOT_COMPLETED', 'PI_ROUND_INVALID', 'PI_TICKET_INVALID', 'PI_NOT_CONFIGURED',
])
const TEACHING_CALLBACK_ERRORS = new Set([
  'ATTACHMENT_SOURCE_CHANGED', 'CONTEXT_MEMORY_CHANGED', 'CONTEXT_PROJECT_CHANGED', 'CONTEXT_WINDOW_EXCEEDED',
  'KNOWLEDGE_SOURCE_CHANGED', 'MODEL_CONTEXT_UNAVAILABLE', 'MODEL_ROUTE_UNAVAILABLE',
  'OWNER_AUTHORIZATION_UNAVAILABLE', 'PI_CONTEXT_CHANGED', 'PI_MANIFEST_CHANGED', 'PI_MODEL_UNAVAILABLE',
  'PROBLEM_CONTEXT_TOO_LARGE', 'RUN_INPUT_CHANGED', 'VISUAL_INPUT_LIMIT', 'VISUAL_INPUT_PAGES',
  'VISUAL_INPUT_BUSY', 'VISUAL_INPUT_FORMAT', 'VISUAL_INPUT_UNAVAILABLE', 'VISUAL_RENDERER_UNAVAILABLE',
])
const VERIFICATION_CODES = new Map([
  ['verified', ['OK']],
  ['needs_input', ['CONDITIONS_UNCONFIRMED']],
  ['conflict', ['ENGINE_RESULT_MISMATCH']],
  ['unverified', ['UNSUPPORTED_PROBLEM', 'ENGINE_UNAVAILABLE', 'ENGINE_EVIDENCE_INCOMPLETE']],
])

function safeCode(code, fallback, teaching = false) {
  if (code === 'ROUND_IN_PROGRESS') return 'PI_ROUND_IN_PROGRESS'
  return SAFE_CALLBACK_ERRORS.has(code) || (teaching && TEACHING_CALLBACK_ERRORS.has(code)) ? code : fallback
}

async function httpFailureCode(response, fallback, teaching) {
  if (!matchesMediaType(response, JSON_TYPE)) return fallback
  const invalid = new Fault(fallback)
  try {
    const body = await readJson(response, MAX_ERROR_BYTES, invalid, invalid)
    return safeCode(body?.error?.code, fallback, teaching)
  } catch {
    return fallback
  }
}

async function post(url, ticket, payload, signal, mediaType, failure, consume, teaching = false) {
  const body = JSON.stringify(payload)
  const send = url.protocol === 'https:' ? httpsRequest : httpRequest
  let response
  try {
    signal.throwIfAborted()
    response = await new Promise((resolve, reject) => {
      // A one-shot Node request does not follow redirects, retry, or use a global proxy agent.
      const request = send(url, {
        method: 'POST', signal, agent: false,
        headers: {
          authorization: `Bearer ${ticket}`, accept: mediaType, 'accept-encoding': 'identity',
          'content-type': JSON_TYPE, 'content-length': Buffer.byteLength(body),
        },
      }, resolve)
      request.on('error', reject)
      request.end(body)
    })
    if (response.statusCode !== 200) {
      const fallback = response.statusCode === 409 ? 'PI_CALLBACK_CONFLICT' : failure
      // Do not read a redirect body, and relay only explicitly supported codes from Python errors.
      throw new Fault(response.statusCode >= 400 ? await httpFailureCode(response, fallback, teaching) : fallback)
    }
    return await consume(response)
  } catch (error) {
    signal.throwIfAborted()
    throw error instanceof Fault ? error : new Fault(failure)
  } finally {
    response?.destroy()
  }
}

async function readModelRound(response, onText, teaching = false) {
  const invalid = new Fault('MODEL_PROTOCOL_ERROR')
  if (!matchesMediaType(response, NDJSON) || Number(response.headers['content-length']) > MAX_ROUND_BYTES) throw invalid
  let totalBytes = 0
  let lineBytes = 0
  let parts = []
  let seq = 0
  let terminal
  try {
    for await (const chunk of response) {
      totalBytes += chunk.length
      if (totalBytes > MAX_ROUND_BYTES) throw invalid
      for (let start = 0; start < chunk.length;) {
        if (terminal) throw invalid
        const end = chunk.indexOf(0x0a, start)
        const part = chunk.subarray(start, end < 0 ? chunk.length : end)
        lineBytes += part.length
        if (lineBytes > MAX_FRAME_BYTES) throw invalid
        if (part.length) parts.push(part)
        if (end < 0) break

        const frame = parseJson(Buffer.concat(parts, lineBytes), invalid)
        parts = []
        lineBytes = 0
        start = end + 1
        if (frame === null || typeof frame !== 'object' || frame.seq !== ++seq || seq > MAX_ROUND_FRAMES) throw invalid
        if (frame.type === 'text_delta' && hasFields(frame, 'seq', 'type', 'text') && isWireText(frame.text)) {
          onText?.(frame.text)
        } else if ((frame.type === 'message' && hasFields(frame, 'seq', 'type', 'text', 'toolCalls', 'stopReason')
          && isWireText(frame.text) && Array.isArray(frame.toolCalls)
          && ['stop', 'tool_use', 'length', 'refusal'].includes(frame.stopReason))
          || (frame.type === 'error' && hasFields(frame, 'seq', 'type', 'code')
            && typeof frame.code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(frame.code))) {
          terminal = frame
        } else {
          throw invalid
        }
      }
    }
  } catch (error) {
    throw error instanceof Fault ? error : new Fault('MODEL_INCOMPLETE')
  }
  if (!terminal) throw new Fault('MODEL_INCOMPLETE')
  if (terminal.type === 'error') {
    throw new Fault(safeCode(terminal.code, 'MODEL_CALLBACK_FAILED', teaching))
  }
  return terminal
}

async function readVerification(response) {
  const invalid = new Fault('PI_TOOL_PROTOCOL_ERROR')
  if (!matchesMediaType(response, JSON_TYPE)) throw invalid
  const result = await readJson(response, MAX_TOOL_BYTES, invalid, invalid)
  if (!hasFields(result, 'status', 'code', 'receiptId', 'quantities')
    || !VERIFICATION_CODES.get(result.status)?.includes(result.code) || !Array.isArray(result.quantities)) throw invalid
  if (result.status === 'verified') {
    const [quantity] = result.quantities
    if (!isId(result.receiptId) || result.quantities.length !== 1 || !hasFields(quantity, 'quantity', 'value', 'unit')
      || quantity.quantity !== 'common_velocity' || quantity.unit !== 'm/s' || !isDecimal(quantity.value, 128)) throw invalid
  } else if (result.receiptId !== null || result.quantities.length !== 0) {
    throw invalid
  }
  return result
}

export function pythonCallbacks(origin, runId, ticket) {
  const endpoint = path => new URL(`/internal/agent/v1/runs/${runId}/${path}`, origin)
  return {
    model: (round, afterToolCallId, signal, onText) => post(
      endpoint(`model-rounds/${round}`), ticket, { afterToolCallId }, signal, NDJSON, 'MODEL_CALLBACK_FAILED',
      response => readModelRound(response, onText),
    ),
    tool: (toolCallId, signal) => post(
      endpoint(`tools/${toolCallId}`), ticket, { name: TOOL_NAME, arguments: {} }, signal, JSON_TYPE,
      'PI_TOOL_CALLBACK_FAILED', readVerification,
    ),
  }
}

async function readToolResult(response) {
  const invalid = new Fault('PI_TOOL_PROTOCOL_ERROR')
  if (!matchesMediaType(response, JSON_TYPE)) throw invalid
  const body = await readJson(response, MAX_TOOL_BYTES, invalid, invalid)
  if (!hasFields(body, 'result') || !isWireText(body.result)) throw invalid
  return body.result
}

export function pythonCallbacksV2(origin, runId, ticket, version = 2) {
  const prefix = version === 4 ? '/internal/agent/v4' : '/internal/agent/v2'
  const endpoint = path => new URL(`${prefix}/runs/${runId}/${path}`, origin)
  return {
    model: (round, payload, signal) => post(
      endpoint(`model-rounds/${round}`), ticket, payload, signal, NDJSON, 'MODEL_CALLBACK_FAILED',
      response => readModelRound(response, undefined, version === 4), version === 4,
    ),
    tool: ({ id, name, arguments: args }, signal) => post(
      endpoint(`tools/${id}`), ticket, { name, arguments: args }, signal, JSON_TYPE, 'PI_TOOL_CALLBACK_FAILED',
      readToolResult, version === 4,
    ),
  }
}

export function pythonModelRoundV3(origin, runId, ticket, signal) {
  return post(
    new URL(`/internal/agent/v3/runs/${runId}/model-rounds/1`, origin), ticket, { afterToolCallId: null }, signal,
    NDJSON, 'MODEL_CALLBACK_FAILED', readModelRound,
  )
}
