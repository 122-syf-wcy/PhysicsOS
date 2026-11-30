import { randomUUID } from 'node:crypto'
import { isQuestionCodeValidationProfile, requiredValidationChecks, validationProfileKey } from '@physicsos/shared'
import type {
  AttemptRecord, EventTable, FinishAttemptInput, JobEvent, JobTable, Lease,
  SubmitTaskInput, TaskRecord, TaskStatus, ValidationBinding, ValidationReport,
} from './types.ts'

const isLive = (status: TaskStatus): boolean => ['queued', 'running', 'candidate', 'validating'].includes(status)
const awaitingPublication = (task: TaskRecord): boolean => task.status === 'validating' && task.attempts.at(-1)?.status === 'passed'
const sha256 = (value: string | undefined): boolean => value !== undefined && /^[a-f0-9]{64}$/.test(value)
export const EXPERIMENT_VALIDATION_CHECKS = [
  'first-frame', 'runtime-error', 'subject-drawn', 'geometry-follows-engine',
  'motion-sampled', 'parameter-change', 'mobile-layout', 'scene-binding',
] as const
const chains = new WeakMap<JobTable, Promise<void>>()
const deliveries = new WeakMap<JobTable, Map<string, Promise<void>>>()
const startups = new WeakMap<JobTable, Promise<void>>()

export class JobError extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = 'JobError' }
}

export interface TaskStoreOptions {
  readonly tasks: JobTable
  readonly events?: EventTable
  readonly now?: () => Date
  readonly id?: () => string
  readonly eventId?: () => string
  readonly leaseMs?: number
}

/**
 * One task row owns its attempts, acceptance evidence and pending notifications.
 * Adapters provide durable insert/update; a failed write never becomes a success
 * response. Separate event tables are delivery indexes, not transaction claims.
 */
export class TaskStore {
  private readonly now: () => Date
  private readonly taskId: () => string
  private readonly eventId: () => string
  private readonly leaseMs: number
  constructor(private readonly options: TaskStoreOptions) {
    this.now = options.now ?? (() => new Date())
    this.taskId = options.id ?? (() => `task_${randomUUID().replaceAll('-', '')}`)
    this.eventId = options.eventId ?? (() => `evt_${randomUUID().replaceAll('-', '')}`)
    this.leaseMs = options.leaseMs ?? 10 * 60 * 1000
  }

  /** Called once by an acquired writer before exposing producers or routes. */
  initialize(): Promise<void> {
    let startup = startups.get(this.options.tasks)
    if (startup === undefined) {
      startup = this.reconcileInterrupted()
      startups.set(this.options.tasks, startup)
    }
    return startup
  }

  private async reconcileInterrupted(): Promise<void> {
    for (const snapshot of this.list()) {
      const last = snapshot.attempts.at(-1)
      if (!['running', 'candidate', 'validating'].includes(snapshot.status) || last?.status !== 'running') continue
      await this.mutate(snapshot.id, task => {
        if (task.leaseEpoch !== snapshot.leaseEpoch || task.updatedAt !== snapshot.updatedAt) return task
        const at = this.now().toISOString()
        const candidate = task.attempts.at(-1)?.candidateRef !== undefined
        const code = candidate ? 'VALIDATION_INTERRUPTED' : 'GENERATION_INTERRUPTED'
        return this.withEvent({ ...task, status: 'queued', code, leaseEpoch: task.leaseEpoch + 1,
          leaseExpiresAt: at, updatedAt: at,
          attempts: task.attempts.map(attempt => attempt.status === 'running'
            ? { ...attempt, status: 'infrastructure-failed' as const, code, finishedAt: at } : attempt),
        }, 'attempt', { status: 'queued', code })
      })
    }
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const previous = chains.get(this.options.tasks) ?? Promise.resolve()
    const operation = previous.then(work)
    chains.set(this.options.tasks, operation.then(() => undefined, () => undefined))
    return operation
  }

