import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createPiServer } from '../src/server.mjs'

const runId = 'run_goals'
const turnPath = `/internal/pi/v5/runs/${runId}/turn`
const problemRef = { problemId: 'p_goals', revision: 2, digest: 'b'.repeat(64) }
const assessmentId = 'assessment_goals'
const jsonHeaders = { 'content-type': 'application/json; charset=utf-8' }
const progress = { type: 'progress', status: 'tool' }
const error = code => ({ type: 'error', code })
const draft = (...claims) => ({ type: 'draft', claims: [],
  text: JSON.stringify({ schema: 'physics.pi-claims/1', assessmentId, claims }) })
const assess = (targets, fields = {}) => ({ assessment: {
  schema: 'physics.condition-assessment/1', assessmentId, runId, problemRef,
  scope: { kind: 'original' }, modelRule: { id: 'smooth_incline', version: 1 }, targets, ...fields,
} })
const target = (targetId, status = 'sufficient', form = 'numeric') => ({ targetId, status, form })
const success = (targetId, receiptId = `receipt_${targetId}`) => ({ targetId, receiptId, status: 'verified', code: 'OK' })
const ref = ({ targetId, receiptId }) => ({ targetId, receiptId })
const reply = (res, data) => res.writeHead(200, jsonHeaders).end(JSON.stringify(data))

async function listen(t, server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => {
    server.close(resolve)
    server.closeAllConnections()
  }))
  return `http://127.0.0.1:${server.address().port}`
}

async function fixture(t, handle) {
  const dir = await mkdtemp(join(tmpdir(), 'physicsos-pi-v5-test-'))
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
      const call = { path: req.url, method: req.method, authorization: req.headers.authorization,
        body: JSON.parse(Buffer.concat(chunks).toString('utf8')) }
      calls.push(call)
      await handle(call, res)
    } catch (failure) {
      callbackErrors.push(failure)
      res.destroy()
    }
  }))
  const origin = await listen(t, await createPiServer({ tokenFile, callbackUrl,
    selectContext: () => assert.fail('the goal skill has no model round or history selection') }))
  const headers = { ...jsonHeaders, authorization: `Bearer ${token}` }
  const body = overrides => ({ runTicket: ticket, deadlineAt: new Date(Date.now() + 5000).toISOString(),
    problemRef, prompt: 'Find the acceleration and normal force.', limits: { maxToolCalls: 2 }, ...overrides })
  const call = (id, name, args) => ({ path: `/internal/agent/v5/runs/${runId}/tools/${id}`, method: 'POST',
    authorization: `Bearer ${ticket}`, body: { name, arguments: args } })
  return {
    origin, headers, calls, body,
    assessCall: call('assess', 'physics_assess_conditions', {}),
    verifyCall: (...targetIds) => call('verify', 'physics_verify_claims', { assessmentId, targetIds }),
    send({ input = body(), path = turnPath, requestHeaders = headers, signal } = {}) {
      return fetch(origin + path, { method: 'POST', headers: requestHeaders, body: JSON.stringify(input), signal })
    },
  }
}

async function assertStream(response, ...frames) {
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'application/x-ndjson; charset=utf-8')
  assert.equal(response.headers.get('cache-control'), 'no-store')
  const text = await response.text()
  assert.ok(text.endsWith('\n'))
  assert.deepEqual(text.slice(0, -1).split('\n').map(line => JSON.parse(line)),
    frames.map((fields, i) => ({ seq: i + 1, ...fields })))
}

async function assertHttpError(response, status, code) {
  assert.equal(response.status, status)
  assert.deepEqual(await response.json(), { error: { code } })
}

