import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer, request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createPiServer } from '../src/server.mjs'

const runId = 'run_fixture'
const toolName = 'physics_verify_collision'
const tool = { id: 'call_one', name: toolName, arguments: {} }
const verification = {
  status: 'verified', code: 'OK', receiptId: 'verify_01',
  quantities: [{ quantity: 'common_velocity', value: '0', unit: 'm/s' }],
}
const plainDraft = 'The draft answer is 6 m/s.'
const claim = { quantity: 'common_velocity', value: '6', unit: 'm/s', receiptId: verification.receiptId }
const claimText = value => [plainDraft, '```physicsos-claims', value, '```'].join('\n')
const withClaim = value => claimText(JSON.stringify({ claims: [value] }))
const message = (text, stopReason = 'stop', toolCalls = []) => ({ type: 'message', text, toolCalls, stopReason })
const delta = text => ({ type: 'text_delta', text })
const progress = status => ({ type: 'progress', status })
const failure = code => ({ type: 'error', code })
const draft = (text, claims = []) => ({ type: 'draft', text, claims })
const turnPath = id => `/internal/pi/v1/runs/${id}/turn`
const callbackPath = (suffix, id = runId) => `/internal/agent/v1/runs/${id}/${suffix}`
const frames = (...entries) => entries.map((entry, i) => JSON.stringify({ seq: i + 1, ...entry }) + '\n').join('')
const writeModel = (res, ...entries) => {
  res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8' })
  res.end(frames(...entries))
}
const writeTool = (res, body = verification) => {
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

async function listen(t, server) {
  t.after(() => new Promise(resolve => {
    server.close(resolve)
    server.closeAllConnections()
  }))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return `http://127.0.0.1:${server.address().port}`
}

async function fixture(t, handle) {
  const dir = await mkdtemp(join(tmpdir(), 'physicsos-pi-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const tokenFile = join(dir, 'pi_token')
  const token = randomBytes(32).toString('hex')
  const ticket = `fixture_ticket.${randomBytes(32).toString('hex')}`
  await writeFile(tokenFile, token + '\n', { mode: 0o400 })
  const calls = []
  const callbackErrors = []
  t.after(() => assert.deepEqual(callbackErrors, []))
  const callback = await listen(t, createServer((req, res) => {
    async function receive() {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const call = {
        path: req.url, authorization: req.headers.authorization, method: req.method,
        body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
      }
      calls.push(call)
      await handle(call, res)
    }
    void receive().catch(error => {
      callbackErrors.push(error)
      res.destroy()
    })
  }))
  const origin = await listen(t, await createPiServer({ tokenFile, callbackUrl: callback }))
  const body = (overrides = {}) => ({
    runTicket: ticket, deadlineAt: new Date(Date.now() + 25000).toISOString(), prompt: 'Find the common velocity.',
    problemRef: { problemId: 'prob_fixture', revision: 1, digest: 'a'.repeat(64) },
    model: { id: 'fixture:model', contextWindow: 8192, maxOutputTokens: 512 },
    limits: { maxModelRounds: 2, maxToolCalls: 1 }, ...overrides,
  })
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' }
  return {
    origin, body, headers, calls, callback,
    call: (suffix, data, id) => ({ path: callbackPath(suffix, id), authorization: `Bearer ${ticket}`, method: 'POST', body: data }),
    send({ input = body(), id = runId, signal, requestHeaders = headers } = {}) {
      return fetch(origin + turnPath(id), { method: 'POST', headers: requestHeaders, body: JSON.stringify(input), signal })
    },
  }
}

async function assertStream(response, ...expected) {
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'application/x-ndjson; charset=utf-8')
  assert.equal(response.headers.get('cache-control'), 'no-store')
  const text = await response.text()
  assert.ok(text.endsWith('\n'))
  assert.deepEqual(text.slice(0, -1).split('\n').map(line => JSON.parse(line)),
    expected.map((fields, i) => ({ seq: i + 1, ...fields })))
}

async function assertHttpError(response, status, code) {
  assert.equal(response.status, status)
  assert.deepEqual(await response.json(), { error: { code } })
}

async function rawTurn(f, headers, chunks) {
  return new Promise((resolve, reject) => {
    const client = httpRequest(f.origin + turnPath(runId), { method: 'POST', headers, agent: false }, async response => {
      try {
        const body = []
        for await (const chunk of response) body.push(chunk)
        resolve({ status: response.statusCode, body: JSON.parse(Buffer.concat(body).toString('utf8')) })
      } catch (error) {
        reject(error)
      }
    })
    client.once('error', reject)
    for (const chunk of chunks) client.write(chunk)
    client.end()
  })
}

test('Pi executes the verified collision tool, then decides to dispatch round two', async t => {
  const f = await fixture(t, async (call, res) => {
    if (call.path.endsWith('/model-rounds/1')) {
      const body = Buffer.from(frames(delta('碰撞'), message('first-round text stays private', 'tool_use', [tool])))
      // Split the UTF-8 codepoint and leave multiple frames in the second write.
      const split = body.indexOf(Buffer.from('碰')) + 1
      res.writeHead(200, { 'content-type': 'application/x-ndjson' })
      res.write(body.subarray(0, split))
      await new Promise(resolve => setImmediate(resolve))
      res.end(body.subarray(split))
    } else if (call.path.endsWith(`/tools/${tool.id}`)) {
      writeTool(res)
    } else {
      writeModel(res, delta('never public'), message(withClaim(claim)))
    }
  })
  const input = f.body()
  input.deadlineAt = input.deadlineAt.replace('Z', '123+00:00') // Python's six fractional digits and UTC offset.
  await assertStream(await f.send({ input }), progress('model'), progress('tool'), progress('model'), draft(plainDraft, [claim]))
  assert.deepEqual(f.calls, [
    f.call('model-rounds/1', { afterToolCallId: null }),
    f.call(`tools/${tool.id}`, { name: toolName, arguments: {} }),
    f.call('model-rounds/2', { afterToolCallId: tool.id }),
  ])
})

test('a model stop without tools ends after one request and a new run starts fresh', async t => {
  const signed = { ...claim, value: '-2.5', receiptId: null }
  const f = await fixture(t, (_call, res) => writeModel(res, message(withClaim(signed))))
  for (const id of ['run_a', 'run_b']) {
    await assertStream(await f.send({ id }), progress('model'), draft(plainDraft, [signed]))
  }
  assert.deepEqual(f.calls, ['run_a', 'run_b'].map(id => f.call('model-rounds/1', { afterToolCallId: null }, id)))
})

test('unverified business results still permit a continuation, without a receipt', async t => {
  const f = await fixture(t, (call, res) => {
    if (call.path.endsWith('/model-rounds/1')) writeModel(res, message('', 'tool_use', [tool]))
    else if (call.path.endsWith('/model-rounds/2')) writeModel(res, message('Please confirm the initial velocity.'))
    else writeTool(res, { status: 'needs_input', code: 'CONDITIONS_UNCONFIRMED', receiptId: null, quantities: [] })
  })
  await assertStream(await f.send(), progress('model'), progress('tool'), progress('model'),
    draft('Please confirm the initial velocity.'))
  assert.equal(f.calls.length, 3)
})

test('unparseable or unauthorized draft claims fall back to an empty list', async t => {
  const texts = [claimText('{broken'), withClaim(claim), withClaim({ ...claim, receiptId: null, verified: true }),
    withClaim({ ...claim, value: 'NaN', receiptId: null })]
  let i = 0
  const f = await fixture(t, (_call, res) => writeModel(res, message(texts[i++])))
  for (const _text of texts) await assertStream(await f.send(), progress('model'), draft(plainDraft))
})

test('health is minimal; turn authorization is checked before reading or dispatching', async t => {
  const f = await fixture(t, () => assert.fail('unauthorized requests must not call Python'))
  const health = await fetch(f.origin + '/healthz')
  assert.equal(health.status, 200)
  assert.deepEqual(await health.json(), { status: 'ok' })
  const unauthorized = await f.send({ requestHeaders: { authorization: `Bearer ${f.body().runTicket}` } })
  assert.equal(unauthorized.headers.get('www-authenticate'), 'Bearer')
  await assertHttpError(unauthorized, 401, 'UNAUTHORIZED')
  await assertHttpError(await f.send({ requestHeaders: {} }), 401, 'UNAUTHORIZED')
  assert.deepEqual(await rawTurn(f, { ...f.headers, authorization: [f.headers.authorization, f.headers.authorization] }, []),
    { status: 401, body: { error: { code: 'UNAUTHORIZED' } } })
  await assertHttpError(await fetch(f.origin + turnPath(runId)), 405, 'METHOD_NOT_ALLOWED')
  await assertHttpError(await fetch(f.origin + turnPath(runId).replace('/v1/', '/v2/')), 404, 'NOT_FOUND')
  assert.deepEqual(f.calls, [])
})

test('turn input, URL parameters, encodings and byte limits fail closed', async t => {
  const f = await fixture(t, () => assert.fail('invalid turns must not call Python'))
  const bad = [
    { callbackUrl: f.callback }, { userId: 'user_forged' }, { limits: { maxModelRounds: 3, maxToolCalls: 1 } },
    { limits: { maxModelRounds: 2, maxToolCalls: 1, extra: true } }, { deadlineAt: '2026-02-30T12:00:00Z' },
    { deadlineAt: '2080-04-01T12:00:00+01:00' }, { runTicket: 'token\nwith-newline' }, { prompt: ' ' },
    { problemRef: { ...f.body().problemRef, revision: true } }, { problemRef: { ...f.body().problemRef, digest: 'a' } },
    { model: { ...f.body().model, maxOutputTokens: 9000 } }, { model: { ...f.body().model, url: f.callback } },
  ]
  for (const fields of bad) await assertHttpError(await f.send({ input: f.body(fields) }), 422, 'INVALID_TURN')
  await assertHttpError(await f.send({ id: '%2fother' }), 422, 'INVALID_TURN')
  await assertHttpError(await f.send({ input: f.body({ deadlineAt: '2000-01-01T00:00:00Z' }) }), 409, 'RUN_DEADLINE_EXCEEDED')
  await assertHttpError(await f.send({ requestHeaders: { ...f.headers, 'content-encoding': 'gzip' } }), 415, 'UNSUPPORTED_MEDIA_TYPE')
  assert.deepEqual(await rawTurn(f, f.headers, [Buffer.from([0xff])]),
    { status: 422, body: { error: { code: 'INVALID_TURN' } } })
  await assertHttpError(await f.send({ input: f.body({ prompt: 'q'.repeat(32_001) }) }), 422, 'INVALID_TURN')
  await assertHttpError(await f.send({ input: f.body({ prompt: 'q'.repeat(300 * 1024) }) }), 413, 'BODY_TOO_LARGE')
  assert.deepEqual(await rawTurn(f, f.headers, [Buffer.alloc(200 * 1024), Buffer.alloc(100 * 1024)]),
    { status: 413, body: { error: { code: 'BODY_TOO_LARGE' } } })
  assert.deepEqual(f.calls, [])
})

test('refusal, length and incomplete model streams never execute a tool or leak text', async t => {
  const offeredCall = message('provider content', 'tool_use', [tool])
  const cases = [
    [frames(delta('secret partial'), { ...offeredCall, stopReason: 'refusal' }), 'MODEL_REFUSAL'],
    [frames(delta('secret partial'), { ...offeredCall, stopReason: 'length' }), 'MODEL_LENGTH'],
    [frames(delta('secret partial')), 'MODEL_INCOMPLETE'],
    [frames(offeredCall).trimEnd(), 'MODEL_INCOMPLETE'],
    [frames(message(' ')), 'MODEL_INCOMPLETE'],
    [frames(offeredCall, message('extra final')), 'MODEL_PROTOCOL_ERROR'],
    [frames({ ...offeredCall, seq: 2 }), 'MODEL_PROTOCOL_ERROR'],
    [frames(message('\uD800')), 'MODEL_PROTOCOL_ERROR'],
    ['a'.repeat(257 * 1024), 'MODEL_PROTOCOL_ERROR'],
  ]
  let i = 0
  const f = await fixture(t, (_call, res) => {
    res.writeHead(200, { 'content-type': 'application/x-ndjson' })
    res.end(cases[i++][0])
  })
  for (const [, code] of cases) await assertStream(await f.send(), progress('model'), failure(code))
  assert.deepEqual(f.calls, cases.map(() => f.call('model-rounds/1', { afterToolCallId: null })))
})

test('a transport reset after the model sends a partial frame is incomplete', { timeout: 5000 }, async t => {
  const f = await fixture(t, (_call, res) => {
    // Deliberately claim more bytes than are sent so Node reports a broken callback body.
    res.writeHead(200, { 'content-type': 'application/x-ndjson', 'content-length': 400 })
    res.end(frames(delta('private partial')))
  })
  await assertStream(await f.send(), progress('model'), failure('MODEL_INCOMPLETE'))
  assert.equal(f.calls.length, 1)
})

test('rejects out-of-policy model tools, arguments, identifiers, and batches before dispatch', async t => {
  const offers = [[{ ...tool, name: 'shell' }], [{ ...tool, arguments: { massA: 99 } }],
    [{ ...tool, arguments: [] }], [{ ...tool, arguments: null }], [{ ...tool, id: '%2fother' }],
    [tool, { ...tool, id: 'call_two' }], []]
  let i = 0
  const f = await fixture(t, (_call, res) => writeModel(res, message('', 'tool_use', offers[i++])))
  for (const _offer of offers) await assertStream(await f.send(), progress('model'), failure('PI_TOOL_CALL_REJECTED'))
  assert.deepEqual(f.calls, offers.map(() => f.call('model-rounds/1', { afterToolCallId: null })))
})

test('a second model request for a tool is rejected without a second tool call or third round', async t => {
  const f = await fixture(t, (call, res) => {
    if (call.path.includes('/model-rounds/')) writeModel(res, message('', 'tool_use', [tool]))
    else writeTool(res)
  })
  await assertStream(await f.send(), progress('model'), progress('tool'), progress('model'), failure('PI_TOOL_CALL_REJECTED'))
  assert.deepEqual(f.calls.map(call => call.path), [
    callbackPath('model-rounds/1'), callbackPath(`tools/${tool.id}`), callbackPath('model-rounds/2'),
  ])
})

test('callback failures and redirects are terminal and never blindly retried', async t => {
  const cases = [
    [(res, origin) => res.writeHead(307, { location: origin + '/redirect-target' }).end('redirected response'), 'MODEL_CALLBACK_FAILED'],
    [res => res.writeHead(502).end('raw provider response'), 'MODEL_CALLBACK_FAILED'],
    [res => writeModel(res, failure('RAW_PROVIDER_CODE')), 'MODEL_CALLBACK_FAILED'],
    [res => writeModel(res, failure('MODEL_OUTCOME_UNKNOWN')), 'MODEL_OUTCOME_UNKNOWN'],
    [res => res.writeHead(409).end('opaque conflict'), 'PI_CALLBACK_CONFLICT'],
    [res => res.writeHead(409, { 'content-type': 'application/json' })
      .end(JSON.stringify({ error: { code: 'PI_LEASE_LOST', message: 'private scope information' } })), 'PI_LEASE_LOST'],
    [res => res.writeHead(409, { 'content-type': 'application/json' })
      .end(JSON.stringify({ error: { code: 'PI_ROUND_IN_PROGRESS', message: 'private checkpoint' } })), 'PI_ROUND_IN_PROGRESS'],
  ]
  let i = 0
  const f = await fixture(t, (_call, res) => cases[i++][0](res, f.callback))
  for (const [, code] of cases) await assertStream(await f.send(), progress('model'), failure(code))
  assert.deepEqual(f.calls, cases.map(() => f.call('model-rounds/1', { afterToolCallId: null })))
})

test('a failed or malformed Python tool reply does not start another model round', async t => {
  const cases = [
    [res => res.writeHead(503).end('private failure'), 'PI_TOOL_CALLBACK_FAILED'],
    [res => writeTool(res, { ...verification, receiptId: null }), 'PI_TOOL_PROTOCOL_ERROR'],
    [res => writeTool(res, { ...verification, status: 'unverified', code: 'ENGINE_UNAVAILABLE' }), 'PI_TOOL_PROTOCOL_ERROR'],
  ]
  let i = 0
  const f = await fixture(t, (call, res) => {
    if (call.path.endsWith('/model-rounds/1')) writeModel(res, message('', 'tool_use', [tool]))
    else cases[i++][0](res)
  })
  for (const [, code] of cases) await assertStream(await f.send(), progress('model'), progress('tool'), failure(code))
  assert.deepEqual(f.calls, cases.flatMap(() => [f.call('model-rounds/1', { afterToolCallId: null }),
    f.call(`tools/${tool.id}`, { name: toolName, arguments: {} })]))
})

test('overlong drafts close with an error and no skipped sequence', async t => {
  const texts = ['a'.repeat(32_001), '\u0000'.repeat(23_000)]
  let i = 0
  const f = await fixture(t, (_call, res) => writeModel(res, message(texts[i++])))
  for (const _text of texts) await assertStream(await f.send(), progress('model'), failure('PI_DRAFT_TOO_LARGE'))
})

test('a concurrent request for the same run returns 409 without another callback', { timeout: 5000 }, async t => {
  const started = Promise.withResolvers()
  const finish = Promise.withResolvers()
  const f = await fixture(t, async (_call, res) => {
    started.resolve()
    await finish.promise
    writeModel(res, message(plainDraft))
  })
  const first = await f.send()
  await started.promise
  try {
    await assertHttpError(await f.send(), 409, 'RUN_IN_PROGRESS')
  } finally {
    finish.resolve()
  }
  await assertStream(first, progress('model'), draft(plainDraft))
  assert.equal(f.calls.length, 1)
})

test('the run deadline aborts a live model request and writes one error terminal', { timeout: 25000 }, async t => {
  const closed = Promise.withResolvers()
  const f = await fixture(t, (_call, res) => {
    res.once('close', closed.resolve)
    res.writeHead(200, { 'content-type': 'application/x-ndjson' })
    res.write(frames(delta('never publish this')))
  })
  const input = f.body({ deadlineAt: new Date(Date.now() + 15000).toISOString() })
  await assertStream(await f.send({ input }), progress('model'), failure('RUN_DEADLINE_EXCEEDED'))
  await closed.promise
  assert.equal(f.calls.length, 1)
})

test('a disconnected Python caller aborts an in-flight tool without a follow-up', { timeout: 5000 }, async t => {
  const started = Promise.withResolvers()
  const closed = Promise.withResolvers()
  const f = await fixture(t, (call, res) => {
    if (call.path.endsWith('/model-rounds/1')) writeModel(res, message('', 'tool_use', [tool]))
    else {
      res.once('close', closed.resolve)
      started.resolve()
    }
  })
  const controller = new AbortController()
  const response = await f.send({ signal: controller.signal })
  assert.equal(response.status, 200)
  await started.promise
  controller.abort()
  await assert.rejects(response.text(), { name: 'AbortError' })
  await closed.promise
  assert.deepEqual(f.calls.map(call => call.path), [callbackPath('model-rounds/1'), callbackPath(`tools/${tool.id}`)])
})

test('startup rejects unsafe callback bases and service-token mounts', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'physicsos-pi-config-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'token')
  const link = join(dir, 'symlink')
  await writeFile(path, randomBytes(32).toString('hex'), { mode: 0o644 })
  await symlink(path, link)
  for (const callbackUrl of ['file:///tmp', 'http://user:password@localhost:1', 'http://localhost/path', 'http://localhost?x=1']) {
    await assert.rejects(createPiServer({ tokenFile: path, callbackUrl }), /PHYSICSOS_PI_CALLBACK_URL/)
  }
  for (const tokenFile of [path, link, 'relative', undefined]) {
    await assert.rejects(createPiServer({ tokenFile, callbackUrl: 'http://localhost:1' }), /PHYSICSOS_PI_SERVICE_TOKEN_FILE/)
  }
})
