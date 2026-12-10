import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createPiServer } from '../src/server.mjs'

const runId = 'run_v3_fixture'
const turnPath = (version = 3) => `/internal/pi/v${version}/runs/${runId}/turn`
const proposal = { id: 'call_standalone', name: 'viz_submit', arguments: {} }
const message = (text, stopReason = 'stop', toolCalls = []) => ({ type: 'message', text, stopReason, toolCalls })
const offer = (...calls) => message('Private model text', 'tool_use', calls)
const draft = text => ({ type: 'draft', text, claims: [] })
const failure = code => ({ type: 'error', code })
const modelProgress = { type: 'progress', status: 'model' }
const toolProgress = { type: 'progress', status: 'tool' }
const delta = { type: 'text_delta', text: 'viz_submit' }
const sequence = frames => frames.map((fields, i) => ({ seq: i + 1, ...fields }))
const ndjson = (...frames) => sequence(frames).map(frame => JSON.stringify(frame) + '\n').join('')
const modelHeaders = { 'content-type': 'application/x-ndjson; charset=utf-8' }
const writeModel = (res, ...frames) => res.writeHead(200, modelHeaders).end(ndjson(...frames))

async function listen(t, server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => {
    server.close(resolve)
    server.closeAllConnections()
  }))
  return `http://127.0.0.1:${server.address().port}`
}

async function fixture(t, reply) {
  const dir = await mkdtemp(join(tmpdir(), 'physicsos-pi-v3-test-'))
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
      calls.push({ path: req.url, method: req.method, authorization: req.headers.authorization,
        body: JSON.parse(Buffer.concat(chunks).toString('utf8')) })
      await reply(res)
    } catch (error) {
      callbackErrors.push(error)
      res.destroy()
    }
  }))
  const origin = await listen(t, await createPiServer({ tokenFile, callbackUrl,
    selectContext: () => assert.fail('v3 must not select a v2 context manifest') }))
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' }
  const body = overrides => ({
    runTicket: ticket, deadlineAt: new Date(Date.now() + 25000).toISOString(), prompt: 'Create a new animation of a pendulum.',
    problemRef: null, model: { id: 'fixture:model', contextWindow: 8192, maxOutputTokens: 512 },
    limits: { maxModelRounds: 1, maxToolCalls: 1 }, ...overrides,
  })
  return {
    origin, body, calls, headers,
    modelCall: { path: `/internal/agent/v3/runs/${runId}/model-rounds/1`, method: 'POST',
      authorization: `Bearer ${ticket}`, body: { afterToolCallId: null } },
    send({ input = body(), path = turnPath(), requestHeaders = headers } = {}) {
      return fetch(origin + path, { method: 'POST', headers: requestHeaders, body: JSON.stringify(input) })
    },
  }
}

async function assertStream(response, ...frames) {
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'application/x-ndjson; charset=utf-8')
  assert.equal(response.headers.get('cache-control'), 'no-store')
  const text = await response.text()
  assert.ok(text.endsWith('\n'))
  assert.deepEqual(text.slice(0, -1).split('\n').map(line => JSON.parse(line)), sequence(frames))
}

async function assertHttpError(response, status, code) {
  assert.equal(response.status, status)
  assert.deepEqual(await response.json(), { error: { code } })
}

test('v3 runs the proposal in Pi Core and terminates after the one model callback', async t => {
  const f = await fixture(t, res => writeModel(res, delta, offer(proposal)))
  await assertStream(await f.send(), modelProgress, toolProgress, draft('viz_submit'))
  assert.deepEqual(f.calls, [f.modelCall])
})

test('a normal v3 stop declines, even if its text looks like the tool or is empty', async t => {
  const replies = [message('viz_submit'), message('')]
  const f = await fixture(t, res => writeModel(res, delta, replies.shift()))
  for (let i = 0; i < 2; i++) await assertStream(await f.send(), modelProgress, draft('declined'))
  assert.deepEqual(f.calls, [f.modelCall, f.modelCall])
})