test('Pi assesses an incline, verifies the determined acceleration and leaves the support-force formula with Python', async t => {
  const checked = success('a_parallel')
  const assessment = assess([
    target('a_parallel'), { ...target('normal_force', 'needs_input'), missing: ['mass'] },
    { ...target('normal_force_expr', 'sufficient', 'expression'), formula: 'N = m g cos(theta)', freeSymbols: ['m'] },
    target('speed_at_bottom', 'unsupported'), target('unregistered_numeric_goal'),
  ])
  const f = await fixture(t, (call, res) => reply(res, call.path.endsWith('/assess') ? assessment : {
    receipts: [{ ...checked, schema: 'physics.verification-receipt/1', runId, problemRef, assessmentId,
      scope: { kind: 'original' }, claim: { value: '4.9', unit: 'm/s²' }, coverage: ['a_parallel'] }],
  }))
  const input = f.body({ prompt: '不要只给公式，也不要忘记运行仿真。' })
  input.deadlineAt = input.deadlineAt.replace('Z', '000+00:00')
  await assertStream(await f.send({ input }), progress, progress, draft(ref(checked)))
  assert.deepEqual(f.calls, [f.assessCall, f.verifyCall('a_parallel')])
})

test('Pi batches sufficient incline targets and takes no reference from a failed receipt', async t => {
  const checked = success('normal_force')
  const f = await fixture(t, (call, res) => reply(res, call.path.endsWith('/assess')
    ? assess([target('a_parallel'), target('normal_force')])
    : { receipts: [checked, { targetId: 'a_parallel', receiptId: 'not_publishable',
      status: 'unverified', code: 'ENGINE_EVIDENCE_INCOMPLETE' }] }))
  await assertStream(await f.send(), progress, progress, draft(ref(checked)))
  assert.deepEqual(f.calls, [f.assessCall, f.verifyCall('a_parallel', 'normal_force')])
})

test('a sticking collision with ambiguous direction ends at assessment, but a sufficient common velocity goes to verification', async t => {
  let status = 'needs_input'
  const checked = success('common_vx')
  const f = await fixture(t, (call, res) => reply(res, call.path.endsWith('/assess')
    ? assess([target('common_vx', status)], { modelRule: { id: 'collision_1d_inelastic', version: '1' } })
    : { receipts: [{ ...checked, claim: { value: '0', unit: 'm/s' } }] }))
  const input = () => f.body({ prompt: "Don't just give the formula, and do not skip the simulation." })
  await assertStream(await f.send({ input: input() }), progress, draft())
  status = 'sufficient'
  await assertStream(await f.send({ input: input() }), progress, progress, draft(ref(checked)))
  assert.deepEqual(f.calls, [f.assessCall, f.assessCall, f.verifyCall('common_vx')])
})

test('a new unsupported goal or rule can be assessed without an optional verification attempt', async t => {
  const assessment = assess([
    target('future_goal', 'unsupported', 'predicate'), target('a_parallel', 'conflict'),
    target('normal_force', 'sufficient', 'expression'),
  ], { modelRule: { id: 'future_model', version: '2', metadata: ['not used by Pi'] } })
  const f = await fixture(t, (_call, res) => reply(res, assessment))
  await assertStream(await f.send(), progress, draft())
  assert.deepEqual(f.calls, [f.assessCall])
})

test('explicit Chinese and English simulation declines or formulas-only requests still assess', async t => {
  const f = await fixture(t, (_call, res) => reply(res, assess([target('a_parallel')])))
  const prompts = [
    '不要做数值仿真', '不用计算机模拟', '不做仿真', '不调用仿真', '不运行任何模拟', '不进行仿真',
    '请跳过这一步的模拟', '无需做仿真', '不必再运行模拟', '只给公式', '请只列出公式', '只要公式', '只给公式，不做仿真',
    'No simulation, please.', 'Please skip the computer simulation.', 'Don’t run a numerical simulation.',
    'Solve without simulating.', 'Do not simulate.', 'No need to perform a simulation.', 'Formulas only.', 'Only show the formula.',
    'Give me only the formula.', 'Skip running the simulation.',
  ]
  for (const prompt of prompts) await assertStream(await f.send({ input: f.body({ prompt }) }), progress, draft())
  assert.deepEqual(f.calls, prompts.map(() => f.assessCall))
})

