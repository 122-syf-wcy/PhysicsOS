import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createPiServer } from '../src/server.mjs'

const runId = 'run_v2_fixture'
const manifestId = 'manifest_fixture'
const turnPath = (id, version = 2) => `/internal/pi/v${version}/runs/${id}/turn`
const modelPath = round => `model-rounds/${round}`
const lookup = 'knowledge_retrieve'
const experiments = 'physics_list_experiments'
const manifest = {
  manifestId, asOfSeq: 59, tokenBudget: 100,
  items: [
    { id: 'summary_fit', kind: 'summary', estimatedTokens: 15 },
    { id: 'summary_big', kind: 'summary', estimatedTokens: 35 },
    { id: 'turn_old', kind: 'turn', estimatedTokens: 89 },
    { id: 'turn_middle', kind: 'turn', estimatedTokens: 25 },
    { id: 'turn_latest', kind: 'turn', estimatedTokens: 60 },
  ],
}
const fallbackContext = ['summary_fit', 'turn_middle', 'turn_latest']
const modelBody = (contextIds = fallbackContext, afterToolCallIds = []) => ({ afterToolCallIds, manifestId, contextIds })
const closedSchema = (properties, required) => ({
  type: 'object', properties, additionalProperties: false, ...(required ? { required } : {}),
})
const definitions = [
  {
    name: experiments, description: 'List PhysicsOS experiments.',
    parameters: closedSchema({ keyword: { type: 'string', maxLength: 32 },
      domain: { type: 'string', maxLength: 16, enum: ['dynamics', 'optics'] } }),
  },
  {
    name: lookup, description: 'Search authorized teaching materials.',
    parameters: closedSchema({ query: { type: 'string', minLength: 1, maxLength: 32 },
      limit: { type: 'integer', minimum: 1, maximum: 8 } }, ['query']),
  },
]
const teachingManifest = {
  ...manifest,
  items: [
    { id: 'summary_fit', kind: 'summary', estimatedTokens: 7 },
    { id: 'summary_big', kind: 'summary', estimatedTokens: 45 },
    { id: 'memory_old', kind: 'memory', estimatedTokens: 32 },
    { id: 'memory_recent', kind: 'memory', estimatedTokens: 25 },
    { id: 'material_statement', kind: 'material', estimatedTokens: 24 },
    { id: 'turn_old', kind: 'turn', estimatedTokens: 20 },
    { id: 'turn_middle', kind: 'turn', estimatedTokens: 10 },
    { id: 'turn_latest', kind: 'turn', estimatedTokens: 23 },
    { id: 'material_attachment', kind: 'material', estimatedTokens: 21 },
  ],
}
const teachingContext = ['summary_fit', 'memory_recent', 'material_statement', 'turn_latest', 'material_attachment']
const newTools = ['research_search_public', 'physics_verify_problem', 'viz_submit'].map(name => ({
  name, description: `Request ${name}.`, parameters: closedSchema({}),
}))
const teachingTools = [...definitions, ...newTools]
const [publicSearch, problemVerify, vizSubmit] = newTools.map(({ name }) => ({
  id: `call_${name}`, name, arguments: {},
}))
const problemRef = { problemId: 'problem_1', revision: 1, digest: 'a'.repeat(64) }
const first = { id: 'call_lookup', name: lookup, arguments: { query: 'private question', limit: 2 } }
const second = { id: 'call_list', name: experiments, arguments: { keyword: 'private keyword' } }
const third = { id: 'call_list_more', name: experiments, arguments: { domain: 'optics' } }
const fourth = { id: 'call_lookup_more', name: lookup, arguments: { query: 'refraction' } }
const answer = 'Final model draft.'
const progress = status => ({ type: 'progress', status })
const modelProgress = progress('model')
const toolProgress = progress('tool')
const draft = (text = answer) => ({ type: 'draft', text, claims: [] })
const errorFrame = code => ({ type: 'error', code })
const message = (text = answer, stopReason = 'stop', toolCalls = []) => ({ type: 'message', text, toolCalls, stopReason })
const offer = (...calls) => message('private assistant planning', 'tool_use', calls)
const sequence = entries => entries.map((fields, i) => ({ seq: i + 1, ...fields }))

