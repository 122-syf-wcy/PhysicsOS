import { JobError, type AttemptRepair, type JobEvent, type TaskRecord, type ValidationReport } from '@physicsos/agent-jobs'
import type {
  CandidateExecution, GenerationCandidate, GenerationExecutor, GenerationHandle,
  GenerationIdentity, GenerationRequest, GenerationServiceOptions,
} from './types.ts'

/** A transport/configuration failure does not spend a model repair. */
export class GenerationInfrastructureError extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = 'GenerationInfrastructureError' }
}

/** Model/source refusals may receive the remaining bounded repair attempt. */
export class GenerationExecutionError extends Error {
  constructor(readonly code: string, message: string, readonly retryable = false, readonly repair?: AttemptRepair) {
    super(message); this.name = 'GenerationExecutionError'
  }
}

const candidateOf = (task: TaskRecord): GenerationCandidate | undefined => {
  const attempt = task.attempts.at(-1)
  return attempt?.candidateRef === undefined || attempt.candidateSha256 === undefined ? undefined
    : { ref: attempt.candidateRef, sha256: attempt.candidateSha256 }
}
const accepted = (task: TaskRecord): boolean => task.status === 'ready' || task.status === 'validating'
  && task.attempts.at(-1)?.status === 'passed' && task.attempts.at(-1)?.validation?.passed === true
const interruptedExecutionOf = (task: TaskRecord) => {
  const attempt = task.attempts.at(-1)
  return candidateOf(task) === undefined && attempt?.modelAttempt !== undefined
    && ['running', 'infrastructure-failed'].includes(attempt.status) ? attempt : undefined
}
const codeOf = (error: unknown): string => error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : 'GENERATION_FAILED'

/**
 * The same authority is used by the legacy tool, retries, recovery and new API.
 * Candidate generation, browser acceptance and publication have distinct durable
 * commit points. No executor or callback can publish an unaccepted candidate.
 */
export class GenerationService {
  private readonly running = new Map<string, Promise<TaskRecord>>()
  private readonly controllers = new Map<string, AbortController>()
  private readonly now: () => Date
  constructor(readonly options: GenerationServiceOptions) { this.now = options.now ?? (() => new Date()) }

  async submit(input: GenerationRequest): Promise<TaskRecord> {
    return await this.options.store.submit({
      id: input.id, kind: 'experiment-code', owner: { userKey: input.userKey, ownerSessionId: input.ownerSessionId },
      input: { sceneId: input.sceneId, sceneRevision: input.sceneRevision, inputSha256: input.sceneSha256,
        generationId: input.id, requestSha256: input.requestSha256, experimentId: input.experimentId, scene: input.scene,
        ...(input.validationProfile === undefined ? {} : { validationProfile: input.validationProfile }),
        ...(input.instructions === undefined ? {} : { instructions: input.instructions }) },
      dedupeKey: input.requestSha256, ...(input.budgetMs === undefined ? {} : { budgetMs: input.budgetMs }), maxAttempts: 2,
    })
  }

  get(input: GenerationHandle): TaskRecord { return this.options.store.get(input.taskId, input.userKey, input.ownerSessionId) }
  isRunning(taskId: string): boolean { return this.running.has(taskId) }

  /** Execute or join a durable task; only this service emits accepted ready events. */
  execute(input: GenerationHandle, executor: GenerationExecutor, signal?: AbortSignal): Promise<TaskRecord> {
    return this.start(input, executor, signal, false)
  }

  revalidate(input: GenerationHandle, signal?: AbortSignal): Promise<TaskRecord> {
    return this.start(input, { execute: async () => { throw new GenerationExecutionError('VALIDATION_ONLY', '重验不能调用模型。') } }, signal, true)
  }

  private start(input: GenerationHandle, executor: GenerationExecutor, signal: AbortSignal | undefined, validationOnly: boolean): Promise<TaskRecord> {
    this.get(input)
    const active = this.running.get(input.taskId)
    if (active !== undefined) return active
    const operation = this.run(input, executor, signal, validationOnly)
    this.running.set(input.taskId, operation)
    const release = (): void => { if (this.running.get(input.taskId) === operation) this.running.delete(input.taskId) }
    void operation.then(release, release)
    return operation
  }