test('turn auth, method, identity, media type, envelope, deadline and size are checked before dispatch', async t => {
  const f = await fixture(t, () => assert.fail('invalid turns must not reach Python'))
  const unauthorized = await f.send({ requestHeaders: { ...f.headers, authorization: `Bearer ${f.body().runTicket}` } })
  assert.equal(unauthorized.headers.get('www-authenticate'), 'Bearer')
  await assertHttpError(unauthorized, 401, 'UNAUTHORIZED')
  await assertHttpError(await fetch(f.origin + turnPath), 405, 'METHOD_NOT_ALLOWED')
  await assertHttpError(await f.send({ path: turnPath.replace(runId, '%2Fother') }), 422, 'INVALID_TURN')
  await assertHttpError(await f.send({ requestHeaders: { ...f.headers, 'content-encoding': 'gzip' } }), 415, 'UNSUPPORTED_MEDIA_TYPE')
  const invalidInputs = [
    { model: {} }, { tools: [] }, { callbackUrl: f.origin }, { runTicket: 'with\nnewline' },
    { limits: { maxToolCalls: 1 } }, { limits: { maxToolCalls: 2, maxModelRounds: 0 } },
    { problemRef: null }, { problemRef: { ...problemRef, revision: '2' } }, { problemRef: { ...problemRef, digest: 'bad' } },
    { deadlineAt: '2026-02-30T12:00:00Z' }, { deadlineAt: '2080-01-01T00:00:00+08:00' },
    { prompt: ' ' }, { prompt: '\ud800' }, { prompt: 'x'.repeat(32_001) },
  ]
  for (const fields of invalidInputs) await assertHttpError(await f.send({ input: f.body(fields) }), 422, 'INVALID_TURN')
  await assertHttpError(await f.send({ input: f.body({ deadlineAt: '2000-01-01T00:00:00Z' }) }), 409, 'RUN_DEADLINE_EXCEEDED')
  await assertHttpError(await f.send({ input: f.body({ prompt: 'x'.repeat(300 * 1024) }) }), 413, 'BODY_TOO_LARGE')
  assert.deepEqual(f.calls, [])
})

test('invalid, stale and non-original assessments cannot dispatch verification', async t => {
  let result
  const f = await fixture(t, (_call, res) => reply(res, result))
  const invalid = [
    { schema: 'physics.condition-assessment/2' }, { runId: 'other_run' }, { assessmentId: '../other' },
    { problemRef: { ...problemRef, problemId: 'other_problem' } }, { problemRef: { ...problemRef, revision: 1 } },
    { problemRef: { ...problemRef, digest: 'c'.repeat(64) } }, { scope: { kind: 'hypothesis' } },
    { targets: [target('a_parallel'), target('a_parallel', 'conflict')] }, { targets: [null] }, { modelRule: undefined },
  ]
  for (const fields of invalid) {
    result = assess([target('a_parallel')], fields)
    await assertStream(await f.send(), progress, error('PI_TOOL_PROTOCOL_ERROR'))
  }
  assert.deepEqual(f.calls, invalid.map(() => f.assessCall))
})