function writeModel(res, ...frames) {
  res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8' })
  res.end(sequence(frames).map(frame => JSON.stringify(frame) + '\n').join(''))
}

function writeTool(res, body = { result: 'private raw result' }) {
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

async function listen(t, server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => {
    server.close(resolve)
    server.closeAllConnections()
  }))
  return `http://127.0.0.1:${server.address().port}`
}

async function fixture(t, handle, selectContext, version = 2, warmSize = 0) {
  const dir = await mkdtemp(join(tmpdir(), `physicsos-pi-v${version}-test-`))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const tokenFile = join(dir, 'pi_token')
  const token = randomBytes(32).toString('hex')
  const ticket = `fixture.${randomBytes(24).toString('hex')}`
  await writeFile(tokenFile, token + '\n', { mode: 0o400 })
  const calls = []
  const callbackErrors = []
  t.after(() => assert.deepEqual(callbackErrors, []))
  const callbackUrl = await listen(t, createServer(async (req, res) => {
    try {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const call = {
        path: req.url, method: req.method, authorization: req.headers.authorization,
        body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
      }
      calls.push(call)
      await handle(call, res)
    } catch (error) {
      callbackErrors.push(error)
      res.destroy()
    }
  }))
  const origin = await listen(t, await createPiServer({ tokenFile, callbackUrl, selectContext, warmSize }))
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' }
  const v4 = version === 4
  const body = overrides => ({
    runTicket: ticket, deadlineAt: new Date(Date.now() + 25000).toISOString(),
    prompt: v4 ? 'physicsos-teaching-v4' : 'A private current user prompt.',
    problemRef: null, model: { id: 'fixture:model', contextWindow: 8192, maxOutputTokens: 512 },
    manifest: v4 ? teachingManifest : manifest, tools: v4 ? teachingTools : definitions,
    limits: { maxModelRounds: 3, maxToolCalls: 4 }, ...overrides,
  })
  const call = (suffix, data) => ({ path: `/internal/agent/v${version}/runs/${runId}/${suffix}`, method: 'POST',
    authorization: `Bearer ${ticket}`, body: data })
  return {
    body, calls, headers, origin, call,
    modelCall: (round, data = modelBody()) => call(modelPath(round), data),
    toolCall: ({ id, ...data }) => call(`tools/${id}`, data),
    send({ input = body(), requestHeaders = headers, path = turnPath(runId, version) } = {}) {
      return fetch(origin + path, { method: 'POST', headers: requestHeaders, body: JSON.stringify(input) })
    },
  }
}

const teachingFixture = (t, handle, selectContext) => fixture(t, handle, selectContext, 4)

async function assertStream(response, ...expected) {
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'application/x-ndjson; charset=utf-8')
  assert.equal(response.headers.get('cache-control'), 'no-store')
  const text = await response.text()
  assert.ok(text.endsWith('\n'))
  assert.deepEqual(text.slice(0, -1).split('\n').map(line => JSON.parse(line)), sequence(expected))
}

async function assertHttpError(response, status, code) {
  assert.equal(response.status, status)
  assert.deepEqual(await response.json(), { error: { code } })
}

test('default context fits the newest turns first, then fills remaining space with summaries', async t => {
  const f = await fixture(t, (_call, res) => writeModel(res, message()))
  await assertStream(await f.send(), modelProgress, draft())
  await assertStream(await f.send({ input: f.body({ manifest: { ...manifest, tokenBudget: 0 }, tools: [] }) }), modelProgress, draft())
  assert.deepEqual(f.calls, [f.modelCall(1), f.modelCall(1, modelBody([]))])
})

test('the selector in Pi prepareRequest changes what reaches the model for the same manifest', async t => {
  let choice
  const f = await fixture(t, (call, res) => writeModel(res, message(call.body.contextIds.join(' '))), async (offered, { round }) => {
    assert.deepEqual(offered, manifest)
    assert.equal(round, 1)
    return [choice]
  })
  for (const id of ['summary_fit', 'turn_old']) {
    choice = id
    await assertStream(await f.send(), modelProgress, draft(id))
  }
  assert.deepEqual(f.calls, [f.modelCall(1, modelBody(['summary_fit'])), f.modelCall(1, modelBody(['turn_old']))])
})

