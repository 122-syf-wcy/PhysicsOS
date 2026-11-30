import { describe, expect, it, vi } from 'vitest'
import { EXPERIMENT_VALIDATION_CHECKS, MemoryJobTable, TaskStore, type JobEvent, type TaskRecord, type ValidationReport } from '@physicsos/agent-jobs'
import { GenerationExecutionError, GenerationInfrastructureError, GenerationService } from '../src/index.ts'
import type { GenerationIdentity } from '../src/index.ts'

const identity: GenerationIdentity = { userKey: 'user-a', ownerSessionId: 'session-a', sceneId: 'scene-a', sceneRevision: 4, sceneSha256: 'a'.repeat(64) }
const candidate = { ref: 'artifact-a', sha256: 'b'.repeat(64) }
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (reason?: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => { resolve = resolvePromise; reject = rejectPromise })
  return { promise, resolve, reject }
}
const setup = () => {
  let clock = new Date('2026-11-20T00:00:00Z'), current: GenerationIdentity | undefined = { ...identity }
  const table = new MemoryJobTable()
  const store = new TaskStore({ tasks: table, now: () => clock, leaseMs: 60_000 })
  const events: JobEvent[] = []
  const report = (task: TaskRecord, passed = true): ValidationReport => ({ version: 1, passed,
    candidateSha256: task.attempts.at(-1)!.candidateSha256!, binding: { taskId: task.id, leaseEpoch: task.leaseEpoch,
      userKey: identity.userKey, ownerSessionId: identity.ownerSessionId, sceneId: identity.sceneId,
      sceneRevision: identity.sceneRevision, inputSha256: identity.sceneSha256 },
    checks: EXPERIMENT_VALIDATION_CHECKS.map(name => ({ name, passed })), finishedAt: clock.toISOString(),
    expiresAt: new Date(clock.getTime() + 30_000).toISOString() })
  const validate = vi.fn(async ({ task }: { task: TaskRecord }) => report(task))
  const publish = vi.fn(async ({ event }: { event: JobEvent }) => { events.push(event) })
  const service = new GenerationService({ store, now: () => clock, current: () => current, validate, publish })
  const request = { ...identity, id: 'operation-a', requestSha256: 'c'.repeat(64), experimentId: 'free-fall', scene: { id: 'scene-a', revision: 4 } }
  const handle = { taskId: request.id, userKey: identity.userKey, ownerSessionId: identity.ownerSessionId }
  return { table, store, service, request, handle, report, validate, publish, events,
    setCurrent: (next: GenerationIdentity | undefined) => { current = next }, advance: (ms: number) => { clock = new Date(clock.getTime() + ms) } }
}