  private withEvent(task: TaskRecord, kind: JobEvent['kind'], payload: Record<string, unknown>): TaskRecord {
    const seq = task.eventSeq ?? 0
    const event: JobEvent = { id: this.eventId(), taskId: task.id, seq, kind, at: this.now().toISOString(), payload }
    return { ...task, eventSeq: seq + 1, pendingEvents: [...(task.pendingEvents ?? []), event] }
  }

  private async index(task: TaskRecord): Promise<void> {
    if (this.options.events === undefined) return
    for (const event of task.pendingEvents ?? []) await this.options.events.put(event.id, event)
  }

  async submit(input: SubmitTaskInput): Promise<TaskRecord> {
    if (!sha256(input.input.inputSha256) || !input.owner.userKey || !input.owner.ownerSessionId) {
      throw new JobError('INVALID_INPUT', '任务必须绑定账号、会话和输入摘要。')
    }
    return await this.serial(async () => {
      const existingById = input.id === undefined ? undefined : this.options.tasks.get(input.id)
      if (existingById !== undefined) {
        if (!this.sameSubmission(existingById, input)) throw new JobError('TASK_CONFLICT', '该任务标识已绑定其它请求。')
        await this.index(existingById)
        return existingById
      }
      if (input.dedupeKey !== undefined) {
        const existing = this.list().find(task => isLive(task.status) && task.kind === input.kind
          && task.owner.userKey === input.owner.userKey && task.owner.ownerSessionId === input.owner.ownerSessionId
          && task.dedupeKey === input.dedupeKey)
        if (existing !== undefined) {
          if (!this.sameSubmission(existing, input)) throw new JobError('TASK_CONFLICT', '去重标识与任务输入不一致。')
          await this.index(existing)
          return existing
        }
      }
      const budgetMs = input.budgetMs ?? 600_000
      const maxAttempts = input.maxAttempts ?? 2
      if (!Number.isSafeInteger(budgetMs) || budgetMs < 1 || !Number.isSafeInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 8) {
        throw new JobError('INVALID_INPUT', '任务预算或尝试上限无效。')
      }
      const at = this.now().toISOString()
      const record: TaskRecord = this.withEvent({
        id: input.id ?? this.taskId(), kind: input.kind, owner: structuredClone(input.owner), input: structuredClone(input.input),
        status: 'queued', leaseEpoch: 0, attempts: [], modelAttempts: 0, maxAttempts,
        budgetMs, createdAt: at, updatedAt: at,
        ...(input.dedupeKey === undefined ? {} : { dedupeKey: input.dedupeKey }),
      }, 'task', { status: 'queued' })
      const stored = await this.options.tasks.insert(record.id, record)
      if (!this.sameSubmission(stored, input)) throw new JobError('TASK_CONFLICT', '该任务标识已绑定其它请求。')
      await this.index(stored)
      return stored
    })
  }

  get(taskId: string, ownerKey: string, ownerSessionId?: string): TaskRecord {
    const task = this.options.tasks.get(taskId)
    if (task === undefined || task.owner.userKey !== ownerKey || ownerSessionId !== undefined && task.owner.ownerSessionId !== ownerSessionId) {
      throw new JobError('NOT_FOUND', '未找到该任务。')
    }
    return task
  }
  find(taskId: string): TaskRecord | undefined { return this.options.tasks.get(taskId) }
  list(): TaskRecord[] { return [...this.options.tasks.entries()].map(([, task]) => task) }

