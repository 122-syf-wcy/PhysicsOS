import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createActionRuntime } from '../src/action-runtime.mjs'
import { Fault } from '../src/protocol.mjs'

const action = (id, name = 'read', args = {}) => ({ id, name, arguments: args })
const rejected = { code: 'PI_TOOL_CALL_REJECTED' }

function fixture({ limit = 3, progress = () => {}, invoke, accept } = {}) {
  const controller = new AbortController()
  const dispatched = []
  const runtime = createActionRuntime({
    signal: controller.signal, limits: { model: 0, tool: limit }, progress,
    capabilities: { model: new Map(), tool: new Map([
      ['read', {
        validate: ({ arguments: args }) => Object.keys(args).length === 0,
        invoke(call, signal) {
          dispatched.push(call.id)
          return invoke ? invoke(call, signal) : { status: 'insufficient' }
        },
        accept,
      }],
      ['follow', {
        validate: (call, [prior]) => call.arguments.after === prior?.id && prior.result.status === 'insufficient',
        invoke(call) {
          dispatched.push(call.id)
          return { status: 'complete' }
        },
      }],
    ]) },
  })
  return { controller, dispatched, runtime }
}

test('validates every offered action before dispatch and accepts only the offered order and arguments', async () => {
  const { dispatched, runtime } = fixture()
  const first = action('first'), second = action('second')
  for (const bad of [action('second', 'unknown'), action('second', 'read', { widened: true }), first]) {
    assert.throws(() => runtime.offer('tool', [first, bad]), rejected)
    await assert.rejects(runtime.execute('tool', first), rejected)
  }
  assert.deepEqual(dispatched, [])

  runtime.offer('tool', [first, second])
  await assert.rejects(runtime.execute('tool', second), rejected)
  await assert.rejects(runtime.execute('tool', action('first', 'read', { widened: true })), rejected)
  await runtime.execute('tool', first)
  assert.throws(() => runtime.completed('tool'), rejected)
  await runtime.execute('tool', second)
  assert.deepEqual(runtime.completed('tool').map(({ id }) => id), ['first', 'second'])
  assert.deepEqual(dispatched, ['first', 'second'])
})

test('allows a follow-up on insufficient evidence with the accepted receipt and retains the turn budget', async () => {
  const { dispatched, runtime } = fixture({ limit: 2 })
  const first = action('first'), follow = action('second', 'follow', { after: first.id })
  runtime.offer('tool', [first])
  await runtime.execute('tool', first)
  assert.throws(() => runtime.offer('tool', [follow], ['other']), rejected)
  assert.throws(() => runtime.offer('tool', [action('second', 'follow', { after: 'other' })], [first.id]), rejected)
  assert.throws(() => runtime.offer('tool', [first], [first.id]), rejected)
  assert.throws(() => runtime.offer('model', [action('model')], [first.id]), { code: 'MODEL_LIMIT_EXCEEDED' })
  runtime.offer('tool', [follow], [first.id])
  assert.deepEqual(await runtime.execute('tool', follow), { status: 'complete' })
  assert.throws(() => runtime.offer('tool', [action('third')], [follow.id]), { code: 'PI_TOOL_LIMIT_EXCEEDED' })
  assert.deepEqual(dispatched, ['first', 'second'])
})

test('a dispatch aborted during progress does not invoke the capability', async () => {
  const { controller, dispatched, runtime } = fixture({ progress: () => controller.abort() })
  const first = action('first')
  runtime.offer('tool', [first])
  await assert.rejects(runtime.execute('tool', first), { name: 'AbortError' })
  assert.deepEqual(dispatched, [])
})

test('a late result after cancellation cannot settle an action or advance the batch', async () => {
  const pending = Promise.withResolvers()
  const { controller, dispatched, runtime } = fixture({ invoke: () => pending.promise })
  const first = action('first'), second = action('second')
  runtime.offer('tool', [first, second])
  const running = runtime.execute('tool', first)
  await assert.rejects(runtime.execute('tool', first), rejected)
  controller.abort()
  pending.resolve({ status: 'complete' })
  await assert.rejects(running, { name: 'AbortError' })
  assert.throws(() => runtime.completed('tool'), { name: 'AbortError' })
  await assert.rejects(runtime.execute('tool', second), { name: 'AbortError' })
  assert.deepEqual(dispatched, ['first'])
})

test('a protocol failure stops the rest of an already offered batch', async () => {
  const { dispatched, runtime } = fixture({ accept: () => { throw new Fault('PI_TOOL_PROTOCOL_ERROR') } })
  const first = action('first'), second = action('second')
  runtime.offer('tool', [first, second])
  await assert.rejects(runtime.execute('tool', first), { code: 'PI_TOOL_PROTOCOL_ERROR' })
  await assert.rejects(runtime.execute('tool', second), rejected)
  assert.throws(() => runtime.completed('tool'), rejected)
  assert.deepEqual(dispatched, ['first'])
})