test('Pi executes two serial batches in assistant order and uses only the previous batch on continuation', async t => {
  let active = false
  const selected = [['turn_latest'], ['turn_middle'], ['summary_fit']]
  const f = await fixture(t, async (call, res) => {
    if (call.path.endsWith(modelPath(1))) writeModel(res, { type: 'text_delta', text: 'private delta' }, offer(first, second))
    else if (call.path.endsWith(modelPath(2))) writeModel(res, offer(third, fourth))
    else if (call.path.endsWith(modelPath(3))) writeModel(res, message())
    else {
      assert.equal(active, false, 'a tool started before the previous callback completed')
      active = true
      await delay(20)
      active = false
      writeTool(res)
    }
  }, (_manifest, { round }) => selected[round - 1])
  await assertStream(await f.send(), modelProgress, toolProgress, toolProgress, modelProgress, toolProgress, toolProgress,
    modelProgress, draft())
  assert.deepEqual(f.calls, [f.modelCall(1, modelBody(selected[0])), f.toolCall(first), f.toolCall(second),
    f.modelCall(2, modelBody(selected[1], [first.id, second.id])), f.toolCall(third), f.toolCall(fourth),
    f.modelCall(3, modelBody(selected[2], [third.id, fourth.id]))])
})

test('selector failures, invalid IDs, duplicates and excess token estimates fail before a model callback', async t => {
  let select
  const cases = [
    [() => { throw new Error('private failure') }, 'PI_CONTEXT_SELECTION_FAILED'],
    [() => null, 'PI_CONTEXT_SELECTION_INVALID'],
    [() => ['not_in_manifest'], 'PI_CONTEXT_SELECTION_INVALID'],
    [() => ['turn_latest', 'turn_latest'], 'PI_CONTEXT_SELECTION_INVALID'],
    [() => ['turn_old', 'turn_latest'], 'PI_CONTEXT_BUDGET_EXCEEDED'],
  ]
  const f = await fixture(t, () => assert.fail('invalid selections must not reach Python'), () => select())
  for (const [selection, code] of cases) {
    select = selection
    await assertStream(await f.send(), errorFrame(code))
  }
  assert.deepEqual(f.calls, [])
})

test('v2 rejects bad auth, route, manifest, envelopes and unapproved or open tool schemas', async t => {
  const f = await fixture(t, () => assert.fail('invalid turns must not reach Python'))
  const unauthorized = await f.send({ requestHeaders: { ...f.headers, authorization: `Bearer ${f.body().runTicket}` } })
  assert.equal(unauthorized.headers.get('www-authenticate'), 'Bearer')
  await assertHttpError(unauthorized, 401, 'UNAUTHORIZED')
  await assertHttpError(await f.send({ path: turnPath('%2fescape') }), 422, 'INVALID_TURN')
  await assertHttpError(await f.send({ path: turnPath(runId) + '?target=other' }), 404, 'NOT_FOUND')
  const [definition] = definitions
  const { parameters } = definition
  const unsafeSchemas = [
    { ...parameters, additionalProperties: true }, { type: 'object', properties: {} },
    { ...parameters, '$ref': `${f.origin}/external-schema` },
    closedSchema({ keyword: { type: 'string' } }),
    closedSchema({ keyword: { type: 'string', minLength: 10, maxLength: 9 } }),
    closedSchema({ keyword: { type: 'object', additionalProperties: false, properties: {} } }),
    closedSchema({ filter: { type: 'array', maxItems: 5 } }),
    closedSchema({ limit: { type: 'integer', minimum: 1 } }),
    closedSchema({ constructor: { type: 'string', maxLength: 16 } }),
    closedSchema(parameters.properties, ['not_a_property']),
  ]
  const cases = [
    { callbackUrl: f.origin }, { selectContext: '() => []' }, { problemRef: {} },
    { model: { ...f.body().model, baseUrl: f.origin } }, { limits: { maxModelRounds: 4, maxToolCalls: 4 } },
    { manifest: { ...manifest, tokenBudget: 7681 } }, { manifest: { ...manifest, asOfSeq: 1.5 } },
    { manifest: { ...manifest, items: [manifest.items[0], manifest.items[0]] } },
    { manifest: { ...manifest, items: [{ ...manifest.items[0], text: 'not metadata' }] } },
    { manifest: { ...manifest, items: [{ ...manifest.items[0], estimatedTokens: -1 }] } },
    { tools: [{ ...definition, name: 'shell' }] }, { tools: [{ ...definition, name: 'physics_verify_collision' }] },
    { tools: [{ ...definition, endpoint: f.origin }] }, { tools: [definition, definition] },
    ...unsafeSchemas.map(schema => ({ tools: [{ ...definition, parameters: schema }] })),
  ]
  for (const overrides of cases) await assertHttpError(await f.send({ input: f.body(overrides) }), 422, 'INVALID_TURN')
  assert.deepEqual(f.calls, [])
})

