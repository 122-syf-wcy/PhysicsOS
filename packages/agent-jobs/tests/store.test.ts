import { describe, expect, it, vi } from 'vitest'
import { EXPERIMENT_VALIDATION_CHECKS, JobError, MemoryEventTable, MemoryJobTable, TaskStore } from '../src/index.ts'
import type { TaskRecord, ValidationReport } from '../src/index.ts'

const owner = { userKey: 'user-a', ownerSessionId: 'session-1' }
const input = { sceneId: 'scene-1', sceneRevision: 3, inputSha256: 'a'.repeat(64) }
const candidate = { ref: 'artifact-1', sha256: 'b'.repeat(64) }
function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(settle => { resolve = settle })
  return { promise, resolve }
}
const setup = () => {
  let clock = new Date('2026-11-20T00:00:00Z'), ids = 0, eventIds = 0
  const tasks = new MemoryJobTable(), events = new MemoryEventTable()
  const options = { tasks, events, now: () => clock, id: () => `task-${++ids}`, eventId: () => `event-${++eventIds}`, leaseMs: 60_000 }
  const store = new TaskStore(options)
  const report = (task: TaskRecord, passed = true): ValidationReport => ({
    version: 1, passed, candidateSha256: candidate.sha256,
    binding: { taskId: task.id, leaseEpoch: task.leaseEpoch, ...task.owner, sceneId: input.sceneId, sceneRevision: input.sceneRevision, inputSha256: input.inputSha256 },
    checks: EXPERIMENT_VALIDATION_CHECKS.map(name => ({ name, passed })),
    finishedAt: clock.toISOString(), expiresAt: new Date(clock.getTime() + 30_000).toISOString(),
  })
  const freeze = async () => {
    const task = await store.submit({ kind: 'experiment-code', owner, input })
    const lease = await store.claim(task.id, 'worker')
    await store.beginExecution(task.id, lease!.epoch)
    await store.recordCandidate(task.id, lease!.epoch, candidate)
    return { task: store.get(task.id, owner.userKey), epoch: lease!.epoch }
  }
  return { store, tasks, events, options, report, freeze, advance: (ms: number) => { clock = new Date(clock.getTime() + ms) } }
}