  async claim(taskId: string, ownerToken: string): Promise<Lease | undefined> {
    return await this.serial(async () => {
      const current = this.options.tasks.get(taskId)
      if (current === undefined || !isLive(current.status) || awaitingPublication(current)) return undefined
      if (current.status !== 'queued' && !this.leaseExpired(current)) return undefined
      let lease: Lease | undefined
      const task = await this.options.tasks.update(taskId, old => {
        if (!isLive(old.status) || awaitingPublication(old) || old.status !== 'queued' && !this.leaseExpired(old)) return old
        if (!old.validationOnly) this.requireBudget(old)
        const at = this.now()
        const expiresAt = new Date(old.validationOnly ? at.getTime() + Math.min(this.leaseMs, 5 * 60_000)
          : Math.min(at.getTime() + this.leaseMs, Date.parse(old.createdAt) + old.budgetMs)).toISOString()
        const previous = old.attempts.at(-1)
        const interrupted = previous !== undefined && (previous.status === 'infrastructure-failed' || previous.status === 'running') ? previous : undefined
        const resumeCandidate = interrupted?.candidateRef !== undefined && interrupted.candidateSha256 !== undefined
          ? { candidateRef: interrupted.candidateRef, candidateSha256: interrupted.candidateSha256 } : undefined
        const attempt: AttemptRecord = {
          taskId, index: old.attempts.length, status: 'running', startedAt: at.toISOString(),
          ...resumeCandidate,
          // Carry the operation identity even if a crash occurs again before its artifact is found.
          ...(interrupted?.modelAttempt === undefined ? {} : { modelAttempt: interrupted.modelAttempt }),
          ...(previous?.repair === undefined ? {} : { repair: previous.repair }),
        }
        const abandoned = old.attempts.map(item => item.status === 'running'
          ? { ...item, status: 'infrastructure-failed' as const, code: 'LEASE_EXPIRED', finishedAt: at.toISOString() } : item)
        const next = this.withEvent({ ...old, status: resumeCandidate ? 'candidate' : 'running', leaseEpoch: old.leaseEpoch + 1,
          leaseExpiresAt: expiresAt, attempts: [...abandoned, attempt], updatedAt: at.toISOString(),
        }, 'attempt', { index: attempt.index, leaseEpoch: old.leaseEpoch + 1 })
        lease = { taskId, epoch: next.leaseEpoch, ownerToken, expiresAt }
        return next
      })
      await this.index(task)
      return lease
    })
  }

  /** Revalidate the same frozen source while retaining all earlier reports and model usage. */
  async claimValidation(taskId: string, ownerKey: string): Promise<Lease> {
    this.get(taskId, ownerKey)
    let lease: Lease | undefined
    await this.mutate(taskId, task => {
      if (task.owner.userKey !== ownerKey) throw new JobError('NOT_FOUND', '未找到该任务。')
      const previous = task.attempts.at(-1)
      const rejected = task.status === 'failed' && task.code === 'ACCEPTANCE_REJECTED' && previous?.status === 'rejected'
        && previous.validation?.passed === false && previous.validation.binding.leaseEpoch === task.leaseEpoch
      const expiredAcceptance = awaitingPublication(task) && task.publishedAt === undefined
        && previous?.validation?.passed === true && Date.parse(previous.validation.expiresAt) <= this.now().getTime()
      const reclaimable = task.status === 'queued' && previous?.status === 'infrastructure-failed'
        || !awaitingPublication(task) && ['candidate', 'validating'].includes(task.status) && this.leaseExpired(task)
      if ((!rejected && !reclaimable && !expiredAcceptance) || previous?.candidateRef === undefined || previous.candidateSha256 === undefined) {
        throw new JobError('VALIDATION_BUSY', '候选正在验收或不可重验。')
      }
      if (task.attempts.filter(attempt => attempt.validation !== undefined).length >= 16) throw new JobError('VALIDATION_HISTORY_FULL', '验收历史已达上限。')
      const at = this.now().toISOString(), expiresAt = new Date(this.now().getTime() + 5 * 60_000).toISOString()
      const attempt: AttemptRecord = { taskId, index: task.attempts.length, status: 'running', startedAt: at,
        candidateRef: previous.candidateRef, candidateSha256: previous.candidateSha256,
        ...(previous.modelAttempt === undefined ? {} : { modelAttempt: previous.modelAttempt }) }
      lease = { taskId, epoch: task.leaseEpoch + 1, ownerToken: `validation:${taskId}`, expiresAt }
      const attempts = task.attempts.map(item => item.status === 'running'
        ? { ...item, status: 'infrastructure-failed' as const, code: 'VALIDATION_INTERRUPTED', finishedAt: at } : item)
      return this.withEvent({ ...task, validationOnly: true, status: 'candidate', leaseEpoch: lease.epoch,
        leaseExpiresAt: expiresAt, attempts: [...attempts, attempt], updatedAt: at,
        pendingEvents: (task.pendingEvents ?? []).filter(event => event.kind !== 'validated') }, 'attempt', { leaseEpoch: lease.epoch, validationOnly: true })
    })
    if (lease === undefined) throw new JobError('VALIDATION_BUSY', '候选重验未取得租约。')
    return lease
  }