test('a forbidden call anywhere in a batch blocks even the valid earlier call', async t => {
  let invalid
  const f = await fixture(t, (_call, res) => writeModel(res, offer(first, invalid)))
  const cases = [
    { ...second, name: 'fetch' }, { ...second, id: '//other/tools' }, { ...second, id: first.id },
    { ...second, url: f.origin }, { ...second, arguments: [] }, { ...second, arguments: { url: f.origin } },
    { ...second, arguments: { keyword: 'a'.repeat(33) } }, { ...second, arguments: { domain: 'outside_enum' } },
    { ...second, name: lookup, arguments: { limit: 2 } },
    { ...second, name: lookup, arguments: { query: 'valid', limit: '2' } },
    { ...second, name: lookup, arguments: { query: 'valid', limit: 9 } },
  ]
  for (const call of cases) {
    invalid = call
    await assertStream(await f.send(), modelProgress, errorFrame('PI_TOOL_CALL_REJECTED'))
  }
  assert.deepEqual(f.calls, cases.map(() => f.modelCall(1)))
})

test('known tool names cannot be used unless Python offered them for this turn', async t => {
  const f = await fixture(t, (_call, res) => writeModel(res, offer(first)))
  await assertStream(await f.send({ input: f.body({ tools: [definitions[0]] }) }), modelProgress, errorFrame('PI_TOOL_CALL_REJECTED'))
  assert.deepEqual(f.calls, [f.modelCall(1)])
})

test('a call ID from a previous round cannot be reissued or reassigned', async t => {
  const f = await fixture(t, (call, res) => {
    if (call.path.endsWith(modelPath(1))) writeModel(res, offer(first))
    else if (call.path.endsWith(modelPath(2))) writeModel(res, offer(second, { ...third, id: first.id }))
    else writeTool(res)
  })
  await assertStream(await f.send(), modelProgress, toolProgress, modelProgress, errorFrame('PI_TOOL_CALL_REJECTED'))
  assert.deepEqual(f.calls, [f.modelCall(1), f.toolCall(first), f.modelCall(2, modelBody(fallbackContext, [first.id]))])
})

test('the cumulative tool limit rejects an oversized continuation batch without partial execution', async t => {
  const f = await fixture(t, (call, res) => {
    if (call.path.endsWith(modelPath(1))) writeModel(res, offer(first, second))
    else if (call.path.endsWith(modelPath(2))) writeModel(res, offer(third, fourth, { ...third, id: 'call_fifth' }))
    else writeTool(res)
  })
  await assertStream(await f.send(), modelProgress, toolProgress, toolProgress, modelProgress, errorFrame('PI_TOOL_LIMIT_EXCEEDED'))
  assert.deepEqual(f.calls, [f.modelCall(1), f.toolCall(first), f.toolCall(second),
    f.modelCall(2, modelBody(fallbackContext, [first.id, second.id]))])
})

test('the final permitted model round cannot start a tool batch that needs a fourth round', async t => {
  const f = await fixture(t, (call, res) => {
    if (call.path.endsWith(modelPath(1))) writeModel(res, offer(first))
    else if (call.path.endsWith(modelPath(2))) writeModel(res, offer(second))
    else if (call.path.endsWith(modelPath(3))) writeModel(res, offer(third))
    else writeTool(res)
  })
  await assertStream(await f.send(), modelProgress, toolProgress, modelProgress, toolProgress, modelProgress,
    errorFrame('MODEL_LIMIT_EXCEEDED'))
  assert.deepEqual(f.calls, [f.modelCall(1), f.toolCall(first), f.modelCall(2, modelBody(fallbackContext, [first.id])),
    f.toolCall(second), f.modelCall(3, modelBody(fallbackContext, [second.id]))])
})

