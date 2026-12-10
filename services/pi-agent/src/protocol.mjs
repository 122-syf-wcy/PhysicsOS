import { createHash, timingSafeEqual } from 'node:crypto'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { isAbsolute } from 'node:path'

export const TOOL_NAME = 'physics_verify_collision'
export const MAX_MODEL_ROUNDS = 2
export const MAX_TOOL_CALLS = 1
export const V2_MAX_MODEL_ROUNDS = 3
export const V2_MAX_TOOL_CALLS = 4
export const V4_MAX_MODEL_ROUNDS = 5
export const V4_MAX_TOOL_CALLS = 6
export const V3_MAX_MODEL_ROUNDS = 1
export const V3_MAX_TOOL_CALLS = 1
export const MAX_TURN_BYTES = 256 * 1024
export const MAX_DRAFT_FRAME_BYTES = 128 * 1024
const MAX_TEXT_CHARS = 32_000
const MAX_TOKEN_BYTES = 4096
const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

export class Fault extends Error {
  constructor(code, status) {
    super(code)
    this.code = code
    this.status = status
  }
}

const tokenDigest = token => createHash('sha256').update(token).digest()
const isBearer = token => typeof token === 'string' && token.length > 0
  && token.length <= MAX_TOKEN_BYTES && !/[^A-Za-z0-9._~+/=-]/.test(token)

export async function readServiceTokenDigest(filename) {
  try {
    if (typeof filename !== 'string' || !isAbsolute(filename)) throw new Error()
    const file = await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const info = await file.stat()
      if (!info.isFile() || (info.mode & 0o077) !== 0 || info.size > MAX_TOKEN_BYTES + 2) throw new Error()
      const bytes = Buffer.alloc(MAX_TOKEN_BYTES + 3)
      let length = 0
      while (length < bytes.length) {
        const { bytesRead } = await file.read(bytes, length, bytes.length - length, length)
        if (bytesRead === 0) break
        length += bytesRead
      }
      if (length !== info.size) throw new Error()
      const token = UTF8.decode(bytes.subarray(0, length)).replace(/\r?\n$/, '')
      if (token.length < 24 || !isBearer(token)) throw new Error()
      return tokenDigest(token)
    } finally {
      await file.close()
    }
  } catch {
    throw new Error('PHYSICSOS_PI_SERVICE_TOKEN_FILE must name an absolute private regular file with a 24-4096 character bearer token')
  }
}

export function isAuthorized(headers, expected) {
  if (headers?.length !== 1) return false
  const [header] = headers
  const token = /^Bearer /i.test(header) ? header.slice(7) : null
  return isBearer(token) && timingSafeEqual(tokenDigest(token), expected)
}

export function callbackOrigin(value) {
  try {
    if (typeof value !== 'string' || !/^https?:\/\//i.test(value) || /[\x00-\x20\x7f\\]/.test(value)) throw new Error()
    const url = new URL(value)
    if (url.href !== `${url.origin}/`) throw new Error()
    return url.origin
  } catch {
    throw new Error('PHYSICSOS_PI_CALLBACK_URL must be a Python HTTP(S) origin without credentials, path, query, or fragment')
  }
}

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export const hasFields = (value, ...fields) => isRecord(value)
  && Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field))
export const isId = value => typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9._:-]{0,199}$/.test(value)
export const isDecimal = (value, maxLength = 64) => typeof value === 'string' && value.length <= maxLength
  && /^[+-]?\d+(?:\.\d+)?$/.test(value)
export const isWireText = value => typeof value === 'string' && value.isWellFormed()
export const isBoundedText = value => isWireText(value) && (value.length <= MAX_TEXT_CHARS
  || (value.length <= MAX_TEXT_CHARS * 2 && [...value].length <= MAX_TEXT_CHARS))
const isPositiveInt = value => Number.isSafeInteger(value) && value > 0

export function matchesMediaType(message, expectedType) {
  const type = message.headersDistinct['content-type']
  const encoding = message.headersDistinct['content-encoding']
  if (type?.length !== 1 || (encoding && (encoding.length !== 1 || encoding[0].trim().toLowerCase() !== 'identity'))) {
    return false
  }
  const parts = type[0].split(';').map(part => part.trim().toLowerCase())
  return parts[0] === expectedType && (parts.length === 1 || (parts.length === 2 && /^charset\s*=\s*(?:utf-8|"utf-8")$/.test(parts[1])))
}

export function parseJson(bytes, invalid) {
  try {
    return JSON.parse(UTF8.decode(bytes))
  } catch {
    throw invalid
  }
}

export async function readJson(message, maxBytes, oversized, invalid) {
  if (Number(message.headers['content-length']) > maxBytes) throw oversized
  const chunks = []
  let total = 0
  for await (const chunk of message.iterator({ destroyOnReturn: false })) {
    total += chunk.length
    if (total > maxBytes) throw oversized
    chunks.push(chunk)
  }
  return parseJson(Buffer.concat(chunks, total), invalid)
}