test('foreign, unselected, malformed and aliased receipt references never produce a draft', async t => {
  let receipts
  const selected = [target('a_parallel'), target('normal_force')]
  const f = await fixture(t, (call, res) => reply(res, call.path.endsWith('/assess') ? assess([
    ...selected, target('common_vx', 'needs_input'), target('normal_force_expr', 'sufficient', 'expression'),
  ]) : { receipts }))
  const invalid = [
    [success('totally_new_goal')], [success('common_vx')], [success('normal_force_expr')],
    [success('a_parallel', 'receipt/forged')], [success('a_parallel', null)],
    [{ ...success('a_parallel'), code: 'ENGINE_UNAVAILABLE' }],
    [{ ...success('a_parallel'), runId: 'other_run' }], [{ ...success('a_parallel'), assessmentId: 'other_assessment' }],
    [{ ...success('a_parallel'), problemRef: { ...problemRef, revision: 1 } }],
    [{ ...success('a_parallel'), schema: 'physics.verification-receipt/2' }],
    [success('a_parallel'), success('a_parallel', 'another_receipt')],
    [success('a_parallel', 'same_receipt'), success('normal_force', 'same_receipt')],
    [success('a_parallel', 'same_receipt'), { ...success('normal_force', 'same_receipt'),
      status: 'conflict', code: 'EVIDENCE_DISAGREEMENT' }],
  ]
  for (receipts of invalid) await assertStream(await f.send(), progress, progress, error('PI_TOOL_PROTOCOL_ERROR'))
  assert.deepEqual(f.calls, invalid.flatMap(() => [f.assessCall, f.verifyCall('a_parallel', 'normal_force')]))
})

test('redirect, over-limit chunked callback and malformed JSON do not retry or leak callback text', async t => {
  let handle
  const f = await fixture(t, (call, res) => handle(call, res))
  const cases = [
    [(_call, res) => res.writeHead(307, { location: '/private' }).end('private redirect body'), 'PI_TOOL_CALLBACK_FAILED'],
    [(_call, res) => { res.writeHead(200, jsonHeaders).write('x'.repeat(64 * 1024)); res.end('x') }, 'PI_TOOL_PROTOCOL_ERROR'],
    [(_call, res) => res.writeHead(200, jsonHeaders).end('private, not JSON'), 'PI_TOOL_PROTOCOL_ERROR'],
  ]
  for (const [replyWith, code] of cases) {
    handle = replyWith
    await assertStream(await f.send(), progress, error(code))
  }
  assert.deepEqual(f.calls, cases.map(() => f.assessCall))
})

test('an active goal turn excludes duplicate and legacy turns; the deadline aborts and releases it', { timeout: 5000 }, async t => {
  const started = Promise.withResolvers()
  const closed = Promise.withResolvers()
  let hold = true
  const f = await fixture(t, (_call, res) => {
    if (!hold) return reply(res, assess([target('a_parallel', 'needs_input')]))
    res.once('close', closed.resolve)
    res.writeHead(200, jsonHeaders).write('{"assessment":')
    started.resolve()
  })
  const response = await f.send({ input: f.body({ deadlineAt: new Date(Date.now() + 1000).toISOString() }) })
  await started.promise
  await assertHttpError(await f.send(), 409, 'RUN_IN_PROGRESS')
  await assertHttpError(await f.send({ path: turnPath.replace('/v5/', '/v1/'), input: f.body({
    model: { id: 'test', contextWindow: 8192, maxOutputTokens: 512 }, limits: { maxModelRounds: 2, maxToolCalls: 1 },
  }) }), 409, 'RUN_IN_PROGRESS')
  await assertStream(response, progress, error('RUN_DEADLINE_EXCEEDED'))
  await closed.promise
  hold = false
  await assertStream(await f.send(), progress, draft())
  assert.deepEqual(f.calls, [f.assessCall, f.assessCall])
})

test('a disconnected caller aborts an in-flight verification without retrying', { timeout: 5000 }, async t => {
  const started = Promise.withResolvers()
  const closed = Promise.withResolvers()
  const f = await fixture(t, (call, res) => {
    if (call.path.endsWith('/assess')) return reply(res, assess([target('a_parallel')]))
    res.once('close', closed.resolve)
    res.writeHead(200, jsonHeaders).write('{"receipts":')
    started.resolve()
  })
  const controller = new AbortController()
  const response = await f.send({ signal: controller.signal })
  await started.promise
  controller.abort()
  await assert.rejects(response.text(), { name: 'AbortError' })
  await closed.promise
  assert.deepEqual(f.calls, [f.assessCall, f.verifyCall('a_parallel')])
})