  /** Count a model call only when execution will actually begin, not on validator retries. */
  async beginExecution(taskId: string, epoch: number): Promise<TaskRecord> {
    return await this.mutate(taskId, task => {
      this.requireLease(task, epoch)
      const current = task.attempts.at(-1)
      if (task.validationOnly || current?.candidateRef !== undefined) throw new JobError('VALIDATION_ONLY', '冻结候选重验不能调用模型。')
      if (current?.modelAttempt !== undefined) return task
      const count = task.modelAttempts ?? 0
      if (count >= (task.maxAttempts ?? 2)) throw new JobError('ATTEMPTS_EXHAUSTED', '生成任务的修复次数已用尽。')
      return { ...task, modelAttempts: count + 1, attempts: task.attempts.map((attempt, index) => index === task.attempts.length - 1
        ? { ...attempt, modelAttempt: count + 1 } : attempt), updatedAt: this.now().toISOString() }
    })
  }

  async recordCandidate(taskId: string, epoch: number, candidate: { readonly ref: string; readonly sha256: string; readonly repair?: AttemptRecord['repair'] }): Promise<TaskRecord> {
    if (!candidate.ref || !sha256(candidate.sha256)) throw new JobError('INVALID_CANDIDATE', '候选标识或摘要无效。')
    return await this.mutate(taskId, task => {
      this.requireLease(task, epoch)
      const current = task.attempts.at(-1)
      if (current === undefined) throw new JobError('NO_ATTEMPT', '任务没有可记录的尝试。')
      if (current.candidateRef !== undefined && (current.candidateRef !== candidate.ref || current.candidateSha256 !== candidate.sha256)) {
        throw new JobError('CANDIDATE_MISMATCH', '已冻结的候选不能被覆盖。')
      }
      return { ...task, status: 'candidate', attempts: task.attempts.map((attempt, index) => index === task.attempts.length - 1
        ? { ...attempt, candidateRef: candidate.ref, candidateSha256: candidate.sha256,
          ...(candidate.repair === undefined ? {} : { repair: structuredClone(candidate.repair) }) } : attempt), updatedAt: this.now().toISOString() }
    })
  }

  async beginValidation(taskId: string, epoch: number): Promise<TaskRecord> {
    return await this.mutate(taskId, task => {
      this.requireLease(task, epoch)
      if (task.attempts.at(-1)?.candidateRef === undefined) throw new JobError('NO_CANDIDATE', '没有可验收的冻结候选。')
      return { ...task, status: 'validating', updatedAt: this.now().toISOString() }
    })
  }

  async recordValidation(taskId: string, epoch: number, report: ValidationReport): Promise<TaskRecord> {
    return await this.mutate(taskId, task => {
      if (task.status === 'ready' && task.leaseEpoch === epoch) {
        if (JSON.stringify(task.attempts.at(-1)?.validation) === JSON.stringify(report)) return task
        throw new JobError('VALIDATION_CONFLICT', '已接收的验收结果不能改写。')
      }
      this.requireLease(task, epoch)
      this.checkReport(task, epoch, report)
      const existing = task.attempts.at(-1)?.validation
      if (existing !== undefined && JSON.stringify(existing) !== JSON.stringify(report)) throw new JobError('VALIDATION_CONFLICT', '同一尝试的验收结果不能改写。')
      return { ...task, status: 'validating', attempts: task.attempts.map((attempt, index) => index === task.attempts.length - 1
        ? { ...attempt, validation: structuredClone(report) } : attempt), updatedAt: this.now().toISOString() }
    })
  }

