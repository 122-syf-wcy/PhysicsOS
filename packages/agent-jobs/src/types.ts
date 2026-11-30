import type { QuestionCodeValidationCheckName, QuestionCodeValidationProfile } from '@physicsos/shared'

/** Durable task data shared by the legacy host and product API. */
export type TaskKind = 'experiment-code' | 'web-research'
export type TaskStatus = 'queued' | 'running' | 'candidate' | 'validating' | 'ready' | 'failed' | 'cancelled' | 'superseded'
export type AttemptStatus = 'running' | 'passed' | 'rejected' | 'infrastructure-failed' | 'cancelled'

export interface TaskOwner {
  readonly userKey: string
  readonly ownerSessionId: string
}

/** Frozen submission facts. A changed scene or request is a different task. */
export interface TaskInput {
  readonly sceneId?: string
  readonly sceneRevision?: number
  readonly inputSha256: string
  readonly experimentId?: string
  readonly instructions?: string
  readonly query?: string
  readonly generationId?: string
  readonly requestSha256?: string
  /** Plain scene data for restart-safe validation; never model credentials. */
  readonly scene?: Record<string, unknown>
  readonly validationProfile?: QuestionCodeValidationProfile
}

export interface TaskRecord {
  readonly id: string
  readonly kind: TaskKind
  readonly owner: TaskOwner
  readonly input: TaskInput
  readonly status: TaskStatus
  readonly leaseEpoch: number
  readonly leaseExpiresAt?: string
  readonly attempts: readonly AttemptRecord[]
  readonly modelAttempts?: number
  readonly maxAttempts?: number
  /** Explicit owner revalidation may use only the frozen candidate, never a new model call. */
  readonly validationOnly?: boolean
  readonly budgetMs: number
  readonly createdAt: string
  readonly updatedAt: string
  readonly code?: string
  readonly message?: string
  readonly resultRef?: string
  readonly resultSha256?: string
  readonly dedupeKey?: string
  /** State and pending notifications share the same durable row. */
  readonly pendingEvents?: readonly JobEvent[]
  readonly eventSeq?: number
  /** Set only after the publisher acknowledges the accepted result. */
  readonly publishedAt?: string
}

export interface AttemptRecord {
  readonly taskId: string
  readonly index: number
  readonly status: AttemptStatus
  readonly modelAttempt?: number
  readonly candidateRef?: string
  readonly candidateSha256?: string
  readonly repair?: AttemptRepair
  readonly startedAt: string
  readonly finishedAt?: string
  readonly validation?: ValidationReport
  readonly code?: string
  readonly message?: string
}

export interface AttemptRepair {
  readonly code: string
  readonly reason?: string
  readonly source?: unknown
  readonly diagnostics?: readonly string[]
  readonly screenshotRef?: string
}

export type ValidationCheckName = QuestionCodeValidationCheckName

export interface ValidationCheck {
  readonly name: ValidationCheckName
  readonly passed: boolean
  readonly detail?: string
}

/** App-issued identity echoed by the trusted validator adapter. */
export interface ValidationBinding {
  readonly taskId: string
  readonly leaseEpoch: number
  readonly userKey: string
  readonly ownerSessionId: string
  readonly sceneId: string
  readonly sceneRevision: number
  readonly inputSha256: string
}

export interface ValidationReport {
  readonly version: 1
  readonly passed: boolean
  readonly binding: ValidationBinding
  readonly validationProfile?: QuestionCodeValidationProfile
  readonly checks: readonly ValidationCheck[]
  readonly candidateSha256: string
  readonly observations?: readonly Record<string, unknown>[]
  readonly screenshotRef?: string
  readonly finishedAt: string
  /** Latest time at which this evidence may cause a new publication. */
  readonly expiresAt: string
}

export interface JobEvent {
  readonly id: string
  readonly taskId: string
  readonly seq: number
  readonly kind: 'task' | 'attempt' | 'validated' | 'failed' | 'cancelled' | 'superseded'
  readonly at: string
  readonly payload: Record<string, unknown>
}

export interface SubmitTaskInput {
  readonly id?: string
  readonly kind: TaskKind
  readonly owner: TaskOwner
  readonly input: TaskInput
  readonly budgetMs?: number
  readonly maxAttempts?: number
  readonly dedupeKey?: string
}

export interface Lease {
  readonly taskId: string
  readonly epoch: number
  readonly ownerToken: string
  readonly expiresAt: string
}

export interface FinishAttemptInput {
  /** Retained for source compatibility; the stored attempt is authoritative. */
  readonly attempt?: AttemptRecord
  readonly status: Exclude<AttemptStatus, 'running'>
  readonly result?: { readonly ref: string; readonly sha256: string }
  readonly code?: string
  readonly message?: string
}

/** Durable adapters must serialize insert/update for the same task id. */
export interface JobTable {
  get(id: string): TaskRecord | undefined
  entries(): Iterable<readonly [string, TaskRecord]>
  put(id: string, record: TaskRecord): Promise<unknown>
  insert(id: string, record: TaskRecord): Promise<TaskRecord>
  update(id: string, change: (current: TaskRecord) => TaskRecord): Promise<TaskRecord>
  delete(id: string): Promise<unknown>
}

/** Optional delivery index. The task row's pendingEvents is authoritative. */
export interface EventTable {
  get(id: string): JobEvent | undefined
  entries(): Iterable<readonly [string, JobEvent]>
  put(id: string, record: JobEvent): Promise<unknown>
  delete(id: string): Promise<unknown>
}