test('invalid model terminal frames fail without publishing partial text or executing a tool', async t => {
  let frames
  const f = await fixture(t, (_call, res) => writeModel(res, ...frames))
  const cases = [
    [[{ type: 'text_delta', text: 'private delta' }], 'MODEL_INCOMPLETE'],
    [[offer(first), message()], 'MODEL_PROTOCOL_ERROR'],
    [[message('private text', 'stop', [first])], 'MODEL_PROTOCOL_ERROR'],
    [[message('private text', 'length', [first])], 'MODEL_LENGTH'],
    [[message('private text', 'refusal', [first])], 'MODEL_REFUSAL'],
    [[errorFrame('MODEL_OUTCOME_UNKNOWN')], 'MODEL_OUTCOME_UNKNOWN'],
  ]
  for (const [stream, code] of cases) {
    frames = stream
    await assertStream(await f.send(), modelProgress, errorFrame(code))
  }
  assert.deepEqual(f.calls, cases.map(() => f.modelCall(1)))
})

test('malformed tool responses and callback failures stop the batch and never retry or continue', async t => {
  let reply
  const f = await fixture(t, (call, res) => {
    if (call.path.endsWith(modelPath(1))) writeModel(res, offer(first, second))
    else reply(res)
  })
  const cases = [
    [res => writeTool(res, { result: 'private', extra: true }), 'PI_TOOL_PROTOCOL_ERROR'],
    [res => writeTool(res, { result: {} }), 'PI_TOOL_PROTOCOL_ERROR'],
    [res => writeTool(res, { result: 'a'.repeat(16 * 1024) }), 'PI_TOOL_PROTOCOL_ERROR'],
    [res => res.writeHead(503).end('private traceback'), 'PI_TOOL_CALLBACK_FAILED'],
  ]
  for (const [handler, code] of cases) {
    reply = handler
    await assertStream(await f.send(), modelProgress, toolProgress, errorFrame(code))
  }
  assert.deepEqual(f.calls, cases.flatMap(() => [f.modelCall(1), f.toolCall(first)]))
})

test('neither model nor tool callbacks follow redirects to a different origin', async t => {
  let escaped = 0
  let redirectModel = true
  const other = await listen(t, createServer((_req, res) => { escaped++; res.end() }))
  const f = await fixture(t, (call, res) => {
    if (!redirectModel && call.path.endsWith(modelPath(1))) writeModel(res, offer(first))
    else res.writeHead(307, { location: other + '/destination' }).end('private redirect')
  })
  await assertStream(await f.send(), modelProgress, errorFrame('MODEL_CALLBACK_FAILED'))
  redirectModel = false
  await assertStream(await f.send(), modelProgress, toolProgress, errorFrame('PI_TOOL_CALLBACK_FAILED'))
  assert.equal(escaped, 0)
  assert.deepEqual(f.calls, [f.modelCall(1), f.modelCall(1), f.toolCall(first)])
})

test('a deadline cancels an active tool and prevents any later callback', { timeout: 25000 }, async t => {
  const closed = Promise.withResolvers()
  const f = await fixture(t, (call, res) => {
    if (call.path.endsWith(modelPath(1))) writeModel(res, offer(first, second))
    else res.once('close', closed.resolve)
  })
  const deadlineAt = new Date(Date.now() + 15000).toISOString()
  await assertStream(await f.send({ input: f.body({ deadlineAt }) }), modelProgress, toolProgress, errorFrame('RUN_DEADLINE_EXCEEDED'))
  await closed.promise
  assert.deepEqual(f.calls, [f.modelCall(1), f.toolCall(first)])
})