  async finish(taskId: string, epoch: number, input: FinishAttemptInput): Promise<TaskRecord> {
    return await this.mutate(taskId, task => {
      if ((task.status === 'ready' || task.status === 'validating' && task.attempts.at(-1)?.status === 'passed') && task.leaseEpoch === epoch && input.status === 'passed') {
        if (task.resultRef === input.result?.ref && task.resultSha256 === input.result?.sha256) return task
        throw new JobError('CANDIDATE_MISMATCH', '重复回调的结果与已接收结果不一致。')
      }
      this.requireLease(task, epoch)
      const last = task.attempts.length - 1
      const current = task.attempts[last]
      if (current === undefined) throw new JobError('NO_ATTEMPT', '任务没有可结束的尝试。')
      if (current.status !== 'running') {
        if (current.status === input.status && current.code === input.code && input.status !== 'passed') return task
        throw new JobError('NOT_LIVE', '该尝试已经结束。')
      }
      if (input.status === 'passed') {
        if (input.result === undefined || current.candidateRef !== input.result.ref || current.candidateSha256 !== input.result.sha256) {
          throw new JobError('CANDIDATE_MISMATCH', '发布结果与冻结候选不一致。')
        }
        if (task.kind === 'experiment-code') {
          if (current.validation?.passed !== true) throw new JobError('VALIDATION_REQUIRED', '候选尚未通过验收，不能发布。')
          this.checkReport(task, epoch, current.validation)
        }
      }
      const at = this.now().toISOString()
      const finished: AttemptRecord = { ...current, status: input.status, finishedAt: at,
        ...(input.code === undefined ? {} : { code: input.code }), ...(input.message === undefined ? {} : { message: input.message }) }
      const status: TaskStatus = input.status === 'passed' ? 'validating' : input.status === 'cancelled' ? 'cancelled'
        : input.status === 'infrastructure-failed' ? 'queued' : 'failed'
      const next: TaskRecord = { ...task, status, attempts: [...task.attempts.slice(0, last), finished], updatedAt: at,
        ...(input.code === undefined ? {} : { code: input.code }), ...(input.message === undefined ? {} : { message: input.message }),
        ...(input.status === 'passed' ? { resultRef: input.result!.ref, resultSha256: input.result!.sha256 } : {}) }
      return this.withEvent(next, input.status === 'passed' ? 'validated' : input.status === 'cancelled' ? 'cancelled' : 'failed',
        { status, epoch, ...(input.result === undefined ? {} : { resultRef: input.result.ref, resultSha256: input.result.sha256 }) })
    })
  }

  async retry(taskId: string, ownerKey: string, repair?: AttemptRecord['repair']): Promise<TaskRecord> {
    this.get(taskId, ownerKey)
    return await this.mutate(taskId, task => {
      if (task.status !== 'failed' || (task.modelAttempts ?? 0) >= (task.maxAttempts ?? 2)) throw new JobError('NOT_RETRYABLE', '任务不可继续修复。')
      this.requireBudget(task)
      return { ...task, validationOnly: false, status: 'queued', attempts: task.attempts.map((attempt, index) => index === task.attempts.length - 1
        ? { ...attempt, ...(repair === undefined ? {} : { repair: structuredClone(repair) }) } : attempt), updatedAt: this.now().toISOString() }
    })
  }

  async cancel(taskId: string, ownerKey: string, reason = '用户取消', expectedEpoch?: number): Promise<TaskRecord> {
    this.get(taskId, ownerKey)
    return await this.terminate(taskId, 'cancelled', 'CANCELLED', reason, expectedEpoch)
  }
  async supersede(taskId: string, reason: string, expectedEpoch?: number): Promise<TaskRecord> {
    return await this.terminate(taskId, 'superseded', 'SUPERSEDED', reason, expectedEpoch)
  }
  async fail(taskId: string, code: string, reason: string, expectedEpoch?: number): Promise<TaskRecord> {
    return await this.terminate(taskId, 'failed', code, reason, expectedEpoch)
  }