describe('durable task acceptance and publication', () => {
  it('keeps state and its outbox in the same durable record', async () => {
    const h = setup()
    const originalInsert = h.tasks.insert.bind(h.tasks)
    h.tasks.insert = async () => { throw new Error('disk refused') }
    await expect(h.store.submit({ kind: 'experiment-code', owner, input })).rejects.toThrow('disk refused')
    expect(h.store.list()).toHaveLength(0)
    expect([...h.events.entries()]).toHaveLength(0)
    h.tasks.insert = originalInsert
    const task = await h.store.submit({ kind: 'experiment-code', owner, input })
    expect(h.tasks.get(task.id)?.pendingEvents?.map(event => event.kind)).toEqual(['task'])
    expect(() => h.store.get(task.id, 'user-b')).toThrow(JobError)
  })

  it('deduplicates only identical live work in the same account and session', async () => {
    const h = setup()
    const first = await h.store.submit({ kind: 'experiment-code', owner, input, dedupeKey: 'request' })
    expect((await h.store.submit({ kind: 'experiment-code', owner, input, dedupeKey: 'request' })).id).toBe(first.id)
    const second = await h.store.submit({ kind: 'experiment-code', owner: { ...owner, ownerSessionId: 'session-2' }, input, dedupeKey: 'request' })
    expect(second.id).not.toBe(first.id)
    await expect(h.store.submit({ id: first.id, kind: 'experiment-code', owner: { ...owner, userKey: 'other' }, input })).rejects.toMatchObject({ code: 'TASK_CONFLICT' })
  })

  it('does not make an accepted result ready or readable before durable publication acknowledgement', async () => {
    const h = setup(), { task, epoch } = await h.freeze()
    await h.store.recordValidation(task.id, epoch, h.report(task))
    const accepted = await h.store.finish(task.id, epoch, { status: 'passed', result: candidate })
    expect(accepted.status).toBe('validating')
    expect(accepted.publishedAt).toBeUndefined()
    expect(() => h.store.assertPublished(task.id, { ...owner, ...input }, candidate)).toThrow(JobError)
    await h.store.drain(async () => {}, 100, task.id)
    const published = h.store.assertPublished(task.id, { ...owner, ...input }, candidate)
    expect(published.status).toBe('ready')
    expect(published.publishedAt).toBeDefined()
  })

  it('exposes only a bound, unexpired accepted candidate while its validated event awaits acknowledgement', async () => {
    const h = setup(), { task, epoch } = await h.freeze()
    expect(() => h.store.assertAccepted(task.id, { ...owner, ...input }, candidate)).toThrow(JobError)
    await h.store.recordValidation(task.id, epoch, h.report(task))
    const accepted = await h.store.finish(task.id, epoch, { status: 'passed', result: candidate })
    expect(h.store.assertAccepted(task.id, { ...owner, ...input }, candidate)).toEqual(accepted)
    expect(() => h.store.assertAccepted(task.id, { ...owner, ...input }, { ...candidate, ref: 'other' })).toThrow(JobError)
    expect(() => h.store.assertAccepted(task.id, { ...owner, ...input, sceneRevision: 4 }, candidate)).toThrow(JobError)
    await h.tasks.update(task.id, row => ({ ...row, pendingEvents: [] }))
    expect(() => h.store.assertAccepted(task.id, { ...owner, ...input }, candidate)).toThrow(JobError)
  })

  it('rejects accepted evidence that expires before publication acknowledgement', async () => {
    const h = setup(), { task, epoch } = await h.freeze()
    await h.store.recordValidation(task.id, epoch, h.report(task))
    await h.store.finish(task.id, epoch, { status: 'passed', result: candidate })
    h.advance(31_000)
    expect(() => h.store.assertAccepted(task.id, { ...owner, ...input }, candidate)).toThrow('验收报告时间无效或已过期')
  })

  it('rejects a claim of success with no acceptance report or an incomplete check inventory', async () => {
    const h = setup(), { task, epoch } = await h.freeze()
    await expect(h.store.finish(task.id, epoch, { status: 'passed', result: candidate })).rejects.toMatchObject({ code: 'VALIDATION_REQUIRED' })
    await expect(h.store.recordValidation(task.id, epoch, { ...h.report(task), checks: [{ name: 'first-frame', passed: true }] })).rejects.toMatchObject({ code: 'INVALID_VALIDATION' })
    expect(h.store.get(task.id, owner.userKey).status).toBe('candidate')
  })

  it.each(['userKey', 'ownerSessionId', 'sceneId', 'sceneRevision', 'inputSha256', 'leaseEpoch', 'taskId'] as const)('rejects acceptance bound to another %s', async field => {
    const h = setup(), { task, epoch } = await h.freeze(), report = h.report(task)
    const binding = { ...report.binding, [field]: typeof report.binding[field] === 'number' ? 99 : 'other' }
    await expect(h.store.recordValidation(task.id, epoch, { ...report, binding })).rejects.toMatchObject({ code: 'CANDIDATE_MISMATCH' })
  })

  it('rejects a mismatched candidate, an old epoch, and cancelled late work', async () => {
    const h = setup(), { task, epoch } = await h.freeze()
    await expect(h.store.recordValidation(task.id, epoch, { ...h.report(task), candidateSha256: 'c'.repeat(64) })).rejects.toMatchObject({ code: 'CANDIDATE_MISMATCH' })
    h.advance(61_000)
    const reclaimed = await h.store.claim(task.id, 'second-worker')
    expect(reclaimed?.epoch).toBeGreaterThan(epoch)
    await expect(h.store.recordCandidate(task.id, epoch, candidate)).rejects.toMatchObject({ code: 'STALE_LEASE' })
    await expect(h.store.fail(task.id, 'LATE_FAILURE', '旧执行者失败', epoch)).resolves.toMatchObject({ leaseEpoch: reclaimed!.epoch, status: 'candidate' })
    await expect(h.store.cancel(task.id, owner.userKey, '旧执行者取消', epoch)).resolves.toMatchObject({ leaseEpoch: reclaimed!.epoch, status: 'candidate' })
    await expect(h.store.supersede(task.id, '旧执行者替换', epoch)).resolves.toMatchObject({ leaseEpoch: reclaimed!.epoch, status: 'candidate' })
    await h.store.cancel(task.id, owner.userKey)
    await expect(h.store.recordCandidate(task.id, reclaimed!.epoch, candidate)).rejects.toMatchObject({ code: 'NOT_LIVE' })
  })

  it('never publishes expired evidence and does not extend it on duplicate completion', async () => {
    const h = setup(), { task, epoch } = await h.freeze()
    const report = h.report(task)
    await h.store.recordValidation(task.id, epoch, report)
    await h.store.finish(task.id, epoch, { status: 'passed', result: candidate })
    h.advance(31_000)
    await expect(h.store.drain(async () => {}, 100, task.id)).rejects.toMatchObject({ code: 'VALIDATION_EXPIRED' })
    expect(h.store.get(task.id, owner.userKey).publishedAt).toBeUndefined()
  })

  it('retains rejected evidence when the owner revalidates without adding a model call', async () => {
    const h = setup(), { task, epoch } = await h.freeze()
    await h.store.recordValidation(task.id, epoch, h.report(task, false))
    await h.store.finish(task.id, epoch, { status: 'rejected', code: 'ACCEPTANCE_REJECTED' })
    const lease = await h.store.claimValidation(task.id, owner.userKey)
    const next = h.store.get(task.id, owner.userKey)
    expect(next.modelAttempts).toBe(1)
    expect(next.attempts[0]?.validation?.passed).toBe(false)
    expect(next.attempts.at(-1)?.candidateRef).toBe(candidate.ref)
    await expect(h.store.beginExecution(task.id, lease.epoch)).rejects.toMatchObject({ code: 'VALIDATION_ONLY' })
    await expect(h.store.claimValidation(task.id, owner.userKey)).rejects.toMatchObject({ code: 'VALIDATION_BUSY' })
  })

  it('recovers a frozen candidate after restart without rewriting its prior attempt', async () => {
    const h = setup(), { task } = await h.freeze()
    const restarted = new TaskStore({ ...h.options, tasks: { ...h.tasks, get: h.tasks.get.bind(h.tasks), entries: h.tasks.entries.bind(h.tasks), put: h.tasks.put.bind(h.tasks), insert: h.tasks.insert.bind(h.tasks), update: h.tasks.update.bind(h.tasks), delete: h.tasks.delete.bind(h.tasks) } })
    await restarted.initialize()
    const restored = restarted.get(task.id, owner.userKey)
    expect(restored.status).toBe('queued')
    expect(restored.attempts[0]?.candidateSha256).toBe(candidate.sha256)
    const lease = await restarted.claim(task.id, 'restart')
    expect(lease?.epoch).toBeGreaterThan(task.leaseEpoch)
    expect(restarted.get(task.id, owner.userKey).attempts.at(-1)?.candidateRef).toBe(candidate.ref)
  })

  it('never leases accepted unpublished work as a new model execution, even after its lease expires', async () => {
    const h = setup(), { task, epoch } = await h.freeze()
    await h.store.recordValidation(task.id, epoch, h.report(task))
    const accepted = await h.store.finish(task.id, epoch, { status: 'passed', result: candidate })
    h.advance(61_000)
    expect(await h.store.claim(task.id, 'late-model-worker')).toBeUndefined()
    expect(h.store.get(task.id, owner.userKey)).toEqual(accepted)
  })

  it('archives expired accepted evidence and revalidates only the same frozen candidate', async () => {
    const h = setup(), { task, epoch } = await h.freeze()
    const original = h.report(task)
    await h.store.recordValidation(task.id, epoch, original)
    const accepted = await h.store.finish(task.id, epoch, { status: 'passed', result: candidate })
    const previousEvent = accepted.pendingEvents!.find(event => event.kind === 'validated')!
    await expect(h.store.claimValidation(task.id, owner.userKey)).rejects.toMatchObject({ code: 'VALIDATION_BUSY' })
    h.advance(601_000)
    const renewed = await h.store.claimValidation(task.id, owner.userKey)
    const pending = h.store.get(task.id, owner.userKey)
    expect(renewed.epoch).toBeGreaterThan(epoch)
    expect(pending).toMatchObject({ status: 'candidate', validationOnly: true, modelAttempts: 1 })
    expect(pending.attempts[0]?.validation).toEqual(original)
    expect(pending.attempts.at(-1)).toMatchObject({ candidateRef: candidate.ref, candidateSha256: candidate.sha256, modelAttempt: 1 })
    expect(pending.pendingEvents?.some(event => event.id === previousEvent.id)).toBe(false)
    await expect(h.store.beginExecution(task.id, renewed.epoch)).rejects.toMatchObject({ code: 'VALIDATION_ONLY' })
    await h.store.recordValidation(task.id, renewed.epoch, h.report(pending))
    await h.store.finish(task.id, renewed.epoch, { status: 'passed', result: candidate })
    await h.store.drain(async () => {}, 100, task.id)
    h.advance(61_000)
    expect(h.store.assertPublished(task.id, { ...owner, ...input }, candidate).status).toBe('ready')
  })

  it('retains an unknown operation identity through repeated lease reclamation before artifact recovery', async () => {
    const h = setup()
    const task = await h.store.submit({ kind: 'experiment-code', owner, input })
    const original = await h.store.claim(task.id, 'old-process')
    await h.store.beginExecution(task.id, original!.epoch)
    for (const token of ['restart-one', 'restart-two']) {
      h.advance(61_000)
      const lease = await h.store.claim(task.id, token)
      expect(lease?.epoch).toBeGreaterThan(original!.epoch)
      expect(h.store.get(task.id, owner.userKey).attempts.at(-1)?.modelAttempt).toBe(1)
      expect(h.store.get(task.id, owner.userKey).modelAttempts).toBe(1)
    }
  })

  it('lets cancellation invalidate an accepted event while its publisher is awaiting acknowledgement', async () => {
    const h = setup(), { task, epoch } = await h.freeze(), started = deferred(), acknowledgement = deferred()
    await h.store.recordValidation(task.id, epoch, h.report(task))
    await h.store.finish(task.id, epoch, { status: 'passed', result: candidate })
    const draining = h.store.drain(async event => {
      if (event.kind === 'validated') { started.resolve(); await acknowledgement.promise }
    }, 100, task.id)
    await started.promise
    const cancelling = h.store.cancel(task.id, owner.userKey)
    try {
      await vi.waitFor(() => expect(h.store.get(task.id, owner.userKey).status).toBe('cancelled'))
      // Other tasks also retain a writer while this external publication is pending.
      await h.store.submit({ id: 'unrelated', kind: 'experiment-code', owner, input })
    } finally {
      acknowledgement.resolve()
      await draining
      await cancelling
    }
    const cancelled = h.store.get(task.id, owner.userKey)
    expect(cancelled.status).toBe('cancelled')
    expect(cancelled.publishedAt).toBeUndefined()
    expect(cancelled.pendingEvents?.some(event => event.kind === 'validated')).toBe(false)
    expect(() => h.store.assertPublished(task.id, { ...owner, ...input }, candidate)).toThrow(JobError)
  })

  it('keeps per-task outbox sequence when the system clock moves backwards', async () => {
    const h = setup(), task = await h.store.submit({ kind: 'web-research', owner, input })
    h.advance(-1_000)
    await h.store.claim(task.id, 'worker')
    const seen: number[] = []
    await h.store.drain(async event => { seen.push(event.seq) }, 100, task.id)
    expect(seen).toEqual([0, 1])
  })

  it('serializes duplicate drainers per task while allowing unrelated writes', async () => {
    const h = setup(), { task, epoch } = await h.freeze(), started = deferred(), acknowledgement = deferred()
    await h.store.recordValidation(task.id, epoch, h.report(task))
    await h.store.finish(task.id, epoch, { status: 'passed', result: candidate })
    let published = 0
    const deliver = async (event: { kind: string }) => {
      if (event.kind === 'validated') { published++; started.resolve(); await acknowledgement.promise }
    }
    const first = h.store.drain(deliver, 100, task.id)
    await started.promise
    const second = h.store.drain(deliver, 100, task.id)
    try {
      await h.store.submit({ id: 'unrelated-task', kind: 'experiment-code', owner, input })
      expect(published).toBe(1)
    } finally {
      acknowledgement.resolve()
      await Promise.all([first, second])
    }
    expect(published).toBe(1)
    expect(h.store.get(task.id, owner.userKey).status).toBe('ready')
  })

  it('does not let an old publication acknowledgement complete a newer validation lease', async () => {
    const h = setup(), { task, epoch } = await h.freeze(), started = deferred(), acknowledgement = deferred()
    await h.store.recordValidation(task.id, epoch, h.report(task))
    await h.store.finish(task.id, epoch, { status: 'passed', result: candidate })
    const draining = h.store.drain(async event => {
      if (event.kind === 'validated') { started.resolve(); await acknowledgement.promise }
    }, 100, task.id)
    await started.promise
    h.advance(31_000)
    const renewing = h.store.claimValidation(task.id, owner.userKey)
    try {
      await vi.waitFor(() => expect(h.store.get(task.id, owner.userKey).leaseEpoch).toBeGreaterThan(epoch))
    } finally {
      acknowledgement.resolve()
      await draining
    }
    const lease = await renewing
    expect(h.store.get(task.id, owner.userKey)).toMatchObject({ status: 'candidate', leaseEpoch: lease.epoch, modelAttempts: 1 })
    expect(h.store.get(task.id, owner.userKey).publishedAt).toBeUndefined()
  })

  it('retries a failed publication with the same event id instead of claiming readiness', async () => {
    const h = setup(), { task, epoch } = await h.freeze()
    await h.store.recordValidation(task.id, epoch, h.report(task))
    await h.store.finish(task.id, epoch, { status: 'passed', result: candidate })
    let firstId = ''
    await expect(h.store.drain(async event => { if (event.kind === 'validated') { firstId = event.id; throw new Error('append refused') } }, 100, task.id)).rejects.toThrow('append refused')
    expect(h.store.get(task.id, owner.userKey).status).toBe('validating')
    const delivered: string[] = []
    await h.store.drain(async event => { if (event.kind === 'validated') delivered.push(event.id) }, 100, task.id)
    expect(delivered).toEqual([firstId])
    expect(h.store.get(task.id, owner.userKey).status).toBe('ready')
  })
})