test('v3 authenticates before dispatch and does not accept the v1 or v2 handshake', async t => {
  const f = await fixture(t, () => assert.fail('invalid turns must not reach Python'))
  const unauthorized = await f.send({ requestHeaders: { ...f.headers, authorization: `Bearer ${f.body().runTicket}` } })
  assert.equal(unauthorized.headers.get('www-authenticate'), 'Bearer')
  await assertHttpError(unauthorized, 401, 'UNAUTHORIZED')
  await assertHttpError(await fetch(f.origin + turnPath()), 405, 'METHOD_NOT_ALLOWED')
  const cases = [
    { problemRef: { problemId: 'problem_1', revision: 1, digest: 'a'.repeat(64) } },
    { problemRef: undefined }, { limits: { maxModelRounds: 2, maxToolCalls: 1 } },
    { limits: { maxModelRounds: 1, maxToolCalls: 2 } }, { limits: { maxModelRounds: 1, maxToolCalls: 1, extra: true } },
    { manifest: { manifestId: 'fixture', asOfSeq: 0, tokenBudget: 0, items: [] }, tools: [] },
    { tools: [proposal] }, { callbackUrl: f.origin },
  ]
  for (const overrides of cases) await assertHttpError(await f.send({ input: f.body(overrides) }), 422, 'INVALID_TURN')
  for (const version of [1, 2]) await assertHttpError(await f.send({ path: turnPath(version) }), 422, 'INVALID_TURN')
  assert.deepEqual(f.calls, [])
})

test('v3 rejects a wrong tool, ID, nonempty arguments or over-budget tool batch without execution', async t => {
  let calls
  const f = await fixture(t, res => writeModel(res, offer(...calls)))
  const invalid = [
    [], [{ ...proposal, name: 'knowledge_retrieve' }], [{ ...proposal, id: '../other' }],
    [{ ...proposal, arguments: { brief: 'do not use me' } }], [{ ...proposal, arguments: [] }],
    [{ ...proposal, arguments: null }], [{ ...proposal, arguments: undefined }], [{ ...proposal, jobId: 'forged' }],
  ]
  for (calls of invalid) await assertStream(await f.send(), modelProgress, failure('PI_TOOL_CALL_REJECTED'))
  calls = [proposal, { ...proposal, id: 'call_two' }]
  await assertStream(await f.send(), modelProgress, failure('PI_TOOL_LIMIT_EXCEEDED'))
  assert.deepEqual(f.calls, Array(invalid.length + 1).fill(f.modelCall))
})

test('v3 fails closed on invalid or incomplete model terminals', async t => {
  let body
  const f = await fixture(t, res => res.writeHead(200, modelHeaders).end(body))
  const cases = [
    [ndjson(delta), 'MODEL_INCOMPLETE'],
    [ndjson(offer(proposal)).trimEnd(), 'MODEL_INCOMPLETE'],
    [ndjson(offer(proposal), message('extra terminal')), 'MODEL_PROTOCOL_ERROR'],
    [ndjson(message('viz_submit', 'stop', [proposal])), 'MODEL_PROTOCOL_ERROR'],
    [ndjson(message('private', 'length', [proposal])), 'MODEL_LENGTH'],
    [ndjson(message('private', 'refusal', [proposal])), 'MODEL_REFUSAL'],
    [ndjson(message('a'.repeat(256 * 1024))), 'MODEL_PROTOCOL_ERROR'],
    [ndjson(failure('MODEL_OUTCOME_UNKNOWN')), 'MODEL_OUTCOME_UNKNOWN'],
  ]
  for (const [stream, code] of cases) {
    body = stream
    await assertStream(await f.send(), modelProgress, failure(code))
  }
  assert.deepEqual(f.calls, Array(cases.length).fill(f.modelCall))
})

test('the v3 deadline aborts a model response that has not finished and records no proposal', { timeout: 25000 }, async t => {
  const closed = Promise.withResolvers()
  const f = await fixture(t, res => {
    res.once('close', closed.resolve)
    res.writeHead(200, modelHeaders).write(ndjson(offer(proposal)))
  })
  const input = f.body({ deadlineAt: new Date(Date.now() + 15000).toISOString() })
  await assertStream(await f.send({ input }), modelProgress, failure('RUN_DEADLINE_EXCEEDED'))
  await closed.promise
  assert.deepEqual(f.calls, [f.modelCall])
})