  /** Fail closed while a passed result is waiting for its publication acknowledgement. */
  assertAccepted(taskId: string, binding: Omit<ValidationBinding, 'taskId' | 'leaseEpoch'>, candidate: { ref: string; sha256: string }): TaskRecord {
    const task = this.get(taskId, binding.userKey, binding.ownerSessionId)
    if (task.kind !== 'experiment-code' || task.status !== 'validating' || task.attempts.at(-1)?.status !== 'passed'
      || task.resultRef !== candidate.ref || task.resultSha256 !== candidate.sha256) {
      throw new JobError('NOT_ACCEPTED', '实验尚未通过验收并等待发布。')
    }
    const report = task.attempts.at(-1)?.validation
    const pending = (task.pendingEvents ?? []).some(event => event.kind === 'validated' && event.taskId === task.id
      && event.payload.status === 'validating' && event.payload.epoch === task.leaseEpoch
      && event.payload.resultRef === candidate.ref && event.payload.resultSha256 === candidate.sha256)
    if (!pending || report?.passed !== true || report.candidateSha256 !== candidate.sha256
      || report.binding.taskId !== task.id || report.binding.leaseEpoch !== task.leaseEpoch
      || report.binding.userKey !== binding.userKey || report.binding.ownerSessionId !== binding.ownerSessionId
      || report.binding.sceneId !== binding.sceneId || report.binding.sceneRevision !== binding.sceneRevision
      || report.binding.inputSha256 !== binding.inputSha256) {
      throw new JobError('NOT_ACCEPTED', '实验验收证据或待发布通知不匹配。')
    }
    this.checkReport(task, task.leaseEpoch, report)
    return task
  }

  /** Fail closed until the accepted result has actually been acknowledged by its publisher. */
  assertPublished(taskId: string, binding: Omit<ValidationBinding, 'taskId' | 'leaseEpoch'>, candidate: { ref: string; sha256: string }): TaskRecord {
    const task = this.get(taskId, binding.userKey, binding.ownerSessionId)
    if (task.input.sceneId !== binding.sceneId || task.input.sceneRevision !== binding.sceneRevision || task.input.inputSha256 !== binding.inputSha256) {
      throw new JobError('STALE_GENERATION', '题目场景或修订已变更。')
    }
    const report = task.attempts.at(-1)?.validation
    if (task.status !== 'ready' || task.publishedAt === undefined || task.resultRef !== candidate.ref || task.resultSha256 !== candidate.sha256
      || task.attempts.at(-1)?.candidateRef !== candidate.ref || task.attempts.at(-1)?.candidateSha256 !== candidate.sha256
      || report?.passed !== true || report.candidateSha256 !== candidate.sha256 || report.binding.leaseEpoch !== task.leaseEpoch
      || report.binding.taskId !== task.id || report.binding.userKey !== binding.userKey || report.binding.ownerSessionId !== binding.ownerSessionId
      || report.binding.sceneId !== binding.sceneId || report.binding.sceneRevision !== binding.sceneRevision || report.binding.inputSha256 !== binding.inputSha256
      || Date.parse(task.publishedAt) > Date.parse(report.expiresAt)) {
      throw new JobError('NOT_PUBLISHED', '实验尚未通过验收并发布。')
    }
    this.checkReport(task, task.leaseEpoch, report, Date.parse(task.publishedAt))
    return task
  }

  private deliverForTask<T>(taskId: string, work: () => Promise<T>): Promise<T> {
    let queue = deliveries.get(this.options.tasks)
    if (queue === undefined) { queue = new Map(); deliveries.set(this.options.tasks, queue) }
    const previous = queue.get(taskId) ?? Promise.resolve()
    const operation = previous.then(work, work)
    const settled = operation.then(() => undefined, () => undefined)
    queue.set(taskId, settled)
    void settled.then(() => { if (queue!.get(taskId) === settled) queue!.delete(taskId) })
    return operation
  }