describe('shared generation authority', () => {
  it('does not publish or expose a frozen candidate while browser acceptance is pending', async () => {
    const h = setup(), pending = deferred<ValidationReport>()
    await h.service.submit(h.request)
    h.validate.mockImplementation(() => pending.promise)
    const executor = { execute: vi.fn(async () => candidate) }
    const work = h.service.execute(h.handle, executor)
    await vi.waitFor(() => expect(h.validate).toHaveBeenCalledTimes(1))
    expect(h.store.get(h.handle.taskId, identity.userKey).status).toBe('validating')
    expect(h.events.some(event => event.kind === 'validated')).toBe(false)
    expect(() => h.service.assertPublished(h.handle, identity, candidate)).toThrow()
    pending.resolve(h.report(h.store.get(h.handle.taskId, identity.userKey)))
    const result = await work
    expect(result.status).toBe('ready')
    expect(result.publishedAt).toBeDefined()
    expect(h.service.assertPublished(h.handle, identity, candidate).status).toBe('ready')
    expect(executor.execute).toHaveBeenCalledTimes(1)
  })

  it('shares one execution for duplicate same-operation calls', async () => {
    const h = setup(), generation = deferred<typeof candidate>()
    await h.service.submit(h.request)
    const executor = { execute: vi.fn(() => generation.promise) }
    const first = h.service.execute(h.handle, executor), second = h.service.execute(h.handle, executor)
    generation.resolve(candidate)
    expect(await first).toMatchObject({ status: 'ready' })
    expect(await second).toMatchObject({ status: 'ready' })
    expect(executor.execute).toHaveBeenCalledTimes(1)
  })

  it('deduplicates a completed persisted operation across restart and refuses changed request facts', async () => {
    const h = setup(), execute = vi.fn(async () => candidate)
    await h.service.submit(h.request)
    const completed = await h.service.execute(h.handle, { execute })
    h.advance(601_000)
    const restarted = new GenerationService(h.service.options)
    expect(await restarted.submit(h.request)).toEqual(completed)
    expect(await restarted.execute(h.handle, { execute })).toEqual(completed)
    expect(execute).toHaveBeenCalledTimes(1)
    await expect(restarted.submit({ ...h.request, sceneRevision: identity.sceneRevision + 1 })).rejects.toMatchObject({ code: 'TASK_CONFLICT' })
    await expect(restarted.submit({ ...h.request, requestSha256: 'd'.repeat(64) })).rejects.toMatchObject({ code: 'TASK_CONFLICT' })
    await expect(restarted.submit({ ...h.request, scene: { id: 'other-scene', revision: identity.sceneRevision } })).rejects.toMatchObject({ code: 'TASK_CONFLICT' })
  })

  it('joins a live operation during recovery instead of failing its in-flight attempt', async () => {
    const h = setup(), generation = deferred<typeof candidate>()
    await h.service.submit(h.request)
    const executor = { execute: vi.fn(() => generation.promise) }
    const work = h.service.execute(h.handle, executor)
    await vi.waitFor(() => expect(executor.execute).toHaveBeenCalledTimes(1))
    const recovered = h.service.recover(h.handle)
    expect(h.service.isRunning(h.handle.taskId)).toBe(true)
    generation.resolve(candidate)
    expect((await work).status).toBe('ready')
    expect((await recovered).status).toBe('ready')
    expect(executor.execute).toHaveBeenCalledTimes(1)
  })

  it('exposes accepted evidence to the publisher before acknowledgement without waiting on published state', async () => {
    const h = setup(), acknowledgement = deferred<void>()
    await h.service.submit(h.request)
    h.publish.mockImplementation(async ({ event }) => {
      if (event.kind === 'validated') await acknowledgement.promise
      h.events.push(event)
    })
    const work = h.service.execute(h.handle, { execute: async () => candidate })
    await vi.waitFor(() => expect(h.publish.mock.calls.some(([call]) => call.event.kind === 'validated')).toBe(true))
    const accepted = h.service.assertAccepted(h.handle, identity, candidate)
    expect(accepted.status).toBe('validating')
    expect(accepted.publishedAt).toBeUndefined()
    expect(() => h.service.assertPublished(h.handle, identity, candidate)).toThrow()
    acknowledgement.resolve(undefined)
    expect((await work).status).toBe('ready')
    expect(() => h.service.assertAccepted(h.handle, identity, candidate)).toThrow()
    expect(h.service.assertPublished(h.handle, identity, candidate).status).toBe('ready')
  })

  it.each(['user', 'session', 'revision', 'hash'] as const)('rejects a scene or ownership move during validation: %s', async change => {
    const h = setup()
    await h.service.submit(h.request)
    h.validate.mockImplementation(async ({ task }) => {
      h.setCurrent({ ...identity, ...(change === 'user' ? { userKey: 'other' } : change === 'session' ? { ownerSessionId: 'other' }
        : change === 'revision' ? { sceneRevision: 5 } : { sceneSha256: 'd'.repeat(64) }) })
      return h.report(task)
    })
    const result = await h.service.execute(h.handle, { execute: async () => candidate })
    expect(result.status).toBe('superseded')
    expect(h.events.some(event => event.kind === 'validated')).toBe(false)
    expect(() => h.service.assertPublished(h.handle, identity, candidate)).toThrow()
  })

  it('keeps infrastructure failures recoverable without spending another model call', async () => {
    const h = setup(), executor = { execute: vi.fn(async () => candidate) }
    await h.service.submit(h.request)
    h.validate.mockRejectedValueOnce(new GenerationInfrastructureError('WORKER_UNREACHABLE', 'worker unavailable'))
    const queued = await h.service.execute(h.handle, executor)
    expect(queued.status).toBe('queued')
    expect(queued.modelAttempts).toBe(1)
    const result = await h.service.recover(h.handle)
    expect(result.status).toBe('ready')
    expect(executor.execute).toHaveBeenCalledTimes(1)
    expect(result.modelAttempts).toBe(1)
  })

  it('looks up an unknown model-side outcome after infrastructure failure without issuing another model operation', async () => {
    const h = setup()
    await h.service.submit(h.request)
    const execute = vi.fn(async () => { throw new GenerationInfrastructureError('MODEL_TRANSPORT', 'transport interrupted') })
    expect((await h.service.execute(h.handle, { execute })).status).toBe('queued')
    const recover = vi.fn(async () => candidate)
    const restarted = new GenerationService(h.service.options)
    const result = await restarted.recover(h.handle, { execute, recover })
    expect(result.status).toBe('ready')
    expect(result.modelAttempts).toBe(1)
    expect(result.attempts.at(-1)?.modelAttempt).toBe(1)
    expect(execute).toHaveBeenCalledTimes(1)
    expect(recover).toHaveBeenCalledTimes(1)
    expect(recover.mock.calls[0]).toBeDefined()
    expect(recover).toHaveBeenCalledWith(expect.objectContaining({ operationId: `${h.request.id}:attempt:1`, attempt: 1 }))
  })

  it.each(['no-lookup', 'unknown-outcome'] as const)('refuses to repeat an unconfirmed model side effect: %s', async mode => {
    const h = setup()
    await h.service.submit(h.request)
    await h.service.execute(h.handle, { execute: async () => { throw new GenerationInfrastructureError('MODEL_TRANSPORT', 'transport interrupted') } })
    const execute = vi.fn(async () => candidate), recover = vi.fn(async () => undefined)
    const result = await new GenerationService(h.service.options).recover(h.handle, { execute, ...(mode === 'no-lookup' ? {} : { recover }) })
    expect(result).toMatchObject({ status: 'failed', code: 'EXECUTION_INTERRUPTED', modelAttempts: 1 })
    expect(execute).not.toHaveBeenCalled()
    expect(h.validate).not.toHaveBeenCalled()
  })

  it('keeps the original operation identity if a second process also crashes before candidate recovery', async () => {
    const h = setup()
    await h.service.submit(h.request)
    const first = await h.store.claim(h.request.id, 'first')
    await h.store.beginExecution(h.request.id, first!.epoch)
    h.advance(61_000)
    await h.store.claim(h.request.id, 'crashed-before-lookup')
    h.advance(61_000)
    const execute = vi.fn(async () => candidate), recover = vi.fn(async () => candidate)
    const result = await new GenerationService(h.service.options).recover(h.handle, { execute, recover })
    expect(result).toMatchObject({ status: 'ready', modelAttempts: 1 })
    expect(execute).not.toHaveBeenCalled()
    expect(recover).toHaveBeenCalledWith(expect.objectContaining({ operationId: `${h.request.id}:attempt:1`, attempt: 1 }))
  })

  it('recovers a validation-only task after worker failure without spending a model repair', async () => {
    const h = setup()
    await h.service.submit(h.request)
    const first = await h.store.claim(h.handle.taskId, 'first')
    await h.store.beginExecution(h.handle.taskId, first!.epoch)
    await h.store.recordCandidate(h.handle.taskId, first!.epoch, candidate)
    await h.store.beginValidation(h.handle.taskId, first!.epoch)
    await h.store.recordValidation(h.handle.taskId, first!.epoch, h.report(h.store.get(h.handle.taskId, identity.userKey), false))
    await h.store.finish(h.handle.taskId, first!.epoch, { status: 'rejected', code: 'ACCEPTANCE_REJECTED' })
    h.validate.mockRejectedValueOnce(new GenerationInfrastructureError('WORKER_RESTARTING', 'worker unavailable'))
    expect(await h.service.revalidate(h.handle)).toMatchObject({ status: 'queued', validationOnly: true, modelAttempts: 1 })
    h.validate.mockImplementation(async ({ task }) => h.report(task, false))
    const execute = vi.fn(async () => candidate)
    const recovered = await new GenerationService(h.service.options).recover(h.handle, { execute })
    expect(recovered).toMatchObject({ status: 'failed', code: 'ACCEPTANCE_REJECTED', validationOnly: true, modelAttempts: 1 })
    expect(recovered.attempts.at(-1)?.candidateSha256).toBe(candidate.sha256)
    expect(h.validate).toHaveBeenCalledTimes(2)
    expect(execute).not.toHaveBeenCalled()
  })

  it('resumes a durably queued repair as its next bounded operation after restart', async () => {
    const h = setup()
    await h.service.submit(h.request)
    const first = await h.store.claim(h.request.id, 'first')
    await h.store.beginExecution(h.request.id, first!.epoch)
    await h.store.finish(h.request.id, first!.epoch, { status: 'rejected', code: 'INVALID_SOURCE' })
    await h.store.retry(h.request.id, identity.userKey, { code: 'INVALID_SOURCE', diagnostics: ['fix renderer'] })
    const execute = vi.fn(async () => candidate), recover = vi.fn(async () => undefined)
    const result = await new GenerationService(h.service.options).recover(h.handle, { execute, recover })
    expect(result).toMatchObject({ status: 'ready', modelAttempts: 2 })
    expect(recover).not.toHaveBeenCalled()
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ attempt: 2, operationId: `${h.request.id}:attempt:2`, repair: { code: 'INVALID_SOURCE', diagnostics: ['fix renderer'] } }))
  })

  it('revalidates expired unpublished evidence after the model budget without regenerating its source', async () => {
    const h = setup(), execute = vi.fn(async () => candidate)
    await h.service.submit(h.request)
    h.publish.mockImplementation(async ({ event }) => { if (event.kind === 'validated') throw new Error('publisher unavailable') })
    await expect(h.service.execute(h.handle, { execute })).rejects.toThrow('publisher unavailable')
    const accepted = h.service.get(h.handle), original = accepted.attempts.at(-1)!.validation!
    const originalEvent = accepted.pendingEvents!.find(event => event.kind === 'validated')!.id
    h.advance(601_000)
    h.publish.mockImplementation(async ({ event }) => { h.events.push(event) })
    const result = await new GenerationService(h.service.options).recover(h.handle)
    expect(result).toMatchObject({ status: 'ready', modelAttempts: 1, validationOnly: true })
    expect(result.attempts[0]?.validation).toEqual(original)
    expect(result.attempts.at(-1)?.validation?.binding.leaseEpoch).toBeGreaterThan(original.binding.leaseEpoch)
    expect(execute).toHaveBeenCalledTimes(1)
    expect(h.validate).toHaveBeenCalledTimes(2)
    expect(h.events.filter(event => event.kind === 'validated').map(event => event.id)).not.toContain(originalEvent)
    expect(h.service.assertPublished(h.handle, identity, candidate).status).toBe('ready')
  })

  it('durably supersedes accepted outbox work if its scene moved before recovery', async () => {
    const h = setup(), execute = vi.fn(async () => candidate)
    await h.service.submit(h.request)
    h.publish.mockImplementation(async ({ event }) => { if (event.kind === 'validated') throw new Error('publisher unavailable') })
    await expect(h.service.execute(h.handle, { execute })).rejects.toThrow('publisher unavailable')
    h.setCurrent({ ...identity, sceneRevision: identity.sceneRevision + 1 })
    h.publish.mockImplementation(async ({ event }) => { h.events.push(event) })
    expect((await new GenerationService(h.service.options).recover(h.handle)).status).toBe('superseded')
    expect(h.events.some(event => event.kind === 'validated')).toBe(false)
    expect(execute).toHaveBeenCalledTimes(1)
    expect(h.service.get(h.handle).pendingEvents).toEqual([])
  })

  it('treats an accepted publication cancelled in flight as a revoked outbox event', async () => {
    const h = setup(), started = deferred<void>(), acknowledgement = deferred<void>()
    await h.service.submit(h.request)
    h.publish.mockImplementation(async ({ event }) => {
      if (event.kind === 'validated') { started.resolve(undefined); await acknowledgement.promise }
      h.events.push(event)
    })
    const work = h.service.execute(h.handle, { execute: async () => candidate })
    await started.promise
    const cancelling = h.service.cancel(h.handle)
    try {
      await vi.waitFor(() => expect(h.store.get(h.handle.taskId, identity.userKey).status).toBe('cancelled'))
    } finally {
      acknowledgement.resolve(undefined)
      await cancelling
    }
    expect((await work).status).toBe('cancelled')
    expect(h.store.get(h.handle.taskId, identity.userKey).publishedAt).toBeUndefined()
    expect(h.store.get(h.handle.taskId, identity.userKey).pendingEvents?.some(event => event.kind === 'validated')).toBe(false)
    expect(h.events.filter(event => event.kind === 'validated')).toHaveLength(1)
    expect(() => h.service.assertPublished(h.handle, identity, candidate)).toThrow()
  })

  it('retains an accepted result after publication failure and recovers the same pending event', async () => {
    const h = setup(), executor = { execute: vi.fn(async () => candidate) }
    await h.service.submit(h.request)
    let rejectOnce = true
    h.publish.mockImplementation(async ({ event }) => {
      if (event.kind === 'validated' && rejectOnce) { rejectOnce = false; throw new Error('store append failed') }
      h.events.push(event)
    })
    await expect(h.service.execute(h.handle, executor)).rejects.toThrow('store append failed')
    const waiting = h.store.get(h.handle.taskId, identity.userKey)
    expect(waiting.status).toBe('validating')
    expect(waiting.publishedAt).toBeUndefined()
    expect(() => h.service.assertPublished(h.handle, identity, candidate)).toThrow()
    expect((await h.service.recover(h.handle)).status).toBe('ready')
    expect(executor.execute).toHaveBeenCalledTimes(1)
    expect(h.validate).toHaveBeenCalledTimes(1)
  })

  it('retries terminal publication events when recovery reads an already-cancelled task', async () => {
    const h = setup()
    await h.service.submit(h.request)
    let unavailable = true
    h.publish.mockImplementation(async ({ event }) => {
      if (event.kind === 'cancelled' && unavailable) throw new Error('publisher unavailable')
      h.events.push(event)
    })
    await expect(h.service.cancel(h.handle)).rejects.toThrow('publisher unavailable')
    expect(h.store.get(h.handle.taskId, identity.userKey).status).toBe('cancelled')
    expect(h.store.get(h.handle.taskId, identity.userKey).pendingEvents?.some(event => event.kind === 'cancelled')).toBe(true)
    unavailable = false
    expect((await h.service.recover(h.handle)).status).toBe('cancelled')
    expect(h.events.filter(event => event.kind === 'cancelled')).toHaveLength(1)
    expect(h.store.get(h.handle.taskId, identity.userKey).pendingEvents?.some(event => event.kind === 'cancelled')).toBe(false)
  })

  it('limits a source or acceptance rejection to one model repair', async () => {
    const h = setup(), execute = vi.fn(async () => candidate)
    await h.service.submit(h.request)
    h.validate.mockImplementation(async ({ task }) => h.report(task, false))
    const result = await h.service.execute(h.handle, { execute })
    expect(result.status).toBe('failed')
    expect(result.modelAttempts).toBe(2)
    expect(execute).toHaveBeenCalledTimes(2)
    expect(result.attempts.map(attempt => attempt.validation?.passed)).toEqual([false, false])
    expect(h.events.some(event => event.kind === 'validated')).toBe(false)
  })

  it('does not let a late old-lease result fail a newer live execution', async () => {
    const h = setup(), oldCandidate = deferred<typeof candidate>(), newCandidate = deferred<typeof candidate>()
    const report = deferred<ValidationReport>()
    await h.service.submit(h.request)
    h.validate.mockImplementation(() => report.promise)
    const oldExecutor = { execute: vi.fn(() => oldCandidate.promise) }
    const oldWork = h.service.execute(h.handle, oldExecutor)
    await vi.waitFor(() => expect(oldExecutor.execute).toHaveBeenCalledTimes(1))
    const oldEpoch = h.store.get(h.handle.taskId, identity.userKey).leaseEpoch
    h.advance(61_000)
    const newer = new GenerationService(h.service.options)
    const newExecutor = { execute: vi.fn(() => newCandidate.promise), recover: vi.fn(async () => candidate) }
    const newWork = newer.execute(h.handle, newExecutor)
    await vi.waitFor(() => expect(h.store.get(h.handle.taskId, identity.userKey).leaseEpoch).toBeGreaterThan(oldEpoch))
    const newEpoch = h.store.get(h.handle.taskId, identity.userKey).leaseEpoch
    oldCandidate.resolve(candidate)
    expect(await oldWork).toMatchObject({ status: 'validating', leaseEpoch: newEpoch })
    expect(h.store.get(h.handle.taskId, identity.userKey)).toMatchObject({ status: 'validating', leaseEpoch: newEpoch })
    expect(newExecutor.recover).toHaveBeenCalledTimes(1)
    expect(newExecutor.execute).not.toHaveBeenCalled()
    newCandidate.resolve(candidate)
    await vi.waitFor(() => expect(h.validate).toHaveBeenCalledTimes(1))
    report.resolve(h.report(h.store.get(h.handle.taskId, identity.userKey)))
    expect((await newWork).status).toBe('ready')
    expect(newExecutor.execute).not.toHaveBeenCalled()
  })

  it('refuses to blindly repeat an interrupted model side effect without a known artifact', async () => {
    const h = setup()
    await h.service.submit(h.request)
    const lease = await h.store.claim(h.handle.taskId, 'old-process')
    await h.store.beginExecution(h.handle.taskId, lease!.epoch)
    h.advance(601_000)
    const execute = vi.fn(async () => candidate)
    const result = await h.service.recover(h.handle, { execute })
    expect(['failed', 'cancelled']).toContain(result.status)
    expect(execute).not.toHaveBeenCalled()
  })

  it('persists an already-aborted request as cancelled before it can be recovered into model work', async () => {
    const h = setup(), controller = new AbortController(), execute = vi.fn(async () => candidate)
    await h.service.submit(h.request)
    controller.abort()
    expect(await h.service.execute(h.handle, { execute }, controller.signal)).toMatchObject({ status: 'cancelled', modelAttempts: 0 })
    expect((await new GenerationService(h.service.options).recover(h.handle, { execute })).status).toBe('cancelled')
    expect(execute).not.toHaveBeenCalled()
    expect(h.validate).not.toHaveBeenCalled()
    expect(h.events.some(event => event.kind === 'cancelled')).toBe(true)
  })

  it('does not dispatch model work when aborted during the durable claim notification', async () => {
    const h = setup(), started = deferred<void>(), acknowledgement = deferred<void>(), controller = new AbortController()
    await h.service.submit(h.request)
    h.publish.mockImplementation(async ({ event }) => {
      if (event.kind === 'attempt') { started.resolve(undefined); await acknowledgement.promise }
      h.events.push(event)
    })
    const execute = vi.fn(async () => candidate)
    const work = h.service.execute(h.handle, { execute }, controller.signal)
    await started.promise
    controller.abort()
    acknowledgement.resolve(undefined)
    expect(await work).toMatchObject({ status: 'cancelled', modelAttempts: 0 })
    expect(execute).not.toHaveBeenCalled()
    expect(h.validate).not.toHaveBeenCalled()
  })

  it('records budget expiry before lease acquisition as a durable failure without model execution', async () => {
    const h = setup(), execute = vi.fn(async () => candidate)
    await h.service.submit({ ...h.request, budgetMs: 10 })
    h.advance(11)
    expect(await h.service.execute(h.handle, { execute })).toMatchObject({ status: 'failed', code: 'BUDGET_EXPIRED', modelAttempts: 0 })
    expect((await h.service.recover(h.handle, { execute })).code).toBe('BUDGET_EXPIRED')
    expect(execute).not.toHaveBeenCalled()
  })

  it('does not let an obsolete infrastructure failure settle a newer validator lease', async () => {
    const h = setup(), model = deferred<typeof candidate>(), validation = deferred<ValidationReport>()
    await h.service.submit(h.request)
    const oldExecute = vi.fn(() => model.promise)
    h.validate.mockImplementation(() => validation.promise)
    const oldWork = h.service.execute(h.handle, { execute: oldExecute })
    await vi.waitFor(() => expect(oldExecute).toHaveBeenCalledTimes(1))
    const originalEpoch = h.service.get(h.handle).leaseEpoch
    h.advance(61_000)
    const newer = new GenerationService(h.service.options)
    const newWork = newer.recover(h.handle, { execute: async () => { throw new Error('must recover') }, recover: async () => candidate })
    await vi.waitFor(() => expect(h.validate).toHaveBeenCalledTimes(1))
    const task = h.service.get(h.handle)
    expect(task.leaseEpoch).toBeGreaterThan(originalEpoch)
    model.reject(new GenerationInfrastructureError('MODEL_TRANSPORT', 'old transport failed'))
    expect(await oldWork).toMatchObject({ status: 'validating', leaseEpoch: task.leaseEpoch })
    validation.resolve(h.report(task))
    expect((await newWork).status).toBe('ready')
  })

  it('does not mark ready after cancellation while the validator ignores the signal', async () => {
    const h = setup(), pending = deferred<ValidationReport>()
    await h.service.submit(h.request)
    h.validate.mockImplementation(() => pending.promise)
    const work = h.service.execute(h.handle, { execute: async () => candidate })
    await vi.waitFor(() => expect(h.validate).toHaveBeenCalledTimes(1))
    const captured = h.store.get(h.handle.taskId, identity.userKey)
    await h.service.cancel(h.handle)
    pending.resolve(h.report(captured))
    expect((await work).status).toBe('cancelled')
    expect(h.events.some(event => event.kind === 'validated')).toBe(false)
  })

  it('does not let cross-account, duplicate or changed callbacks overwrite accepted evidence', async () => {
    const h = setup()
    await h.service.submit(h.request)
    const result = await h.service.execute(h.handle, { execute: async () => candidate })
    const evidence = result.attempts.at(-1)!.validation!
    expect((await h.service.accept(h.handle, result.leaseEpoch, candidate, evidence)).status).toBe('ready')
    await expect(h.service.accept({ ...h.handle, userKey: 'other' }, result.leaseEpoch, candidate, evidence)).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(h.service.accept(h.handle, result.leaseEpoch - 1, candidate, evidence)).rejects.toMatchObject({ code: 'CANDIDATE_MISMATCH' })
    await expect(h.service.accept(h.handle, result.leaseEpoch, candidate, { ...evidence, checks: [] })).rejects.toMatchObject({ code: 'CANDIDATE_MISMATCH' })
    expect(h.events.filter(event => event.kind === 'validated')).toHaveLength(1)
  })

  it('preserves a terminal executor refusal without claiming acceptance', async () => {
    const h = setup()
    await h.service.submit(h.request)
    const result = await h.service.execute(h.handle, { execute: async () => { throw new GenerationExecutionError('INVALID_SOURCE', 'source refused') } })
    expect(result.status).toBe('failed')
    expect(h.validate).not.toHaveBeenCalled()
  })
})