test('v4 uses material, memory and recent-turn priority and sends only ordered IDs to v4 callbacks', async t => {
  const f = await teachingFixture(t, (call, res) => {
    if (call.path.endsWith(modelPath(1))) writeModel(res, offer(problemVerify, first))
    else if (call.path.endsWith(modelPath(2))) writeModel(res, offer(publicSearch, vizSubmit))
    else if (call.path.endsWith(modelPath(3))) writeModel(res, message())
    else writeTool(res)
  })
  await assertStream(await f.send({ input: f.body({ problemRef }) }),
    modelProgress, toolProgress, toolProgress, modelProgress, toolProgress, toolProgress, modelProgress, draft())
  assert.deepEqual(f.calls, [
    f.modelCall(1, modelBody(teachingContext)), f.toolCall(problemVerify), f.toolCall(first),
    f.modelCall(2, modelBody(teachingContext, [problemVerify.id, first.id])), f.toolCall(publicSearch), f.toolCall(vizSubmit),
    f.modelCall(3, modelBody(teachingContext, [publicSearch.id, vizSubmit.id])),
  ])
})

test('v4 canonicalizes custom selections to manifest order and rejects a missing material item', async t => {
  const reversed = ['material_attachment', 'turn_latest', 'material_statement']
  let choice = reversed
  const f = await teachingFixture(t, (_call, res) => writeModel(res, message()), (offered, { round }) => {
    assert.deepEqual(offered, teachingManifest)
    assert.equal(round, 1)
    return choice
  })
  await assertStream(await f.send(), modelProgress, draft())
  choice = reversed.slice(0, -1)
  await assertStream(await f.send(), errorFrame('PI_CONTEXT_SELECTION_INVALID'))
  assert.deepEqual(f.calls, [f.modelCall(1, modelBody(reversed.toReversed()))])
})

test('v4 does not dispatch a model round if the required materials cannot all fit', async t => {
  const f = await teachingFixture(t, () => assert.fail('partial material must not reach Python'))
  const input = f.body({ manifest: { ...teachingManifest, tokenBudget: 44 } })
  await assertStream(await f.send({ input }), errorFrame('PI_CONTEXT_BUDGET_EXCEEDED'))
  assert.deepEqual(f.calls, [])
})

test('v4 accepts a tool-less turn but cannot execute even an allowlisted tool if none are offered', async t => {
  const items = Array.from({ length: 48 }, (_, i) => ({ id: `turn_${i}`, kind: 'turn', estimatedTokens: 1 }))
  const expected = f => f.modelCall(1, modelBody(items.map(item => item.id)))
  let terminal = message()
  const f = await teachingFixture(t, (_call, res) => writeModel(res, terminal))
  const input = f.body({ problemRef: undefined, tools: [], manifest: { ...teachingManifest, items } })
  await assertStream(await f.send({ input }), modelProgress, draft())
  terminal = offer(problemVerify)
  await assertStream(await f.send({ input }), modelProgress, errorFrame('PI_TOOL_CALL_REJECTED'))
  terminal = offer()
  await assertStream(await f.send({ input }), modelProgress, errorFrame('PI_TOOL_CALL_REJECTED'))
  assert.deepEqual(f.calls, Array(3).fill(expected(f)))
})