  /** Delivery is at least once. The publisher durably deduplicates each external effect by event id or its stable operation key. */
  async drain(deliver: (event: JobEvent, task: TaskRecord) => Promise<void>, limit = 100, taskId?: string): Promise<number> {
    const queues = this.list().filter(task => taskId === undefined || task.id === taskId)
      .map(task => ({ task, events: [...(task.pendingEvents ?? [])].sort((a, b) => a.seq - b.seq) }))
      .filter(queue => queue.events.length > 0)
    const pending: { task: TaskRecord; event: JobEvent }[] = []
    while (pending.length < limit && queues.length > 0) {
      queues.sort((a, b) => a.events[0]!.at.localeCompare(b.events[0]!.at) || a.task.id.localeCompare(b.task.id))
      const queue = queues[0]!
      pending.push({ task: queue.task, event: queue.events.shift()! })
      if (queue.events.length === 0) queues.shift()
    }
    const deliverOne = async (event: JobEvent): Promise<boolean> => {
      const delivery = await this.serial(async () => {
        const task = this.find(event.taskId)
        const current = task?.pendingEvents?.find(item => item.id === event.id)
        if (task === undefined || current === undefined) return undefined
        if (current.kind === 'validated') this.assertPublishable(task)
        return { task, event: current }
      })
      if (delivery === undefined) return false
      // A slow publisher must not hold the mutation lock: cancellation and account
      // fences must invalidate the event before its acknowledgement can make ready.
      await deliver(delivery.event, delivery.task)
      return await this.serial(async () => {
        const current = this.find(event.taskId)
        if (current === undefined || !current.pendingEvents?.some(item => item.id === event.id)) return false
        if (event.kind === 'validated' && current.leaseEpoch !== delivery.task.leaseEpoch) return false
        const stored = await this.options.tasks.update(event.taskId, task => {
          if (event.kind === 'validated') this.assertPublishable(task)
          return { ...task, pendingEvents: (task.pendingEvents ?? []).filter(item => item.id !== event.id),
            ...(event.kind === 'validated' ? { status: 'ready' as const, publishedAt: this.now().toISOString() } : {}) }
        })
        await this.index(stored)
        if (this.options.events !== undefined) await this.options.events.delete(event.id)
        return true
      })
    }
    const grouped = new Map<string, JobEvent[]>()
    for (const { event } of pending) grouped.set(event.taskId, [...(grouped.get(event.taskId) ?? []), event])
    const deliveries = [...grouped].map(([id, events]) => this.deliverForTask(id, async () => {
      let count = 0
      for (const event of events) if (await deliverOne(event)) count++
      return count
    }))
    const acknowledged = await Promise.all(deliveries)
    return acknowledged.reduce((total, count) => total + count, 0)
  }

  private assertPublishable(task: TaskRecord): void {
    const attempt = task.attempts.at(-1), report = attempt?.validation
    if (!awaitingPublication(task) || report?.passed !== true || task.resultRef !== attempt?.candidateRef
      || task.resultSha256 !== attempt?.candidateSha256 || task.resultSha256 !== report.candidateSha256) {
      throw new JobError('NOT_PUBLISHABLE', '任务没有可发布的验收结果。')
    }
    this.checkReport(task, task.leaseEpoch, report)
  }

  private async terminate(taskId: string, status: 'failed' | 'cancelled' | 'superseded', code: string, message: string, expectedEpoch?: number): Promise<TaskRecord> {
    return await this.mutate(taskId, task => {
      if (expectedEpoch !== undefined && task.leaseEpoch !== expectedEpoch) return task
      if (['cancelled', 'superseded'].includes(task.status) || task.status === 'failed' && status === 'failed') return task
      if (task.status === 'ready' && task.publishedAt !== undefined && status !== 'superseded') return task
      const at = this.now().toISOString()
      const next = { ...task, status, code, message, leaseEpoch: task.leaseEpoch + 1, updatedAt: at,
        attempts: task.attempts.map(attempt => attempt.status === 'running' ? { ...attempt, status: 'cancelled' as const, finishedAt: at } : attempt),
        pendingEvents: (task.pendingEvents ?? []).filter(event => event.kind !== 'validated') }
      return this.withEvent(next, status === 'failed' ? 'failed' : status, { status, reason: message })
    })
  }