  /** Recover accepted/outbox work and frozen candidates without replaying generation. */
  async recover(input: GenerationHandle, executor?: GenerationExecutor, signal?: AbortSignal): Promise<TaskRecord> {
    const task = this.get(input)
    const active = this.running.get(input.taskId)
    if (active !== undefined) return await active
    if (this.needsRevalidation(task)) return await this.revalidate(input, signal)
    if (accepted(task) || ['failed', 'cancelled', 'superseded'].includes(task.status)) {
      await this.publishPending(task.id)
      return this.get(input)
    }
    const leaseExpired = task.leaseExpiresAt === undefined || Date.parse(task.leaseExpiresAt) <= this.now().getTime()
    if (interruptedExecutionOf(task) !== undefined && executor?.recover === undefined
      && (task.status === 'queued' || leaseExpired)) {
      await this.options.store.fail(task.id, 'EXECUTION_INTERRUPTED', '上次生成的副作用无法核对，请显式重新生成。', task.leaseEpoch)
      await this.publishPending(task.id)
      return this.get(input)
    }
    return await this.execute(input, executor ?? {
      execute: async () => { throw new GenerationExecutionError('EXECUTION_INTERRUPTED', '恢复过程中没有可复用的冻结候选。') },
    }, signal)
  }

  async cancel(input: GenerationHandle): Promise<TaskRecord> {
    this.get(input)
    this.controllers.get(input.taskId)?.abort()
    const cancelled = await this.options.store.cancel(input.taskId, input.userKey)
    await this.publishPending(input.taskId)
    return cancelled
  }

  /** Server-only account fence: invalidate leases first, then drain every owned execution. */
  async quiesceOwner(userKey: string): Promise<void> {
    const owned = this.options.store.list().filter(task => task.owner.userKey === userKey)
    for (const task of owned) this.controllers.get(task.id)?.abort(new JobError('ACCOUNT_ERASURE', '账号正在注销。'))
    for (const task of owned) await this.options.store.supersede(task.id, '账号正在注销，所有生成权限已撤销。')
    await Promise.allSettled(owned.flatMap(task => {
      const operation = this.running.get(task.id)
      return operation === undefined ? [] : [operation]
    }))
  }

  /** Idempotent trusted-worker callback, fenced before and after durable acceptance. */
  async accept(input: GenerationHandle, epoch: number, candidate: GenerationCandidate, report: ValidationReport): Promise<TaskRecord> {
    let task = this.get(input)
    await this.requireCurrent(task)
    if (accepted(task)) {
      if (task.leaseEpoch !== epoch || task.resultRef !== candidate.ref || task.resultSha256 !== candidate.sha256
        || report.passed !== true || report.candidateSha256 !== candidate.sha256
        || report.binding.taskId !== task.id || report.binding.leaseEpoch !== epoch
        || report.binding.userKey !== task.owner.userKey || report.binding.ownerSessionId !== task.owner.ownerSessionId
        || report.binding.sceneId !== task.input.sceneId || report.binding.sceneRevision !== task.input.sceneRevision
        || report.binding.inputSha256 !== task.input.inputSha256
        || JSON.stringify(task.attempts.at(-1)?.validation) !== JSON.stringify(report)) throw new JobError('CANDIDATE_MISMATCH', '重复验收回调与已接收结果不一致。')
      await this.publishPending(task.id)
      return this.get(input)
    }
    if (candidateOf(task)?.ref !== candidate.ref || candidateOf(task)?.sha256 !== candidate.sha256) throw new JobError('CANDIDATE_MISMATCH', '验收候选与任务不一致。')
    if (!report.passed) {
      await this.options.store.recordValidation(task.id, epoch, report)
      await this.requireCurrent(this.get(input))
      task = await this.options.store.finish(task.id, epoch, { status: 'rejected', code: 'ACCEPTANCE_REJECTED', message: '候选未通过隔离验收。' })
      await this.publishPending(task.id)
      return this.get(input)
    }
    await this.options.store.recordValidation(task.id, epoch, report)
    await this.requireCurrent(this.get(input))
    task = await this.options.store.finish(task.id, epoch, report.passed
      ? { status: 'passed', result: candidate }
      : { status: 'rejected', code: 'ACCEPTANCE_REJECTED', message: '候选未通过隔离验收。' })
    await this.publishPending(task.id)
    return this.get(input)
  }

  /** APIs must resolve current scene facts before calling this read permission check. */
  assertAccepted(input: GenerationHandle, current: GenerationIdentity, candidate: GenerationCandidate): TaskRecord {
    if (current.userKey !== input.userKey || current.ownerSessionId !== input.ownerSessionId) throw new JobError('NOT_FOUND', '未找到该任务。')
    return this.options.store.assertAccepted(input.taskId, {
      userKey: current.userKey, ownerSessionId: current.ownerSessionId, sceneId: current.sceneId,
      sceneRevision: current.sceneRevision, inputSha256: current.sceneSha256,
    }, candidate)
  }