test('v4 rejects invalid envelopes, metadata, problem references and tool schemas before dispatch', async t => {
  const f = await teachingFixture(t, () => assert.fail('invalid turns must not reach Python'))
  const items = Array.from({ length: 49 }, (_, i) => ({ id: `turn_${i}`, kind: 'turn', estimatedTokens: 1 }))
  const [tool] = newTools
  const item = teachingManifest.items[4]
  const cases = [
    { prompt: 'Private current prompt' }, { prompt: undefined }, { callbackUrl: f.origin },
    { limits: { maxModelRounds: 3, maxToolCalls: 0 } }, { limits: { maxModelRounds: 4, maxToolCalls: 4 } },
    { problemRef: {} }, { problemRef: { ...problemRef, problemId: 'x/y' } },
    { problemRef: { ...problemRef, revision: 0 } }, { problemRef: { ...problemRef, digest: 'A'.repeat(64) } },
    { problemRef: { ...problemRef, text: 'private problem' } },
    { manifest: { ...teachingManifest, items } }, { manifest: { ...teachingManifest, items: [item, item] } },
    { manifest: { ...teachingManifest, items: [{ ...item, text: 'private material' }] } },
    { manifest: { ...teachingManifest, items: [{ ...item, kind: 'attachment' }] } },
    { tools: [{ ...tool, name: 'research_read_public' }] }, { tools: [{ ...tool, name: 'physics_verify_collision' }] },
    { tools: [tool, tool] }, { tools: [{ ...tool, endpoint: f.origin }] },
    { tools: [{ ...tool, parameters: { ...tool.parameters, additionalProperties: true } }] },
    { tools: [{ ...tool, parameters: { ...tool.parameters, required: [] } }] },
    ...newTools.map(definition => ({ tools: [{ ...definition, parameters: closedSchema({ url: { type: 'string', maxLength: 32 } }) }] })),
  ]
  const unauthorized = await f.send({ requestHeaders: { ...f.headers, authorization: `Bearer ${f.body().runTicket}` } })
  await assertHttpError(unauthorized, 401, 'UNAUTHORIZED')
  await assertHttpError(await fetch(f.origin + turnPath(runId, 4)), 405, 'METHOD_NOT_ALLOWED')
  for (const overrides of cases) await assertHttpError(await f.send({ input: f.body(overrides) }), 422, 'INVALID_TURN')
  // Neither of the two v4 extensions is valid at the v2 endpoint.
  await assertHttpError(await f.send({ path: turnPath(runId), input: f.body({ manifest, tools: [tool] }) }), 422, 'INVALID_TURN')
  await assertHttpError(await f.send({ path: turnPath(runId), input: f.body({ tools: [] }) }), 422, 'INVALID_TURN')
  assert.deepEqual(f.calls, [])
})

test('v4 validates every argument and tool in a batch before executing any call', async t => {
  let invalid
  const f = await teachingFixture(t, (_call, res) => writeModel(res, offer(problemVerify, invalid)))
  const cases = [
    { ...publicSearch, arguments: { query: 'unapproved argument' } },
    { ...publicSearch, name: problemVerify.name, arguments: { value: 42 } },
    { ...publicSearch, arguments: [] }, vizSubmit,
  ]
  const tools = teachingTools.filter(tool => tool.name !== vizSubmit.name)
  for (invalid of cases) {
    await assertStream(await f.send({ input: f.body({ tools }) }), modelProgress, errorFrame('PI_TOOL_CALL_REJECTED'))
  }
  assert.deepEqual(f.calls, cases.map(() => f.modelCall(1, modelBody(teachingContext))))
})

test('warm Pi CLI runs keep concurrent public search tool grants separate', { timeout: 45000 }, async t => {
  const denied = 'no_search_grant'
  const f = await fixture(t, (call, res) => {
    if (call.path.endsWith(modelPath(1))) writeModel(res, offer(publicSearch))
    else if (call.path.endsWith(modelPath(2))) writeModel(res, message())
    else writeTool(res, { result: 'authorized public reference' })
  }, undefined, 4, 2)
  const [good, blocked] = await Promise.all([
    f.send({ input: f.body({ tools: [newTools[0]] }) }),
    f.send({ path: turnPath(denied, 4), input: f.body({ tools: [] }) }),
  ])
  await Promise.all([
    assertStream(good, modelProgress, toolProgress, modelProgress, draft()),
    assertStream(blocked, modelProgress, errorFrame('PI_TOOL_CALL_REJECTED')),
  ])
  assert.deepEqual(f.calls.filter(call => call.path.includes(`/${denied}/`)).map(call => call.path),
    [`/internal/agent/v4/runs/${denied}/${modelPath(1)}`])
  assert.deepEqual(f.calls.filter(call => call.path.includes('/tools/')), [f.toolCall(publicSearch)])
})

test('v4 reports revoked context without relaying arbitrary internal messages', async t => {
  let code = 'CONTEXT_MEMORY_CHANGED'
  const f = await teachingFixture(t, (_call, res) => writeModel(res, errorFrame(code)))
  await assertStream(await f.send(), modelProgress, errorFrame('CONTEXT_MEMORY_CHANGED'))
  code = 'PRIVATE_ERROR'
  await assertStream(await f.send(), modelProgress, errorFrame('MODEL_CALLBACK_FAILED'))
})