function utcDeadline(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|\+00:00)$/.test(value)) return NaN
  const ms = Date.parse(value)
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 19) === value.slice(0, 19) ? ms : NaN
}

function validateTurnEnvelope(input, maxModelRounds, maxToolCalls, invalid) {
  const { runTicket, prompt, model, limits } = input
  const deadlineMs = utcDeadline(input.deadlineAt)
  if (!isBearer(runTicket) || runTicket.length > 2048 || !Number.isFinite(deadlineMs) || !isBoundedText(prompt) || !prompt.trim()
    || !hasFields(model, 'id', 'contextWindow', 'maxOutputTokens') || !isId(model.id)
    || !isPositiveInt(model.contextWindow) || model.contextWindow < 8192 || model.contextWindow > 4_000_000
    || !isPositiveInt(model.maxOutputTokens) || model.maxOutputTokens < 256 || model.maxOutputTokens > 16_384
    || model.maxOutputTokens > model.contextWindow
    || !hasFields(limits, 'maxModelRounds', 'maxToolCalls') || limits.maxModelRounds !== maxModelRounds
    || limits.maxToolCalls !== maxToolCalls) throw invalid
  return { runTicket, deadlineMs, prompt, model }
}

const isProblemRef = ref => hasFields(ref, 'problemId', 'revision', 'digest') && isId(ref.problemId)
  && isPositiveInt(ref.revision) && typeof ref.digest === 'string' && /^[a-f0-9]{64}$/.test(ref.digest)

export function validateTurn(input) {
  const invalid = new Fault('INVALID_TURN', 422)
  if (!hasFields(input, 'runTicket', 'deadlineAt', 'prompt', 'problemRef', 'model', 'limits')
    || !isProblemRef(input.problemRef)) throw invalid
  return validateTurnEnvelope(input, MAX_MODEL_ROUNDS, MAX_TOOL_CALLS, invalid)
}