  assertPublished(input: GenerationHandle, current: GenerationIdentity, candidate: GenerationCandidate): TaskRecord {
    if (current.userKey !== input.userKey || current.ownerSessionId !== input.ownerSessionId) throw new JobError('NOT_FOUND', '未找到该任务。')
    return this.options.store.assertPublished(input.taskId, {
      userKey: current.userKey, ownerSessionId: current.ownerSessionId, sceneId: current.sceneId,
      sceneRevision: current.sceneRevision, inputSha256: current.sceneSha256,
    }, candidate)
  }

  /** A crash after publication but before acknowledgement retries the same event. */
  async publishPending(taskId: string): Promise<void> {
    const snapshot = this.options.store.find(taskId)
    const deliver = async (event: JobEvent, task: TaskRecord): Promise<void> => {
      if (event.kind === 'validated') {
        const current = await this.requireCurrent(task)
        if (task.resultRef === undefined || task.resultSha256 === undefined) throw new JobError('NO_RESULT', '验收任务缺少结果。')
        const candidate = { ref: task.resultRef, sha256: task.resultSha256 }
        const handle = { taskId: task.id, ...task.owner }
        this.assertAccepted(handle, current, candidate)
        await this.options.publish({ task, event, candidate })
        const latest = this.options.store.find(task.id)
        if (latest === undefined || latest.leaseEpoch !== task.leaseEpoch
          || !latest.pendingEvents?.some(pending => pending.id === event.id)) return
        this.assertAccepted(handle, await this.requireCurrent(latest), candidate)
      } else {
        await this.options.publish({ task, event })
      }
    }
    try {
      await this.options.store.drain(deliver, 512, taskId)
    } catch (error) {
      if (!(error instanceof JobError) || error.code !== 'STALE_GENERATION' || snapshot === undefined || !accepted(snapshot)) throw error
      const superseded = await this.options.store.supersede(taskId, '账号归属或题目场景已改变。', snapshot.leaseEpoch)
      if (superseded.status !== 'superseded') throw error
      await this.options.store.drain(deliver, 512, taskId)
    }
  }