  private async mutate(taskId: string, change: (task: TaskRecord) => TaskRecord): Promise<TaskRecord> {
    return await this.serial(async () => {
      if (this.options.tasks.get(taskId) === undefined) throw new JobError('NOT_FOUND', '未找到该任务。')
      const task = await this.options.tasks.update(taskId, change)
      await this.index(task)
      return task
    })
  }
  private sameSubmission(task: TaskRecord, input: SubmitTaskInput): boolean {
    return task.kind === input.kind && task.owner.userKey === input.owner.userKey && task.owner.ownerSessionId === input.owner.ownerSessionId
      && task.input.inputSha256 === input.input.inputSha256 && task.input.sceneId === input.input.sceneId
      && task.input.sceneRevision === input.input.sceneRevision && task.input.requestSha256 === input.input.requestSha256
      && task.input.experimentId === input.input.experimentId && task.input.instructions === input.input.instructions
      && JSON.stringify(task.input.scene) === JSON.stringify(input.input.scene)
      && JSON.stringify(task.input.validationProfile) === JSON.stringify(input.input.validationProfile)
  }
  private leaseExpired(task: TaskRecord): boolean {
    return task.leaseExpiresAt === undefined || Date.parse(task.leaseExpiresAt) <= this.now().getTime()
  }
  private requireBudget(task: TaskRecord): void {
    if (Date.parse(task.createdAt) + task.budgetMs <= this.now().getTime()) throw new JobError('BUDGET_EXPIRED', '任务预算已到期。')
  }
  private requireLease(task: TaskRecord, epoch: number): void {
    if (!isLive(task.status)) throw new JobError('NOT_LIVE', '任务已经结束，迟到的结果不会发布。')
    if (task.leaseEpoch !== epoch) throw new JobError('STALE_LEASE', '任务已被新的执行者接管。')
    if (!task.validationOnly) this.requireBudget(task)
    if (this.leaseExpired(task)) throw new JobError('LEASE_EXPIRED', '执行租约已到期。')
  }
  private checkReport(task: TaskRecord, epoch: number, report: ValidationReport, checkedAt = this.now().getTime()): void {
    const current = task.attempts.at(-1)
    const bound = report.binding
    if (report.version !== 1 || current?.candidateSha256 !== report.candidateSha256 || bound.taskId !== task.id || bound.leaseEpoch !== epoch
      || bound.userKey !== task.owner.userKey || bound.ownerSessionId !== task.owner.ownerSessionId || bound.sceneId !== task.input.sceneId
      || bound.sceneRevision !== task.input.sceneRevision || bound.inputSha256 !== task.input.inputSha256) {
      throw new JobError('CANDIDATE_MISMATCH', '验收身份与冻结候选不一致。')
    }
    const finished = Date.parse(report.finishedAt), expires = Date.parse(report.expiresAt)
    if (!Number.isFinite(checkedAt) || !Number.isFinite(finished) || !Number.isFinite(expires) || finished > checkedAt || expires <= checkedAt
      || expires <= finished || finished < Date.parse(current.startedAt) || task.leaseExpiresAt === undefined
      || expires > Date.parse(task.leaseExpiresAt)) throw new JobError('VALIDATION_EXPIRED', '验收报告时间无效或已过期。')
    const profile = report.validationProfile
    if (task.input.validationProfile !== undefined && (profile === undefined
      || validationProfileKey(task.input.validationProfile) !== validationProfileKey(profile))) throw new JobError('INVALID_VALIDATION', '验收策略与冻结请求不一致。')
    if (profile !== undefined && !isQuestionCodeValidationProfile(profile)) throw new JobError('INVALID_VALIDATION', '验收策略无效。')
    const required = profile === undefined ? EXPERIMENT_VALIDATION_CHECKS : requiredValidationChecks(profile)
    const names = new Set(report.checks.map(check => check.name))
    if (report.passed && (profile?.id === 'unsupported-runtime' || names.size !== report.checks.length
      || required.length !== report.checks.length || !required.every(name => names.has(name)) || !report.checks.every(check => check.passed)
      || profile !== undefined && report.checks.find(check => check.name === 'profile-binding')?.detail !== validationProfileKey(profile))) {
      throw new JobError('INVALID_VALIDATION', '通过报告必须包含该策略的全部验收项目。')
    }
  }
}