const V2_TOOLS = new Set(['physics_list_experiments', 'knowledge_retrieve'])
const V4_NO_ARG_TOOLS = new Set(['physics_verify_problem', 'viz_submit'])
const V4_TOOLS = new Set([
  ...V2_TOOLS, ...V4_NO_ARG_TOOLS, 'research_search_public', 'research_read_public_page', 'show_approved_original',
])
const V2_CONTEXT_KINDS = new Set(['turn', 'summary'])
const V4_CONTEXT_KINDS = new Set([...V2_CONTEXT_KINDS, 'memory', 'material'])
const V2_MAX_CONTEXT_ITEMS = 256
const V4_MAX_CONTEXT_ITEMS = 48
const DIALOGUE_TURN_FIELDS = ['runTicket', 'deadlineAt', 'prompt', 'model', 'manifest', 'tools', 'limits']
const MAX_TOOL_PROPERTIES = 8
const MAX_PARAM_CHARS = 2048
const MAX_PARAM_NUMBER = 1_000_000
const MAX_PARAM_ENUM_VALUES = 32
const inIntRange = (value, min, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(value) && value >= min && value <= max
const onlyFields = (value, ...fields) => isRecord(value) && Object.keys(value).every(key => fields.includes(key))
const isDescription = value => isWireText(value) && value.length <= MAX_PARAM_CHARS

function matchesScalar(value, schema) {
  switch (schema.type) {
    case 'string': {
      if (!isWireText(value) || value.length > 2 * schema.maxLength) return false
      const length = [...value].length
      return length >= (schema.minLength ?? 0) && length <= schema.maxLength
    }
    case 'integer':
      return inIntRange(value, schema.minimum, schema.maximum)
    case 'number':
      return Number.isFinite(value) && value >= schema.minimum && value <= schema.maximum
    case 'boolean':
      return typeof value === 'boolean'
    default:
      return false
  }
}

// Accept only a flat subset of JSON Schema. No refs, composition, defaults, or open properties.
function isScalarSchema(schema) {
  if (!isRecord(schema) || (Object.hasOwn(schema, 'description') && !isDescription(schema.description))) return false
  const fields = ['type', 'description', 'enum']
  const { type, minimum, maximum, minLength, maxLength } = schema
  if (type === 'string') {
    if (!onlyFields(schema, ...fields, 'minLength', 'maxLength') || !inIntRange(maxLength, 0, MAX_PARAM_CHARS)
      || (Object.hasOwn(schema, 'minLength') && !inIntRange(minLength, 0, maxLength))) return false
  } else if (type === 'integer' || type === 'number') {
    const isNumber = type === 'integer' ? Number.isSafeInteger : Number.isFinite
    if (!onlyFields(schema, ...fields, 'minimum', 'maximum') || !isNumber(minimum) || !isNumber(maximum)
      || minimum < -MAX_PARAM_NUMBER || maximum > MAX_PARAM_NUMBER || minimum > maximum) return false
  } else if (type !== 'boolean' || !onlyFields(schema, ...fields)) {
    return false
  }
  if (!Object.hasOwn(schema, 'enum')) return true
  const values = schema.enum
  return Array.isArray(values) && values.length > 0 && values.length <= MAX_PARAM_ENUM_VALUES
    && new Set(values).size === values.length && values.every(value => matchesScalar(value, schema))
}

function isToolSchema(schema) {
  if (!onlyFields(schema, 'type', 'properties', 'required', 'additionalProperties') || schema.type !== 'object'
    || schema.additionalProperties !== false || !isRecord(schema.properties)) return false
  const props = Object.entries(schema.properties)
  if (props.length > MAX_TOOL_PROPERTIES || !props.every(([name, prop]) => /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(name)
    && name !== 'prototype' && !Object.hasOwn(Object.prototype, name) && isScalarSchema(prop))) return false
  if (!Object.hasOwn(schema, 'required')) return true
  return Array.isArray(schema.required) && schema.required.length <= props.length
    && new Set(schema.required).size === schema.required.length
    && schema.required.every(name => typeof name === 'string' && Object.hasOwn(schema.properties, name))
}

function isEmptyToolSchema(schema) {
  return hasFields(schema, 'type', 'properties', 'additionalProperties')
    && schema.type === 'object' && schema.additionalProperties === false && hasFields(schema.properties)
}

export function matchesToolArguments(args, schema) {
  if (!isRecord(args) || (schema.required && !schema.required.every(name => Object.hasOwn(args, name)))) return false
  return Object.entries(args).every(([name, value]) => {
    if (!Object.hasOwn(schema.properties, name)) return false
    const property = schema.properties[name]
    return matchesScalar(value, property) && (!property.enum || property.enum.includes(value))
  })
}

function validateDialogueTurn(input, invalid, version) {
  const v4 = version === 4
  const base = validateTurnEnvelope(
    input, v4 ? V4_MAX_MODEL_ROUNDS : V2_MAX_MODEL_ROUNDS, v4 ? V4_MAX_TOOL_CALLS : V2_MAX_TOOL_CALLS, invalid,
  )
  const { manifest, tools } = input
  const maxItems = v4 ? V4_MAX_CONTEXT_ITEMS : V2_MAX_CONTEXT_ITEMS
  const kinds = v4 ? V4_CONTEXT_KINDS : V2_CONTEXT_KINDS
  if (!hasFields(manifest, 'manifestId', 'asOfSeq', 'tokenBudget', 'items') || !isId(manifest.manifestId)
    || !inIntRange(manifest.asOfSeq, 0) || !inIntRange(manifest.tokenBudget, 0, base.model.contextWindow - base.model.maxOutputTokens)
    || !Array.isArray(manifest.items) || manifest.items.length > maxItems) throw invalid
  const itemIds = new Set()
  for (const item of manifest.items) {
    if (!hasFields(item, 'id', 'kind', 'estimatedTokens') || !isId(item.id) || itemIds.has(item.id)
      || !kinds.has(item.kind) || !isPositiveInt(item.estimatedTokens)) throw invalid
    itemIds.add(item.id)
    Object.freeze(item)
  }
  const allowedTools = v4 ? V4_TOOLS : V2_TOOLS
  const toolNames = new Set()
  if (!Array.isArray(tools) || tools.length > allowedTools.size) throw invalid
  for (const tool of tools) {
    if (!hasFields(tool, 'name', 'description', 'parameters') || !allowedTools.has(tool.name) || toolNames.has(tool.name)
      || !isDescription(tool.description) || !tool.description.trim()) throw invalid
    const validateSchema = v4 && V4_NO_ARG_TOOLS.has(tool.name) ? isEmptyToolSchema : isToolSchema
    if (!validateSchema(tool.parameters)) throw invalid
    toolNames.add(tool.name)
  }
  Object.freeze(manifest.items)
  return { ...base, manifest: Object.freeze(manifest), tools }
}

export function validateTurnV2(input) {
  const invalid = new Fault('INVALID_TURN', 422)
  if (!hasFields(input, ...DIALOGUE_TURN_FIELDS, 'problemRef') || input.problemRef !== null) throw invalid
  return validateDialogueTurn(input, invalid, 2)
}

export function validateTurnV3(input) {
  const invalid = new Fault('INVALID_TURN', 422)
  if (!hasFields(input, 'runTicket', 'deadlineAt', 'prompt', 'problemRef', 'model', 'limits')
    || input.problemRef !== null) throw invalid
  return validateTurnEnvelope(input, V3_MAX_MODEL_ROUNDS, V3_MAX_TOOL_CALLS, invalid)
}

export function validateTurnV4(input) {
  const invalid = new Fault('INVALID_TURN', 422)
  if ((!hasFields(input, ...DIALOGUE_TURN_FIELDS, 'problemRef') && !hasFields(input, ...DIALOGUE_TURN_FIELDS))
    || (Object.hasOwn(input, 'problemRef') && input.problemRef !== null && !isProblemRef(input.problemRef))
    || input.prompt !== 'physicsos-teaching-v4') throw invalid
  return validateDialogueTurn(input, invalid, 4)
}
