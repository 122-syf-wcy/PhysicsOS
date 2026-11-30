import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import {
  Fault, hasFields, isAuthorized, isBoundedText, isId, matchesMediaType, MAX_DRAFT_FRAME_BYTES, MAX_TURN_BYTES, readJson,
} from './protocol.mjs'

export const TURN_V5_PATH = /^\/internal\/pi\/v5\/runs\/([^/?#]+)\/turn$/

const MAX_TOOL_CALLS = 2
const MAX_TOOL_BYTES = 64 * 1024
const MAX_TARGETS = 32
const JSON_TYPE = 'application/json'
const TOOLS = Object.freeze({ assess: 'physics_assess_conditions', verify: 'physics_verify_claims' })
const NUMERIC_TARGETS = new Set(['a_parallel', 'normal_force', 'common_vx'])
const FORMS = new Set(['numeric', 'expression', 'predicate'])
const ASSESSMENT_STATUSES = new Set(['sufficient', 'needs_input', 'conflict', 'unsupported'])
const RECEIPT_STATUSES = new Set(['verified', 'unverified', 'conflict', 'needs_input', 'unsupported'])
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const hasProblemRefFields = ref => hasFields(ref, 'problemId', 'revision', 'digest')
const matchesProblemRef = (ref, expected) => hasProblemRefFields(ref) && ref.problemId === expected.problemId
  && ref.revision === expected.revision && ref.digest === expected.digest
const isOriginal = scope => hasFields(scope, 'kind') && scope.kind === 'original'

function validateTurn(body) {
  const invalid = new Fault('INVALID_TURN', 422)
  if (!hasFields(body, 'runTicket', 'deadlineAt', 'prompt', 'problemRef', 'limits')) throw invalid
  const { runTicket, deadlineAt, prompt, problemRef, limits } = body
  if (typeof runTicket !== 'string' || !/^[A-Za-z0-9._~+/=-]{1,2048}$/.test(runTicket)
    || !isBoundedText(prompt) || !prompt.trim() || !hasProblemRefFields(problemRef) || !isId(problemRef.problemId)
    || !Number.isSafeInteger(problemRef.revision) || problemRef.revision < 1
    || typeof problemRef.digest !== 'string' || !/^[a-f0-9]{64}$/.test(problemRef.digest)
    || !hasFields(limits, 'maxToolCalls') || limits.maxToolCalls !== MAX_TOOL_CALLS
    || typeof deadlineAt !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|\+00:00)$/.test(deadlineAt)) {
    throw invalid
  }
  const deadlineMs = Date.parse(deadlineAt)
  if (!Number.isFinite(deadlineMs) || new Date(deadlineMs).toISOString().slice(0, 19) !== deadlineAt.slice(0, 19)) throw invalid
  return { runTicket, deadlineMs, prompt, problemRef }
}

// Only explicit declines are a tool preference. The prompt never supplies tool arguments.
function declinesSimulation(prompt) {
  const text = prompt.normalize('NFKC')
    .replace(/(?:不要|不用|无需|不必)\s*(?:跳过|省略|只|忘记|忘了)/gu, '')
    .replace(/\b(?:(?:do\s+not|don['’]t|never)\s+(?:skip|omit|avoid|just|only|forget)|not\s+only)\b/gi, '')
  return /(?:不要|不用|不做|不调用|不运行|不进行|跳过|无需|不必)[^，。；！？、,.!?;\r\n]{0,24}(?:仿真|模拟)/u.test(text)
    || /只\s*(?:(?:给|列|要)(?:出)?\s*(?:我\s*)?)公式/u.test(text)
    || /\b(?:no(?:\s+need\s+for)?|without|skip|omit|avoid)\s+(?:(?:running|using|the|a|an|any|numerical|computer|physics)\s+){0,5}simulat(?:ing|ions?|ors?)\b/i.test(text)
    || /\b(?:do\s+not|don['’]t|never|no\s+need\s+to)\s+(?:(?:run|use|perform|call|do|include|start|want|need|bother)\b[^.!?;,\r\n]{0,56}\b)?simulat(?:e|ing|ions?|ors?)\b/i.test(text)
    || /\bformula(?:s|e)?[\s-]+only\b/i.test(text)
    || /\b(?:only|just)\s+(?:(?:give|list|show|provide)\s+)?(?:me\s+)?(?:the\s+)?formula(?:s|e)?\b/i.test(text)
    || /\b(?:give|list|show|provide)\s+(?:me\s+)?only\s+(?:the\s+)?formula(?:s|e)?\b/i.test(text)
}

async function postTool(origin, runId, ticket, callId, args, signal) {
  const url = new URL(`/internal/agent/v5/runs/${runId}/tools/${callId}`, origin)
  const send = url.protocol === 'https:' ? httpsRequest : httpRequest
  const body = JSON.stringify({ name: TOOLS[callId], arguments: args })
  const invalid = new Fault('PI_TOOL_PROTOCOL_ERROR')
  let response
  try {
    signal.throwIfAborted()
    response = await new Promise((resolve, reject) => {
      // Single direct request: no redirects, retries or global proxy agent.
      const request = send(url, {
        method: 'POST', agent: false, signal, maxHeaderSize: 8 * 1024,
        headers: {
          authorization: `Bearer ${ticket}`, accept: JSON_TYPE, 'accept-encoding': 'identity',
          'content-type': JSON_TYPE, 'content-length': Buffer.byteLength(body),
        },
      }, resolve)
      request.once('error', reject)
      request.end(body)
    })
    if (response.statusCode !== 200) {
      throw new Fault(response.statusCode === 409 ? 'PI_CALLBACK_CONFLICT' : 'PI_TOOL_CALLBACK_FAILED')
    }
    if (!matchesMediaType(response, JSON_TYPE)) throw invalid
    return await readJson(response, MAX_TOOL_BYTES, invalid, invalid)
  } catch (error) {
    signal.throwIfAborted()
    throw error instanceof Fault ? error : new Fault('PI_TOOL_CALLBACK_FAILED')
  } finally {
    response?.destroy()
  }
}

function readAssessment(result, runId, problemRef) {
  const invalid = new Fault('PI_TOOL_PROTOCOL_ERROR')
  if (!hasFields(result, 'assessment') || !isRecord(result.assessment)) throw invalid
  const assessment = result.assessment
  // modelRule and other metadata stay opaque and are bounded by the callback byte limit.
  if (assessment.schema !== 'physics.condition-assessment/1' || !isId(assessment.assessmentId) || assessment.runId !== runId
    || !matchesProblemRef(assessment.problemRef, problemRef) || !isOriginal(assessment.scope)
    || !Object.hasOwn(assessment, 'modelRule') || !Array.isArray(assessment.targets) || assessment.targets.length > MAX_TARGETS) {
    throw invalid
  }
  const seen = new Set()
  const numericTargets = []
  for (const target of assessment.targets) {
    if (!isRecord(target) || !isId(target.targetId) || seen.has(target.targetId)
      || !FORMS.has(target.form) || !ASSESSMENT_STATUSES.has(target.status)) throw invalid
    seen.add(target.targetId)
    if (target.form === 'numeric' && target.status === 'sufficient' && NUMERIC_TARGETS.has(target.targetId)) {
      numericTargets.push(target.targetId)
    }
  }
  return { assessmentId: assessment.assessmentId, numericTargets }
}

function readClaims(result, { targetIds, runId, assessmentId, problemRef }) {
  const invalid = new Fault('PI_TOOL_PROTOCOL_ERROR')
  if (!hasFields(result, 'receipts') || !Array.isArray(result.receipts) || result.receipts.length > targetIds.length) throw invalid
  const pending = new Set(targetIds)
  const usedReceiptIds = new Set()
  const byTarget = new Map()
  for (const receipt of result.receipts) {
    if (!isRecord(receipt) || !pending.delete(receipt.targetId)
      || !RECEIPT_STATUSES.has(receipt.status) || !isId(receipt.code)) throw invalid
    const validId = isId(receipt.receiptId)
    if (validId) {
      if (usedReceiptIds.has(receipt.receiptId)) throw invalid
      usedReceiptIds.add(receipt.receiptId)
    }
    if (receipt.status !== 'verified') continue
    if (receipt.code !== 'OK' || !validId) throw invalid
    // The compact result can omit ledger metadata, but it cannot contradict this turn's binding.
    if ((Object.hasOwn(receipt, 'schema') && receipt.schema !== 'physics.verification-receipt/1')
      || (Object.hasOwn(receipt, 'runId') && receipt.runId !== runId)
      || (Object.hasOwn(receipt, 'assessmentId') && receipt.assessmentId !== assessmentId)
      || (Object.hasOwn(receipt, 'problemRef') && !matchesProblemRef(receipt.problemRef, problemRef))
      || (Object.hasOwn(receipt, 'scope') && !isOriginal(receipt.scope))) throw invalid
    byTarget.set(receipt.targetId, { targetId: receipt.targetId, receiptId: receipt.receiptId })
  }
  return targetIds.filter(id => byTarget.has(id)).map(id => byTarget.get(id))
}

// This deterministic teaching skill has at most two attempts and no model round.
async function runGoals(input, origin, runId, signal, checkActive, progress) {
  const tool = (callId, args) => {
    checkActive()
    progress()
    return postTool(origin, runId, input.runTicket, callId, args, signal)
  }
  const { assessmentId, numericTargets } = readAssessment(await tool('assess', {}), runId, input.problemRef)
  const claims = numericTargets.length > 0 && !declinesSimulation(input.prompt)
    ? readClaims(await tool('verify', { assessmentId, targetIds: numericTargets }), {
      targetIds: numericTargets, runId, assessmentId, problemRef: input.problemRef,
    })
    : []
  // The Python publisher resolves these references against its ledger before emitting any values.
  return { text: JSON.stringify({ schema: 'physics.pi-claims/1', assessmentId, claims }), claims: [] }
}

export async function handlePhysicsGoalsTurn({
  request, response, runId, origin, expectedToken, activeRuns, maxActiveRuns, maxRunMs, expectContinue,
}) {
  if (request.method !== 'POST') throw new Fault('METHOD_NOT_ALLOWED', 405)
  if (!isAuthorized(request.headersDistinct.authorization, expectedToken)) throw new Fault('UNAUTHORIZED', 401)
  if (!isId(runId)) throw new Fault('INVALID_TURN', 422)
  if (!matchesMediaType(request, JSON_TYPE)) throw new Fault('UNSUPPORTED_MEDIA_TYPE', 415)
  const oversized = new Fault('BODY_TOO_LARGE', 413)
  if (Number(request.headers['content-length']) > MAX_TURN_BYTES) throw oversized
  if (expectContinue) response.writeContinue()
  const input = validateTurn(await readJson(request, MAX_TURN_BYTES, oversized, new Fault('INVALID_TURN', 422)))
  if (response.destroyed) return
  const now = Date.now()
  const deadlineMs = Math.min(input.deadlineMs, now + maxRunMs)
  if (deadlineMs <= now) throw new Fault('RUN_DEADLINE_EXCEEDED', 409)
  if (activeRuns.has(runId)) throw new Fault('RUN_IN_PROGRESS', 409)
  if (activeRuns.size >= maxActiveRuns) throw new Fault('PI_BUSY', 503)

  activeRuns.add(runId)
  const controller = new AbortController()
  const disconnect = () => {
    if (!response.writableFinished) controller.abort(new Fault('PI_PEER_DISCONNECTED'))
  }
  response.once('close', disconnect)
  const timeout = setTimeout(() => controller.abort(new Fault('RUN_DEADLINE_EXCEEDED')), deadlineMs - now)
  timeout.unref()
  const checkActive = () => {
    controller.signal.throwIfAborted()
    if (Date.now() >= deadlineMs) throw new Fault('RUN_DEADLINE_EXCEEDED')
  }
  let seq = 0
  function sendFrame(fields, terminal = false) {
    if (response.destroyed || response.writableEnded) return
    const data = JSON.stringify({ seq: seq + 1, ...fields })
    if (Buffer.byteLength(data) > MAX_DRAFT_FRAME_BYTES) throw new Fault('PI_DRAFT_TOO_LARGE')
    seq++
    if (terminal) response.end(data + '\n')
    else response.write(data + '\n')
  }
  try {
    response.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' })
    response.flushHeaders()
    const result = await runGoals(input, origin, runId, controller.signal, checkActive,
      () => sendFrame({ type: 'progress', status: 'tool' }))
    checkActive()
    sendFrame({ type: 'draft', ...result }, true)
  } catch (error) {
    sendFrame({ type: 'error', code: error instanceof Fault ? error.code : 'PI_INTERNAL_ERROR' }, true)
  } finally {
    clearTimeout(timeout)
    response.removeListener('close', disconnect)
    activeRuns.delete(runId)
  }
}