  private async run(input: GenerationHandle, executor: GenerationExecutor, caller?: AbortSignal, validationOnly = false): Promise<TaskRecord> {
    let task = this.get(input)
    validationOnly ||= task.validationOnly === true || this.needsRevalidation(task)
    if (task.status === 'ready' || accepted(task) && !validationOnly) { await this.publishPending(task.id); return this.get(input) }
    if (['cancelled', 'superseded'].includes(task.status) || task.status === 'failed' && !validationOnly) return task
    const initialEpoch = task.leaseEpoch
    const controller = new AbortController()
    this.controllers.set(task.id, controller)
    const abort = (): void => { controller.abort(caller?.reason) }
    caller?.addEventListener('abort', abort, { once: true })
    if (caller?.aborted === true) abort()
    const remaining = validationOnly || task.validationOnly ? 5 * 60_000 : Date.parse(task.createdAt) + task.budgetMs - this.now().getTime()
    const timer = setTimeout(() => { controller.abort(new JobError('BUDGET_EXPIRED', '任务预算已到期。')) }, Math.max(0, remaining))
    let epoch: number | undefined
    try {
      controller.signal.throwIfAborted()
      await this.requireCurrent(task)
      while (!controller.signal.aborted) {
        const beforeClaim = this.get(input)
        const lease = validationOnly
          ? await this.options.store.claimValidation(task.id, input.userKey)
          : await this.options.store.claim(task.id, `generation:${task.id}`)
        if (lease === undefined) return this.get(input)
        epoch = lease.epoch
        task = this.get(input)
        await this.publishPending(task.id)
        controller.signal.throwIfAborted()
        const request: CandidateExecution = {
          task, epoch, attempt: task.modelAttempts ?? 0, operationId: `${task.id}:attempt:${task.modelAttempts ?? 0}`,
          signal: controller.signal, ...(task.attempts.at(-1)?.repair === undefined ? {} : { repair: task.attempts.at(-1)!.repair }),
        }
        let candidate = candidateOf(task)
        const interrupted = interruptedExecutionOf(beforeClaim)
        if (candidate === undefined && interrupted !== undefined) {
          if (executor.recover === undefined) throw new GenerationExecutionError('EXECUTION_INTERRUPTED', '无法安全恢复上次生成。')
          candidate = await executor.recover({ ...request, attempt: interrupted.modelAttempt!,
            operationId: `${task.id}:attempt:${interrupted.modelAttempt!}` })
          if (candidate === undefined) throw new GenerationExecutionError('EXECUTION_INTERRUPTED', '上次生成尚无可核对的结果。')
        }
        if (candidate === undefined) {
          task = await this.options.store.beginExecution(task.id, epoch)
          controller.signal.throwIfAborted()
          const attempt = task.modelAttempts ?? 1
          try {
            candidate = await executor.execute({ ...request, task, attempt, operationId: `${task.id}:attempt:${attempt}` })
          } catch (error) {
            if (controller.signal.aborted) throw error
            if (error instanceof GenerationInfrastructureError) throw error
            const failed = await this.options.store.finish(task.id, epoch, { status: 'rejected', code: codeOf(error), message: error instanceof Error ? error.message.slice(0, 1000) : '生成失败。' })
            if (error instanceof GenerationExecutionError && error.retryable && (failed.modelAttempts ?? 0) < (failed.maxAttempts ?? 2)) {
              await this.options.store.retry(task.id, input.userKey, error.repair ?? { code: error.code })
              continue
            }
            await this.publishPending(task.id)
            return failed
          }
        }
        controller.signal.throwIfAborted()
        await this.requireCurrent(this.get(input))
        await this.options.store.recordCandidate(task.id, epoch, candidate)
        await this.options.store.beginValidation(task.id, epoch)
        controller.signal.throwIfAborted()
        const report = await this.options.validate({ ...request, task: this.get(input), candidate })
        if (controller.signal.aborted) throw new JobError('GENERATION_ABORTED', '任务已取消。')
        task = await this.accept(input, epoch, candidate, report)
        if (!validationOnly && task.status === 'failed' && (task.modelAttempts ?? 0) < (task.maxAttempts ?? 2)) {
          await this.options.store.retry(task.id, input.userKey, {
            code: 'ACCEPTANCE_REJECTED', diagnostics: report.checks.filter(check => !check.passed).map(check => `${check.name}: ${check.detail ?? 'failed'}`).slice(0, 20),
            ...(report.screenshotRef === undefined ? {} : { screenshotRef: report.screenshotRef }),
          })
          continue
        }
        return task
      }
      controller.signal.throwIfAborted()
      return this.get(input)
    } catch (error) {
      task = this.get(input)
      if (epoch !== undefined && task.leaseEpoch !== epoch) return task
      if (controller.signal.aborted) {
        task = controller.signal.reason instanceof JobError && controller.signal.reason.code === 'BUDGET_EXPIRED'
          ? await this.options.store.fail(task.id, 'BUDGET_EXPIRED', '任务预算已到期。', epoch ?? initialEpoch)
          : await this.options.store.cancel(task.id, input.userKey, '生成请求已取消。', epoch ?? initialEpoch)
      } else if (error instanceof JobError && error.code === 'BUDGET_EXPIRED') {
        task = await this.options.store.fail(task.id, error.code, error.message, epoch ?? initialEpoch)
      } else if (error instanceof GenerationInfrastructureError) {
        if (epoch === undefined) throw error
        task = await this.options.store.finish(task.id, epoch, { status: 'infrastructure-failed', code: error.code, message: error.message.slice(0, 1000) })
      } else if (error instanceof JobError && ['STALE_GENERATION', 'NOT_FOUND'].includes(error.code)) {
        task = await this.options.store.supersede(task.id, '账号归属或题目场景已改变。', epoch ?? initialEpoch)
      } else if (accepted(task)) {
        // Accepted state and its pending event remain durable for recovery.
        throw error
      } else {
        if (epoch === undefined) throw error
        task = await this.options.store.fail(task.id, codeOf(error), error instanceof Error ? error.message.slice(0, 1000) : '生成失败。', epoch)
      }
      await this.publishPending(task.id)
      return task
    } finally {
      clearTimeout(timer)
      caller?.removeEventListener('abort', abort)
      if (this.controllers.get(input.taskId) === controller) this.controllers.delete(input.taskId)
    }
  }

  private needsRevalidation(task: TaskRecord): boolean {
    return task.status === 'validating' && accepted(task) && task.publishedAt === undefined
      && Date.parse(task.attempts.at(-1)!.validation!.expiresAt) <= this.now().getTime()
  }

  private async requireCurrent(task: TaskRecord): Promise<GenerationIdentity> {
    const current = await this.options.current(task)
    if (current === undefined || current.userKey !== task.owner.userKey || current.ownerSessionId !== task.owner.ownerSessionId
      || current.sceneId !== task.input.sceneId || current.sceneRevision !== task.input.sceneRevision || current.sceneSha256 !== task.input.inputSha256) {
      throw new JobError('STALE_GENERATION', '账号归属或题目场景已改变。')
    }
    return current
  }
}
