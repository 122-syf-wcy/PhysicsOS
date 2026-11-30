import type { AttemptRepair, JobEvent, TaskOwner, TaskRecord, TaskStore, ValidationReport } from '@physicsos/agent-jobs'
import type { QuestionCodeValidationProfile } from '@physicsos/shared'

/** Current account/session/scene facts supplied by the owning product service. */
export interface GenerationIdentity extends TaskOwner {
  readonly sceneId: string
  readonly sceneRevision: number
  readonly sceneSha256: string
}

/** An immutable artifact, not an assertion that it may be shown to a user. */
export interface GenerationCandidate {
  readonly ref: string
  readonly sha256: string
}

export interface GenerationRequest extends GenerationIdentity {
  readonly id: string
  readonly requestSha256: string
  readonly experimentId: string
  readonly scene: Record<string, unknown>
  readonly validationProfile?: QuestionCodeValidationProfile
  readonly instructions?: string
  readonly budgetMs?: number
}

export interface CandidateExecution {
  readonly task: TaskRecord
  readonly epoch: number
  readonly attempt: number
  readonly operationId: string
  readonly signal: AbortSignal
  readonly repair?: AttemptRepair
}

/** The implementation writes/finalizes candidate artifacts and never publishes ready. */
export interface GenerationExecutor {
  execute(input: CandidateExecution): Promise<GenerationCandidate>
  /** Lookup only. A restarted service never blindly repeats an unknown side effect. */
  recover?(input: CandidateExecution): Promise<GenerationCandidate | undefined>
}

export interface CandidateValidation extends CandidateExecution {
  readonly candidate: GenerationCandidate
}

export interface GenerationServiceOptions {
  readonly store: TaskStore
  readonly current: (task: TaskRecord) => GenerationIdentity | undefined | Promise<GenerationIdentity | undefined>
  /** Throws GenerationInfrastructureError for an unavailable or malformed worker. */
  readonly validate: (input: CandidateValidation) => Promise<ValidationReport>
  /** Must durably deduplicate this publication by event id or an equivalent stable key for its exact external side effect. */
  readonly publish: (input: { readonly task: TaskRecord; readonly event: JobEvent; readonly candidate?: GenerationCandidate }) => Promise<void>
  readonly now?: () => Date
}

export interface GenerationHandle {
  readonly taskId: string
  readonly userKey: string
  readonly ownerSessionId: string
}
