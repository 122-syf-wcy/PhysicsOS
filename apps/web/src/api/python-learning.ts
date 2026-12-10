import { z } from 'zod'
import type { ProductAttachment } from '@physicsos/product-contracts'
import type { components } from '@physicsos/product-contracts/generated/physicsos-v1.ts'
import { anySignal, throwIfAborted, timeoutSignal } from '@product/utils/abort-signal.ts'
import { isRecord, ProductHttpError, request, type Fetcher } from './http.ts'

const base = '/physicsos/v1'
const sessions = `${base}/sessions`
const documents = `${base}/knowledge/documents`
const sessionPath = (id: string) => `${sessions}/${encodeURIComponent(id)}`
const runPath = (id: string) => `${base}/runs/${encodeURIComponent(id)}`
const visualizations = `${base}/visualizations`
const jobPath = (id: string) => `${visualizations}/jobs/${encodeURIComponent(id)}`
const workPath = (id: string) => `${visualizations}/works/${encodeURIComponent(id)}`

export const HISTORY_PAGE_SIZE = 50
export const KNOWLEDGE_PAGE_SIZE = 50
export const SESSION_LIMIT = 100
type Schemas = components['schemas']
export type LearningMode = Exclude<Schemas['AgentRequest']['mode'], 'experiment'>
export type ProductModel = {
  readonly id: string
  readonly name: string
  readonly provider?: string
  readonly supportsVision?: boolean
  readonly supportsTools?: boolean
  readonly contextWindowTokens?: number
}
export interface Project {
  readonly id: string
  readonly title: string
  readonly createdAt?: string
  readonly updatedAt?: string
}

const id = z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9._:-]{0,199}$/)
const revision = z.number().int().nonnegative()
const actor: z.ZodType<Schemas['Actor']> = z.object({
  accountId: id,
  ownerKey: id,
  schoolId: id,
  username: id,
  role: z.enum(['STUDENT', 'TEACHER', 'SCHOOL_ADMIN', 'SUPER_ADMIN']),
})

export interface PythonSession {
  readonly id: string
  readonly title: string
  readonly seq: number
  readonly status: 'active' | 'archived'
  readonly updatedAt: string
  readonly createdAt?: string
  readonly archived?: boolean
  readonly workspaceId?: string | null
  readonly mode?: string
  readonly modelId?: string | null
  readonly parentSessionId?: string | null
  readonly isLegacyArchive?: boolean
  readonly legacySummary?: string | null
  readonly activeRunId?: string | null
  readonly timelineRevision?: number
  readonly rewindEnabled?: boolean | null
}

const session: z.ZodType<PythonSession> = z.object({
  id,
  title: z.string(),
  seq: revision,
  status: z.enum(['active', 'archived']),
  updatedAt: z.string(),
  createdAt: z.string().optional(),
  archived: z.boolean().optional(),
  workspaceId: z.string().nullable().optional(),
  mode: z.string().optional(),
  modelId: z.string().nullable().optional(),
  parentSessionId: z.string().nullable().optional(),
  isLegacyArchive: z.boolean().optional(),
  legacySummary: z.string().nullable().optional(),
  activeRunId: z.string().nullable().optional(),
  timelineRevision: revision.optional(),
  rewindEnabled: z.boolean().nullish(),
})

export type SessionEvent = Omit<Schemas['SessionEvent'], 'runId'> & { runId: string | null }
const examOriginalDescriptor = z.object({
  version: z.literal(1),
  kind: z.enum(['question', 'paper']),
  status: z.enum(['available', 'unavailable']),
})
export type ExamOriginalDescriptor = z.infer<typeof examOriginalDescriptor>
export type ExamOriginalRef = Pick<SessionEvent, 'sessionId' | 'eventId'>

export function readExamOriginal(event: SessionEvent): ExamOriginalDescriptor | undefined {
  if (event.eventType !== 'assistant.message') return
  const parsed = examOriginalDescriptor.safeParse(event.data.examOriginal)
  return parsed.success ? parsed.data : undefined
}

// Durable events, including the chat export, must never retain extra original data.
const examPrivateKeys = ['examOriginalRef', 'examOriginalStep', 'examOriginalEventId', 'originUrl', 'storagePath', 'digest', 'sourceId', 'excerpt'] as const
function projectExamOriginalEvent(event: SessionEvent): SessionEvent {
  if (!Object.hasOwn(event.data, 'examOriginal') && !Object.hasOwn(event.data, 'examFollowupAvailable')) return event
  const { examOriginal: _raw, examFollowupAvailable, ...rest } = event.data
  const data = { ...rest }
  for (const key of examPrivateKeys) delete data[key]
  const descriptor = readExamOriginal(event)
  return { ...event, data: {
    ...data,
    ...(descriptor ? { examOriginal: descriptor } : {}),
    ...(event.eventType === 'assistant.message' && descriptor?.status !== 'unavailable' && examFollowupAvailable === true ? { examFollowupAvailable: true } : {}),
  } }
}

const sessionEvent: z.ZodType<SessionEvent> = z.object({
  sessionId: id,
  seq: revision.positive(),
  eventId: id,
  runId: id.nullable(),
  eventType: z.string().min(1),
  at: z.string(),
  data: z.record(z.string(), z.unknown()),
}).refine(event => event.eventType !== 'session.rewound' || readSessionRewind(event) !== undefined)
  .transform(projectExamOriginalEvent)

const rewindInput = z.object({ requestId: id, eventId: id, expectedSeq: revision.positive(), timelineRevision: revision })
export type SessionRewindInput = z.infer<typeof rewindInput>

const rewindMarker = z.object({ timelineRevision: revision.positive(), retainedSeq: revision })
export function readSessionRewind(event: SessionEvent): z.infer<typeof rewindMarker> | undefined {
  if (event.eventType !== 'session.rewound') return
  const parsed = rewindMarker.safeParse(event.data)
  if (parsed.success && parsed.data.retainedSeq < event.seq) return parsed.data
}

export const sessionTimelineChanged = '对话已更新，请检查最新记录后重试。'
export function sessionRewindError(reason: unknown): string {
  if (reason instanceof ProductHttpError) {
    if (reason.code === 'SESSION_TIMELINE_CHANGED') return sessionTimelineChanged
    if (reason.code === 'SESSION_REWIND_BLOCKED') return reason.message
    if (reason.code === 'SESSION_BUSY') return '对话还有任务在运行或排队，请稍后重试。'
    if (reason.code === 'SESSION_REWIND_UNAVAILABLE' || [403, 404, 405].includes(reason.status)) return '此对话当前无法回退。'
    if (reason.code === 'SESSION_REWIND_TARGET_INVALID' || [400, 422].includes(reason.status)) return '这条消息不能作为回退位置，请选择其他消息。'
    if (reason.status === 401) return '登录已过期，请重新登录。'
  }
  return '暂时无法确认回退结果。请检查最新记录。'
}

const visualizationJob = z.object({
  id, sessionId: id, parentRunId: id.nullable(), revision, eventSeq: revision.optional(), updatedAt: z.string().optional(),
  status: z.enum(['queued', 'running', 'needs_input', 'candidate', 'validating', 'ready', 'failed', 'cancelled', 'superseded']),
  stage: z.string(), title: z.string(), message: z.string(), versionId: id.nullish(),
  renderer: z.literal('threejs').optional(), canResume: z.boolean().optional(),
})
const visualizationGrant = z.object({ id, accountId: id, expiresAt: z.string(), revokedAt: z.string().nullish() })
export type VisualizationJob = z.infer<typeof visualizationJob>
export type VisualizationWork = z.infer<typeof visualizationWork>
export type VisualizationGrant = z.infer<typeof visualizationGrant>

export function readVisualizationJob(value: unknown, sessionId: string): VisualizationJob | undefined {
  const result = visualizationJob.safeParse(value)
  return result.success && result.data.sessionId === sessionId ? result.data : undefined
}

/** A private link is not proof of access. Never surface resource names from error envelopes. */
export function visualizationError(reason: unknown): string {
  if (reason instanceof ProductHttpError) {
    switch (reason.status) {
      case 401: return '登录状态已过期，请重新登录。'
      case 403: case 404: case 410: return '内容不可用，或当前账号没有访问权限。'
      case 409: return '任务状态已改变，请刷新后重试。'
      case 413: return '附件太大，请选择较小的文件。'
      case 422: return '提交的内容不符合要求，请检查后重试。'
      case 429: return '当前请求过多或额度不足，请稍后重试。'
    }
    if (reason.code === 'INVALID_RESPONSE') return '服务返回的演示数据不完整，请重新加载。'
  }
  return '暂时无法连接演示服务，请稍后重试。'
}

const examOriginalDetail = z.object({
  title: z.string().min(1),
  year: revision.positive().nullish(),
  edition: z.string().nullish(),
  synthetic: z.boolean(),
  originUrl: z.string().nullish(),
  pageCount: revision.nullish(),
  canPreviewPdf: z.boolean(),
  question: z.object({
    number: z.union([revision.positive(), z.string().min(1)]),
    page: revision.positive(),
    stem: z.string().min(1),
    choices: z.array(z.object({ label: z.string().min(1), text: z.string() })),
    figures: z.array(z.object({ id: id.refine(value => value !== 'paper'), alt: z.string() })),
  }).nullish(),
})
export type ExamOriginalDetail = z.infer<typeof examOriginalDetail>

const examOriginalPath = ({ sessionId, eventId }: ExamOriginalRef): string =>
  `${sessionPath(decode(id, sessionId))}/originals/${encodeURIComponent(decode(id, eventId))}`

export function isExamOriginalUnavailable(reason: unknown): boolean {
  return reason instanceof ProductHttpError && [401, 403, 404, 410, 451].includes(reason.status)
}

export type ContextScope = 'auto' | 'full' | 'single'
export type MemoryMode = 'off'
export type AutonomyMode = 'auto' | 'plan' | 'turbo' | 'fast'
export type ReasoningEffort = 'low' | 'medium' | 'high' | 'extra_high'

const otherContextKind = z.enum(['experiment', 'session', 'project', 'topic', 'scene', 'skill'])
export type ContextItemInput = {
  readonly id: string
  readonly title: string
} & (
  | { readonly kind: 'memory'; readonly memoryVersion?: number; readonly summary?: never }
  | { readonly kind: z.infer<typeof otherContextKind>; readonly summary?: string; readonly memoryVersion?: never }
)

const contextReference = { id, title: z.string().min(1) }
const memoryRevision = revision.min(1).max(2_147_483_647)
const runContextInput = z.object({
  memoryMode: z.literal('off').optional(),
  contextItems: z.array(z.discriminatedUnion('kind', [
    // Only the service can resolve the content of a memory reference.
    z.object({ ...contextReference, kind: z.literal('memory'), memoryVersion: memoryRevision.optional() }),
    z.object({ ...contextReference, kind: otherContextKind, summary: z.string().optional() }),
  ])).max(8).optional(),
})

const recalledMemory = z.object({ ...contextReference, category: z.string().optional(), version: memoryRevision.optional() })
const recalledMemoryList = z.array(recalledMemory)
export type RecalledMemory = z.infer<typeof recalledMemory>

export function readRecalledMemories(value: unknown): readonly RecalledMemory[] | undefined {
  const result = recalledMemoryList.safeParse(value)
  return result.success ? result.data : undefined
}

export function memoryContextError(code: string): string | undefined {
  if (code === 'CONTEXT_MEMORY_CHANGED' || code === 'MEMORY_UNAVAILABLE' || code === 'MEMORY_VERSION_CONFLICT') {
    return '本轮记忆已更改或不可用。请重新选择引用，或关闭本轮记忆后重试。'
  }
  if (code === 'MEMORY_DISABLED') return '账号长期记忆已关闭，请移除记忆引用后重试。'
  if (code === 'MEMORY_MODE_UNSUPPORTED') return '当前服务不支持关闭本轮记忆，本轮未发送。'
  if (code === 'CONTEXT_MEMORY_UNSUPPORTED') return '当前对话路径不支持引用记忆，请移除引用后重试。'
}

const executionStatus = z.enum(['pending', 'running', 'done', 'failed', 'timeout', 'unavailable', 'warn', 'cancelled', 'skipped', 'unknown']).catch('unknown')
export type ExecutionStatus = z.infer<typeof executionStatus>
export type VerificationStatus = 'verified' | 'unverified' | 'conflict'

const text = z.string().trim().min(1)
// Validate a scalar representation, not its physical correctness (units and comparisons belong to the engine).
const scalar = text.refine(value => {
  const number = value.replace(/\s+/g, '').replace(/−/g, '-').replace(/[×x]10\^/, 'e')
  return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(number) && Number.isFinite(Number(number))
})
const quantity = z.object({ key: text, label: z.string(), symbol: z.string(), claimedValue: text, claimedUnit: z.string() })
const checkedClaim = quantity.extend({
  status: z.enum(['verified', 'conflict']), claimedValue: scalar.optional(), claimedUnit: z.string().optional(),
  expectedValue: scalar, expectedUnit: z.string(),
  source: z.enum(['physics_solve_question', 'physics_collision_crosscheck']), sceneId: text, sceneRevision: revision,
  engineId: text.regex(/^engine-[\w.-]+$/), engineVersion: text, verifierId: text,
  verificationLevel: z.enum(['RULE_VERIFIED', 'NUMERIC_VERIFIED', 'SYMBOLIC_VERIFIED', 'CONSERVATION_VERIFIED', 'STRONGLY_VERIFIED']),
  checkIds: z.array(text).min(1),
}).refine(claim => claim.source === 'physics_collision_crosscheck'
  ? claim.engineId === 'engine-collision' && claim.verifierId === 'physicsos-collision-verifier'
  : claim.verifierId === 'physics-verifier' || claim.verifierId === `${claim.engineId}:verifier`)
const uncheckedClaim = quantity.partial().extend({ status: z.literal('unverified') })
export type VerificationClaim = z.infer<typeof checkedClaim> | z.infer<typeof uncheckedClaim>
export interface AnswerVerification {
  readonly status: VerificationStatus
  readonly passed: boolean
  readonly claims: readonly VerificationClaim[]
  readonly note: string
  readonly warnings: readonly string[]
}

export function readVerification(input: unknown): AnswerVerification {
  const raw = isRecord(input) ? input : {}
  // Never drop a malformed member and then declare the remaining subset verified.
  const claims: VerificationClaim[] = (Array.isArray(raw.claims) ? raw.claims : []).map((item: unknown) => {
    const checked = checkedClaim.safeParse(item)
    if (checked.success) return checked.data
    const unchecked = uncheckedClaim.safeParse(item)
    return unchecked.success ? unchecked.data : { status: 'unverified' }
  })
  const conflict = raw.status === 'conflict' || claims.some(claim => claim.status === 'conflict')
  const passed = !conflict && raw.status === 'verified' && raw.passed === true && claims.length > 0 && claims.every(claim => claim.status === 'verified')
    && typeof raw.note === 'string' && Array.isArray(raw.warnings) && raw.warnings.every(warning => typeof warning === 'string')
  const status = conflict ? 'conflict' : passed ? 'verified' : 'unverified'
  return { status, passed, claims,
    note: status === raw.status && typeof raw.note === 'string' ? raw.note : '',
    warnings: Array.isArray(raw.warnings) ? raw.warnings.filter((line): line is string => typeof line === 'string' && Boolean(line.trim())) : [],
  }
}

const citationEvidence = z.object({
  status: z.enum(['supported', 'partial', 'unverified']), claimedChunkIds: z.array(text),
  retrievedCount: revision, supportedClaimCount: revision, claimCount: revision,
  supportedClaims: z.array(z.object({ claimIndex: revision.positive(), chunkIds: z.array(text).min(1) })).optional(),
})
export type CitationEvidence = z.infer<typeof citationEvidence>

/** Only current citations can bind a source to a claim; retrieval and legacy final_kind alone cannot. */
export function readCitationEvidence(input: unknown, authorizedIds: readonly string[], finalKind: unknown): CitationEvidence {
  const parsed = citationEvidence.safeParse(input)
  const evidence = parsed.success ? parsed.data : undefined
  const fallback: CitationEvidence = { status: 'unverified', claimedChunkIds: [],
    retrievedCount: evidence?.retrievedCount ?? 0, supportedClaimCount: 0, claimCount: evidence?.claimCount ?? 0 }
  if (!evidence || evidence.status === 'unverified' || (finalKind != null && finalKind !== evidence.status)) return fallback
  const { claimCount, supportedClaimCount, claimedChunkIds, retrievedCount, supportedClaims } = evidence
  const ids = new Set(claimedChunkIds), authorized = new Set(authorizedIds)
  if (!ids.size || ids.size !== claimedChunkIds.length || ids.size > retrievedCount || !claimedChunkIds.every(id => authorized.has(id))
    || !supportedClaimCount || supportedClaimCount > claimCount || (supportedClaimCount === claimCount) !== (evidence.status === 'supported')) return fallback
  if (supportedClaims && (supportedClaims.length !== supportedClaimCount || new Set(supportedClaims.map(item => item.claimIndex)).size !== supportedClaimCount
    || supportedClaims.some(item => item.claimIndex > claimCount || item.chunkIds.some(id => !ids.has(id)))
    || new Set(supportedClaims.flatMap(item => item.chunkIds)).size !== ids.size)) return fallback
  return evidence
}

export const deltaToolEvent = z.object({
  name: z.string(), label: z.string().optional(), detail: z.string().optional(), status: executionStatus,
}).transform(tool => ({ ...tool, label: tool.label ?? tool.name }))
export type DeltaToolEvent = z.infer<typeof deltaToolEvent>

export interface DeltaPlanStep {
  readonly id: string
  readonly title: string
  readonly status: 'pending' | 'in_progress' | 'done' | 'failed'
}

export const deltaSubagentEvent = z.object({
  id: z.string().optional(), role: z.string(), label: z.string().optional(), task: z.string().default(''),
  status: executionStatus, durationMs: z.number().optional(), summary: z.string().optional(),
})
export type DeltaSubagentEvent = z.infer<typeof deltaSubagentEvent>

export interface DeltaArtifactEvent {
  readonly id: string
  readonly kind: 'lab_launch' | 'memory_saved' | 'plan_doc' | 'verification_report'
  readonly title: string
  readonly experimentId?: string
  readonly domain?: string
  readonly formula?: string
  readonly reason?: string
  readonly href?: string
  readonly category?: string
  readonly summary?: string
}

export interface DeltaTraceSpanEvent {
  readonly id: string
  readonly kind: string
  readonly name?: string
  readonly label: string
  readonly status: string
  readonly durationMs?: number
  readonly tokensIn?: number
  readonly tokensOut?: number
  readonly inputSummary?: string
  readonly outputSummary?: string
}

export interface DeltaEvent {
  readonly type: 'delta'
  readonly sessionId: string
  readonly runId: string
  readonly revision: number
  readonly content?: string
  readonly reasoning?: string
  readonly stage?: string
  readonly statusText?: string
  readonly resetContent?: boolean
  readonly tool?: DeltaToolEvent
  readonly plan?: readonly DeltaPlanStep[]
  readonly subagent?: DeltaSubagentEvent
  readonly artifact?: DeltaArtifactEvent
  readonly traceSpan?: DeltaTraceSpanEvent
}

const deltaPlanStep: z.ZodType<DeltaPlanStep> = z.object({
  id: text,
  title: text,
  status: z.enum(['pending', 'in_progress', 'done', 'failed']),
})
const planSnapshot = z.array(deltaPlanStep).max(8).refine(steps => new Set(steps.map(step => step.id)).size === steps.length)

export function readPlan(value: unknown): readonly DeltaPlanStep[] | undefined {
  const parsed = planSnapshot.safeParse(value)
  return parsed.success ? parsed.data : undefined
}

const deltaArtifactEvent: z.ZodType<DeltaArtifactEvent> = z.object({
  id: z.string(),
  kind: z.enum(['lab_launch', 'memory_saved', 'plan_doc', 'verification_report']),
  title: z.string(),
  experimentId: z.string().optional(),
  domain: z.string().optional(),
  formula: z.string().optional(),
  reason: z.string().optional(),
  href: z.string().optional(),
  category: z.string().optional(),
  summary: z.string().optional(),
})

const deltaTraceSpanEvent: z.ZodType<DeltaTraceSpanEvent> = z.object({
  id: z.string(),
  kind: z.string(),
  name: z.string().optional(),
  label: z.string(),
  status: executionStatus,
  durationMs: z.number().optional(),
  tokensIn: z.number().optional(),
  tokensOut: z.number().optional(),
  inputSummary: z.string().optional(),
  outputSummary: z.string().optional(),
})

const deltaEvent: z.ZodType<DeltaEvent> = z.object({
  type: z.literal('delta'),
  sessionId: id,
  runId: id,
  revision: revision.positive(),
  content: z.string().optional(),
  reasoning: z.string().optional(),
  stage: z.string().optional(),
  statusText: z.string().optional(),
  resetContent: z.boolean().optional(),
  tool: deltaToolEvent.optional(),
  plan: planSnapshot.optional(),
  subagent: deltaSubagentEvent.optional(),
  artifact: deltaArtifactEvent.optional(),
  traceSpan: deltaTraceSpanEvent.optional(),
})

export type RunReceipt = Pick<Schemas['RunReceipt'], 'runId' | 'sessionId' | 'requestId' | 'status' | 'queued'>
const receipt: z.ZodType<RunReceipt> = z.object({
  runId: id,
  sessionId: id,
  requestId: id,
  status: z.enum(['queued', 'running', 'waiting', 'completed', 'cancelled', 'failed', 'interrupted']),
  queued: z.boolean(),
})
const sha256 = z.string().regex(/^[a-f0-9]{64}$/)
const problemRef = z.object({ problemId: id, revision: revision.positive(), digest: sha256.optional() })
// A granted viewer gets a lesson, not the author's problem projection. Never infer a binding from canShare.
const workCode = z.strictObject({ workId: id, parentVersionId: id.optional(), canReadSource: z.boolean(), viewProfile: z.literal('focus-overview-v1').optional() })
const workFields = { versionId: id, jobId: id, title: z.string(), lesson: z.unknown().refine(value => value != null), canShare: z.boolean().default(false), code: workCode.optional() }
const visualizationPlayback = z.strictObject({ launchUrl: z.string().min(1).max(8192), expiresAt: z.string().min(1).max(64) })
const visualizationSource = z.strictObject({ workId: id, sourceSha256: sha256, files: z.record(z.string(), z.string()), parentVersionId: id.optional() })
export type VisualizationPlayback = z.infer<typeof visualizationPlayback>
export type VisualizationSource = z.infer<typeof visualizationSource>
const workFact = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('quantity'), key: id, unit: z.string().min(1).max(32), value: z.number().finite() }),
  z.object({ kind: z.literal('assumption'), key: id, unit: z.literal(''), value: z.union([z.boolean(), z.string().min(1).max(160)]) }),
])
const visualizationWork = z.union([
  z.object({ ...workFields, problemRef: problemRef.required(), originalFacts: z.array(workFact).min(1).max(128), isOriginal: z.boolean(), superseded: z.boolean() }),
  z.object({ ...workFields, problemRef: z.null().optional(), originalFacts: z.never().optional(), isOriginal: z.boolean().default(false), superseded: z.boolean().default(false) }),
])
export type ProblemRef = z.infer<typeof problemRef>
export type ProblemChoice = Pick<ProblemRef, 'problemId' | 'revision'> | { new: true }
export function readProblemRef(input: unknown): ProblemRef | undefined {
  const parsed = problemRef.safeParse(input)
  return parsed.success ? parsed.data : undefined
}
const problemSource = z.object({ attachmentId: id, sha256, filename: z.string().optional(), mediaType: z.string().optional(), pages: z.array(revision.positive()).optional() })
const sessionProblem = problemRef.extend({ sessionId: id, title: z.string(), digest: sha256, active: z.boolean(), sourceRefs: z.array(problemSource) })
export type SessionProblem = z.infer<typeof sessionProblem>
const attachmentFactRef = z.object({ attachmentId: id, sha256, page: revision.positive().nullish() })
const correctionFactRef = z.strictObject({ revision: revision.positive() })
const factEntry = z.object({ key: z.string(), source: z.string(), status: z.string(), excerpt: z.string(),
  value: z.union([z.string(), z.number(), z.boolean(), z.null()]).optional(), unit: z.string().optional(), reason: z.string().optional(),
  sourceRef: z.union([attachmentFactRef, correctionFactRef]).nullish(),
}).refine(({ source, sourceRef }) => !sourceRef || (('revision' in sourceRef) === (source === 'teacher_correction')), { path: ['sourceRef'] })
const problemContext = sessionProblem.extend({
  stale: z.boolean(), stem: z.string(), corrections: z.array(z.object({ revision: revision.positive(), text: z.string() })),
  transcriptions: z.array(attachmentFactRef.extend({ text: z.string(), confirmedBy: z.literal('teacher') })),
  factBundle: z.object({ status: z.enum(['pending', 'locked']), facts: z.array(factEntry), targets: z.array(factEntry), pending: z.array(factEntry) }),
})
export type ProblemContext = z.infer<typeof problemContext>
export interface ProblemCorrection {
  expectedRevision: number
  requestId: string
  stem?: string
  correction?: string
  transcription?: { attachmentId: string; page?: number; text: string }
}
const chooseProblemMessage = '这条消息可能指向多道题。请选择原题或新题，再发送。'
const refreshProblemMessage = '原题版本已变化，请刷新原题后重试。'
export function problemError(reason: unknown): string {
  if (reason instanceof ProductHttpError) {
    if (reason.code === 'PROBLEM_SELECTION_REQUIRED') return chooseProblemMessage
    if (reason.status === 409) return refreshProblemMessage
    if (reason.status === 401) return '登录已过期，请重新登录。'
    if (reason.status === 403 || reason.status === 404) return '原题不可用或当前账号没有权限。'
    if (reason.status === 422) return '更正内容或页码无效，请检查后重试。'
  }
  return '暂时无法同步原题，请刷新后重试。'
}
const sceneReference = z.object({ id, revision, sha256 })
const visibility = z.enum(['private', 'school'])
export type KnowledgeDocument = Pick<Schemas['DocumentMetadata'], 'id' | 'title' | 'sourceRevision' | 'canUnpublish'> & {
  visibility: z.infer<typeof visibility>
  status: 'published' | 'withdrawn'
}
const documentMetadata: z.ZodType<KnowledgeDocument> = z.object({
  id,
  title: z.string(),
  sourceRevision: revision.positive(),
  visibility,
  status: z.enum(['published', 'withdrawn']),
  canUnpublish: z.boolean(),
})

const modelDescriptor = z.object({
  id,
  name: z.string(),
  provider: z.string().optional(),
  supportsVision: z.boolean().optional(),
  supportsTools: z.boolean().optional(),
  contextWindowTokens: z.number().int().min(8_192).max(4_000_000).optional(),
})
const modelCatalog = z.object({
  models: z.array(modelDescriptor),
  defaultModel: id.nullable().optional(),
})

const attachmentSchema = z.object({
  id,
  name: z.string(),
  mimeType: z.string(),
  size: z.number().int().nonnegative(),
  sha256,
  url: z.string(),
})

export type SceneReference = z.infer<typeof sceneReference>
export function readSceneReference(input: unknown): SceneReference | undefined {
  const parsed = sceneReference.safeParse(input)
  return parsed.success ? parsed.data : undefined
}
export type RunInput = Pick<Schemas['AgentRequest'], 'requestId' | 'sessionId' | 'content'> & {
  mode: LearningMode
  attachments?: readonly string[]
  interrupt?: boolean
  modelId?: string
  searchEnabled?: boolean
  contextScope?: ContextScope
  memoryMode?: MemoryMode
  contextWindowTokens?: number
  contextItems?: readonly ContextItemInput[]
  autonomyMode?: AutonomyMode
  reasoningEffort?: ReasoningEffort
  slashCommand?: string
  activeSkillIds?: readonly string[]
  projectId?: string
  problemRef?: ProblemChoice
  examSourceEventId?: string
  timelineRevision?: number
}

const savedAdmission = z.strictObject({
  after: revision,
  input: runContextInput.extend({
    requestId: id, sessionId: id, content: z.string().min(1).max(64_000),
    mode: z.enum(['tutor', 'question']), attachments: z.array(id).max(16).optional(),
    interrupt: z.boolean().optional(), modelId: id.optional(), searchEnabled: z.boolean().optional(),
    contextScope: z.enum(['auto', 'full', 'single']).optional(), contextWindowTokens: revision.min(8_192).max(4_000_000).optional(),
    autonomyMode: z.enum(['auto', 'plan', 'turbo', 'fast']).optional(),
    reasoningEffort: z.enum(['low', 'medium', 'high', 'extra_high']).optional(), slashCommand: z.string().max(64).optional(),
    activeSkillIds: z.array(id).max(8).optional(), projectId: id.optional(), timelineRevision: revision.optional(), examSourceEventId: id.optional(),
    problemRef: z.union([z.strictObject({ new: z.literal(true) }), z.strictObject({ problemId: id, revision: revision.positive() })]).optional(),
  }).strict(),
})

export function readSavedAdmission(value: unknown): { after: number; input: RunInput } | undefined {
  const parsed = savedAdmission.safeParse(value)
  return parsed.success ? parsed.data : undefined
}
export type KnowledgeInput = Schemas['ResourceInput']

function invalidResponse(): ProductHttpError {
  return new ProductHttpError(502, 'INVALID_RESPONSE', '助教服务返回的数据格式不兼容。')
}

function decode<S extends z.ZodType>(schema: S, value: unknown): z.infer<S> {
  const result = schema.safeParse(value)
  if (!result.success) throw invalidResponse()
  return result.data
}

/** Python emits durable SessionEvent frames and transient `event: delta` token frames. */
async function readEventStream(
  response: Response,
  signal: AbortSignal,
  receive: (event: SessionEvent) => void,
  connected: () => void,
  activity: () => void,
  onDelta?: (delta: DeltaEvent) => void,
): Promise<void> {
  if (!response.ok) throw new ProductHttpError(response.status, `HTTP_${response.status}`, '会话连接失败。')
  if (response.headers.get('content-type')?.split(';')[0]?.trim() !== 'text/event-stream' || !response.body) throw invalidResponse()
  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const cancel = (): void => { void reader.cancel().catch(() => {}) }
  signal.addEventListener('abort', cancel, { once: true })
  let buffer = '', eventName = '', data: string[] = [], size = 0
  const maxFrameSize = 2 * 1024 * 1024
  try {
    throwIfAborted(signal)
    connected()
    while (true) {
      const chunk = await reader.read()
      throwIfAborted(signal)
      if (chunk.done) return
      activity()
      buffer += decoder.decode(chunk.value, { stream: true })
      let start = 0
      for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n', start)) {
        const line = buffer.slice(start, end).replace(/\r$/, '')
        start = end + 1
        size += line.length + 1
        if (size > maxFrameSize) throw invalidResponse()
        if (!line) {
          if (data.length) {
            const parsed: unknown = JSON.parse(data.join('\n'))
            if (eventName === 'delta' || (isRecord(parsed) && parsed.type === 'delta')) {
              onDelta?.(decode(deltaEvent, parsed))
            } else {
              receive(decode(sessionEvent, parsed))
            }
          }
          eventName = ''
          data = []
          size = 0
        } else if (line.startsWith('event:')) {
          eventName = line.slice(line[6] === ' ' ? 7 : 6).trim()
        } else if (line === 'data' || line.startsWith('data:')) {
          data.push(line.slice(line[5] === ' ' ? 6 : 5))
        }
      }
      buffer = buffer.slice(start)
      if (buffer.length + size > maxFrameSize) throw invalidResponse()
    }
  } finally {
    signal.removeEventListener('abort', cancel)
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

export function createPythonLearningApi(fetcher: Fetcher = fetch, accountSignal?: AbortSignal) {
  const scopedSignal = (lifetime: AbortSignal, operation?: AbortSignal): AbortSignal =>
    anySignal([lifetime, operation, accountSignal])
  const originalReadOptions = (operation: AbortSignal): RequestInit => ({
    signal: scopedSignal(timeoutSignal(30_000), operation), credentials: 'same-origin', mode: 'same-origin',
    cache: 'no-store', redirect: 'error',
  })
  const problemTransport: Fetcher = async (path, init) => {
    const response = await fetcher(path, init)
    if (response.status === 409) {
      const body: unknown = await response.clone().json().catch(() => undefined)
      const detail = isRecord(body) ? body.detail ?? body.error : undefined
      if (isRecord(detail) && detail.code === 'SESSION_TIMELINE_CHANGED') {
        throw new ProductHttpError(409, detail.code, sessionTimelineChanged)
      }
      if (isRecord(detail) && (detail.code === 'PROBLEM_REVISION_CONFLICT' || detail.code === 'PROBLEM_SELECTION_REQUIRED')) {
        throw new ProductHttpError(409, detail.code, detail.code === 'PROBLEM_SELECTION_REQUIRED' ? chooseProblemMessage : refreshProblemMessage)
      }
    }
    return response
  }
  const runTransport: Fetcher = async (path, init) => {
    const response = await problemTransport(path, init)
    if (response.status !== 422) return response
    const body: unknown = await response.clone().json().catch(() => undefined)
    if (isRecord(body) && isRecord(body.error) && body.error.code === 'CONTEXT_MEMORY_UNSUPPORTED') {
      const code = body.error.code
      throw new ProductHttpError(422, code, memoryContextError(code)!)
    }
    if (isRecord(body) && Array.isArray(body.detail) && body.detail.some(issue => isRecord(issue)
      && issue.type === 'extra_forbidden' && Array.isArray(issue.loc) && issue.loc.at(-1) === 'memoryMode')) {
      const code = 'MEMORY_MODE_UNSUPPORTED'
      throw new ProductHttpError(422, code, memoryContextError(code)!)
    }
    return response
  }
  const json = async <S extends z.ZodType>(
    schema: S,
    path: string,
    operation?: AbortSignal,
    body?: object,
    method?: string,
    transport = fetcher,
  ): Promise<z.infer<S>> => {
    const signal = scopedSignal(timeoutSignal(30_000), operation)
    throwIfAborted(signal)
    const value = await request<unknown>(path, {
      signal,
      redirect: 'error',
      ...(method ? { method } : body ? { method: 'POST' } : {}),
      ...(body ? { body: JSON.stringify(body) } : {}),
    }, transport)
    throwIfAborted(signal)
    return decode(schema, value)
  }
  const readJob = async (jobId: string, signal?: AbortSignal, action?: 'cancel' | 'supplement' | 'resume', body?: object) => {
    const { job } = await json(z.object({ job: visualizationJob }), `${jobPath(jobId)}${action ? `/${action}` : ''}`, signal, body, action ? 'POST' : undefined)
    if (job.id !== jobId) throw invalidResponse()
    return job
  }
  const readProblem = async (sid: string, pid: string, version?: number, signal?: AbortSignal, patch?: ProblemCorrection) => {
    const path = `${sessionPath(sid)}/problems/${encodeURIComponent(pid)}${version === undefined ? '' : `/revisions/${version}`}`
    const item = await json(problemContext, path, signal, patch, patch ? 'PATCH' : 'GET', problemTransport)
    if (item.sessionId !== sid || item.problemId !== pid || (version !== undefined && item.revision !== version)
      || (patch && item.revision !== patch.expectedRevision + 1)) throw invalidResponse()
    return item
  }
  return {
    me: async (signal?: AbortSignal) => (await json(z.object({ actor }), `${base}/me`, signal)).actor,
    models: async (signal?: AbortSignal): Promise<{ models: readonly ProductModel[]; defaultModel?: string }> => {
      const value = await json(modelCatalog, `${base}/models`, signal)
      return { models: value.models, ...(value.defaultModel ? { defaultModel: value.defaultModel } : {}) }
    },
    list: (signal?: AbortSignal, includeArchived = false) =>
      json(z.array(session), `${sessions}?limit=${SESSION_LIMIT}${includeArchived ? '&includeArchived=true' : ''}`, signal),
    open: async (sessionId: string, signal?: AbortSignal) => {
      const value = await json(session, sessionPath(sessionId), signal)
      if (value.id !== sessionId) throw invalidResponse()
      return value
    },
    problems: async (sid: string, signal?: AbortSignal) => {
      const { problems } = await json(z.object({ problems: z.array(sessionProblem) }), `${sessionPath(sid)}/problems`, signal)
      if (problems.some(item => item.sessionId !== sid) || new Set(problems.map(item => item.problemId)).size !== problems.length) throw invalidResponse()
      return problems
    },
    problem: (sid: string, pid: string, version?: number, signal?: AbortSignal) => readProblem(sid, pid, version, signal),
    reviseProblem: (sid: string, pid: string, patch: ProblemCorrection, signal?: AbortSignal) => readProblem(sid, pid, undefined, signal, patch),
    examOriginal: async (ref: ExamOriginalRef, operation: AbortSignal): Promise<ExamOriginalDetail> => {
      const options = originalReadOptions(operation)
      throwIfAborted(options.signal ?? undefined)
      const value = await request<unknown>(examOriginalPath(ref), options, fetcher)
      throwIfAborted(options.signal ?? undefined)
      return decode(examOriginalDetail, value)
    },
    examOriginalFile: async (ref: ExamOriginalRef, asset: string, operation: AbortSignal): Promise<Blob> => {
      const options = originalReadOptions(operation)
      throwIfAborted(options.signal ?? undefined)
      const response = await fetcher(`${examOriginalPath(ref)}/files/${encodeURIComponent(decode(id, asset))}`, options)
      throwIfAborted(options.signal ?? undefined)
      if (!response.ok) throw new ProductHttpError(response.status, `HTTP_${response.status}`, '原件文件不可用。')
      const mediaType = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
      if (asset === 'paper' ? mediaType !== 'application/pdf' : !/^image\/(png|jpeg|webp)$/.test(mediaType ?? '')) throw invalidResponse()
      const maxBytes = (asset === 'paper' ? 20 : 4) * 1024 * 1024
      if (Number(response.headers.get('content-length')) > maxBytes) throw invalidResponse()
      const file = await response.blob()
      throwIfAborted(options.signal ?? undefined)
      if (!file.size || file.size > maxBytes) throw invalidResponse()
      return file
    },
    create: (
      input: string | { title?: string; mode?: string; workspaceId?: string; modelId?: string; parentSessionId?: string },
      signal?: AbortSignal,
    ) => {
      const payload = typeof input === 'string' ? { title: input } : {
        ...(input.title ? { title: input.title } : {}),
        ...(input.mode ? { mode: input.mode } : {}),
        ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
        ...(input.modelId ? { modelId: input.modelId } : {}),
        ...(input.parentSessionId ? { parentSessionId: input.parentSessionId } : {}),
      }
      return json(session, sessions, signal, payload)
    },
    update: (
      sessionId: string,
      patch: { title?: string; archived?: boolean; workspaceId?: string | null; mode?: string; modelId?: string | null },
      signal?: AbortSignal,
    ) => json(session, sessionPath(sessionId), signal, patch, 'PATCH'),
    selectModel: (sessionId: string, model: string, signal?: AbortSignal) =>
      json(session, `${sessionPath(sessionId)}/model`, signal, { model }, 'PATCH'),
    remove: async (sessionId: string, signal?: AbortSignal): Promise<void> => {
      const s = scopedSignal(timeoutSignal(30_000), signal)
      await request(sessionPath(sessionId), { method: 'DELETE', signal: s, redirect: 'error' }, fetcher)
    },
    fork: (
      sessionId: string,
      input: { title?: string; workspaceId?: string; mode?: string } = {},
      signal?: AbortSignal,
    ) => json(session, `${sessionPath(sessionId)}/fork`, signal, input),
    rewind: async (sessionId: string, input: SessionRewindInput, signal?: AbortSignal) => {
      const parsed = rewindInput.safeParse(input)
      if (!parsed.success) throw new ProductHttpError(422, 'INVALID_REWIND_INPUT', '回退位置无效。')
      const value = await json(session, `${sessionPath(sessionId)}/rewind`, signal, parsed.data, 'POST', problemTransport)
      if (value.id !== sessionId || value.seq <= input.expectedSeq || (value.timelineRevision ?? 0) <= input.timelineRevision) throw invalidResponse()
      return value
    },
    history: async (sessionId: string, after: number, signal: AbortSignal) => {
      const events = (await json(z.array(sessionEvent), `${sessionPath(sessionId)}/history?after=${after}&limit=${HISTORY_PAGE_SIZE}`, signal)).sort((a, b) => a.seq - b.seq)
      // A rewind retires ranges without recycling sequence numbers.
      if (events.some((event, index) => event.sessionId !== sessionId || event.seq <= (events[index - 1]?.seq ?? after)
        || (event.seq <= after && readExamOriginal(event)?.status !== 'unavailable'))
        || new Set(events.map(event => event.eventId)).size !== events.length) throw invalidResponse()
      return events
    },
    historyBefore: async (sessionId: string, before: number, signal: AbortSignal) => {
      const events = (await json(z.array(sessionEvent), `${sessionPath(sessionId)}/history?before=${before}&limit=${HISTORY_PAGE_SIZE}`, signal)).sort((a, b) => a.seq - b.seq)
      if (events.some((event, index) => event.sessionId !== sessionId || event.seq >= before || event.seq === events[index - 1]?.seq)
        || new Set(events.map(event => event.eventId)).size !== events.length) throw invalidResponse()
      return events
    },
    follow: async (
      sessionId: string,
      after: number,
      signal: AbortSignal,
      receive: (event: SessionEvent) => void,
      connected: () => void,
      onDelta?: (delta: DeltaEvent) => void,
      onOriginalRedaction?: (event: SessionEvent) => void,
    ) => {
      const connection = new AbortController()
      const streamSignal = scopedSignal(connection.signal, signal)
      throwIfAborted(streamSignal)
      let inactivity: ReturnType<typeof setTimeout> | undefined
      const activity = (): void => {
        clearTimeout(inactivity)
        inactivity = setTimeout(() => connection.abort(), 30_000)
      }
      activity()
      try {
        const response = await fetcher(`${sessionPath(sessionId)}/events?after=${after}`, {
          signal: streamSignal, credentials: 'same-origin', cache: 'no-store', redirect: 'error', headers: { Accept: 'text/event-stream' },
        })
        let cursor = after
        await readEventStream(
          response,
          streamSignal,
          event => {
            if (event.sessionId !== sessionId) throw invalidResponse()
            if (event.seq <= cursor) {
              if (readExamOriginal(event)?.status === 'unavailable') onOriginalRedaction?.(event)
              return
            }
            receive(event)
            cursor = event.seq
          },
          connected,
          activity,
          delta => {
            if (delta.sessionId !== sessionId) throw invalidResponse()
            onDelta?.(delta)
          },
        )
      } finally {
        clearTimeout(inactivity)
        connection.abort()
      }
    },
    enqueue: async (input: RunInput, signal: AbortSignal) => {
      const { memoryMode, contextItems, timelineRevision, ...turn } = input
      if (turn.examSourceEventId !== undefined && !id.safeParse(turn.examSourceEventId).success) {
        throw new ProductHttpError(422, 'INVALID_EXAM_SOURCE_EVENT', '题源引用无效。')
      }
      const context = runContextInput.safeParse({ memoryMode, contextItems })
      if (!context.success) throw new ProductHttpError(422, 'INVALID_CONTEXT_INPUT', '本轮上下文引用无效，请重新选择。')
      if (timelineRevision !== undefined && !revision.safeParse(timelineRevision).success) {
        throw new ProductHttpError(422, 'INVALID_TIMELINE_REVISION', '对话版本无效。')
      }
      const items = context.data.contextItems?.filter(item => context.data.memoryMode !== 'off' || item.kind !== 'memory')
      const value = await json(receipt, `${sessionPath(input.sessionId)}/runs`, signal, {
        ...turn,
        ...(timelineRevision ? { timelineRevision } : {}),
        ...(context.data.memoryMode ? { memoryMode: context.data.memoryMode } : {}),
        ...(items?.length ? { contextItems: items } : {}),
      }, 'POST', runTransport)
      if (value.sessionId !== input.sessionId || value.requestId !== input.requestId) throw invalidResponse()
      return value
    },
    receipt: (sessionId: string, requestId: string, signal: AbortSignal) =>
      json(receipt, `${sessionPath(sessionId)}/receipts/${encodeURIComponent(requestId)}`, signal),
    run: async (runId: string, sessionId: string, signal: AbortSignal) => {
      const value = await json(receipt, runPath(runId), signal)
      if (value.runId !== runId || value.sessionId !== sessionId) throw invalidResponse()
      return value
    },
    cancel: (runId: string, signal: AbortSignal) =>
      json(z.object({ accepted: z.literal(true) }), `${runPath(runId)}/cancel`, signal, {}),
    cancelSession: (sessionId: string, signal?: AbortSignal) =>
      json(z.object({ accepted: z.literal(true) }), `${sessionPath(sessionId)}/cancel`, signal, {}),
    visualizationJobs: async (sessionId: string, signal?: AbortSignal) => {
      const { jobs } = await json(z.object({ jobs: z.array(visualizationJob) }), `${visualizations}/jobs?sessionId=${encodeURIComponent(sessionId)}`, signal)
      if (jobs.some(job => job.sessionId !== sessionId)) throw invalidResponse()
      return jobs
    },
    visualizationJob: (jobId: string, signal?: AbortSignal) => readJob(jobId, signal),
    cancelVisualization: (jobId: string, signal?: AbortSignal) => readJob(jobId, signal, 'cancel', {}),
    supplementVisualization: (jobId: string, text: string, attachmentIds: readonly string[], signal?: AbortSignal) =>
      readJob(jobId, signal, 'supplement', { text, ...(attachmentIds.length ? { attachmentIds } : {}) }),
    resumeVisualization: (jobId: string, signal?: AbortSignal) => readJob(jobId, signal, 'resume'),
    visualizationWork: async (versionId: string, signal?: AbortSignal) => {
      const { work } = await json(z.object({ work: visualizationWork }), workPath(versionId), signal)
      if (work.versionId !== versionId) throw invalidResponse()
      return work
    },
    visualizationCodeCapability: (signal?: AbortSignal) =>
      json(z.object({ enabled: z.boolean() }), `${visualizations}/code/capability`, signal),
    visualizationPlayback: (versionId: string, signal?: AbortSignal) =>
      json(visualizationPlayback, `${workPath(versionId)}/playback`, signal, undefined, 'POST'),
    visualizationSource: (versionId: string, signal?: AbortSignal) =>
      json(visualizationSource, `${workPath(versionId)}/source`, signal),
    visualizationGrants: async (versionId: string, signal?: AbortSignal) =>
      (await json(z.object({ grants: z.array(visualizationGrant) }), `${workPath(versionId)}/grants`, signal)).grants,
    grantVisualization: async (versionId: string, accountId: string, expiresAt: string, signal?: AbortSignal) =>
      (await json(z.object({ grant: visualizationGrant }), `${workPath(versionId)}/grants`, signal, { accountId, expiresAt })).grant,
    revokeVisualizationGrant: async (versionId: string, grantId: string, signal?: AbortSignal): Promise<void> => {
      const s = scopedSignal(timeoutSignal(30_000), signal)
      throwIfAborted(s)
      await request(`${workPath(versionId)}/grants/${encodeURIComponent(grantId)}`, { method: 'DELETE', signal: s, redirect: 'error' }, fetcher)
      throwIfAborted(s)
    },
    upload: async (file: File, signal?: AbortSignal): Promise<ProductAttachment> => {
      const s = scopedSignal(timeoutSignal(60_000), signal)
      const form = new FormData()
      form.append('file', file, file.name)
      const value = await request<unknown>(`${base}/attachments`, { method: 'POST', body: form, signal: s, redirect: 'error' }, fetcher)
      const parsed = decode(attachmentSchema, value)
      return { id: parsed.id, name: parsed.name, mimeType: parsed.mimeType, size: parsed.size, url: parsed.url }
    },
    scene: async (sessionId: string, ref: SceneReference, signal: AbortSignal) => {
      const value = await json(z.object({ scene: z.unknown(), sha256 }), `${sessionPath(sessionId)}/scenes/${encodeURIComponent(ref.id)}?revision=${ref.revision}`, signal)
      if (value.sha256 !== ref.sha256) throw invalidResponse()
      return value.scene
    },
    regenerateScene: (sessionId: string, sceneId: string, revisionNum: number, instructions?: string, signal?: AbortSignal) =>
      json(
        receipt,
        `${sessionPath(sessionId)}/scenes/${encodeURIComponent(sceneId)}/regenerate?revision=${revisionNum}`,
        signal,
        instructions ? { instructions } : {},
      ),
    listDocuments: (offset: number, signal: AbortSignal) =>
      json(z.array(documentMetadata), `${documents}?limit=${KNOWLEDGE_PAGE_SIZE}&offset=${offset}`, signal),
    publishDocument: (input: KnowledgeInput, signal: AbortSignal) => json(documentMetadata, documents, signal, input),
    uploadDocument: async (form: FormData, signal: AbortSignal): Promise<KnowledgeDocument> => {
      const s = scopedSignal(timeoutSignal(60_000), signal)
      const value = await request<unknown>(`${documents}/upload`, { method: 'POST', body: form, signal: s, redirect: 'error' }, fetcher)
      return decode(documentMetadata, value)
    },
    withdrawDocument: (documentId: string, expectedRevision: number, signal: AbortSignal) =>
      json(documentMetadata, `${documents}/${encodeURIComponent(documentId)}/unpublish`, signal, { expectedRevision }),
  }
}

function projectOf(input: unknown): Project {
  if (!isRecord(input) || typeof input.id !== 'string' || typeof (input.title ?? input.name) !== 'string') {
    throw new Error('项目数据无效。')
  }
  return {
    id: input.id,
    title: String(input.title ?? input.name),
    ...(typeof input.createdAt === 'string' ? { createdAt: input.createdAt } : {}),
    ...(typeof input.updatedAt === 'string' ? { updatedAt: input.updatedAt } : {}),
  }
}

export function createProjectsApi(fetcher: Fetcher = fetch) {
  const path = '/physicsos/projects'
  return {
    list: async (signal?: AbortSignal): Promise<readonly Project[]> => {
      const value = await request<{ projects: unknown[] }>(path, { signal }, fetcher)
      return value.projects.map(projectOf)
    },
    create: async (title: string): Promise<Project> =>
      projectOf((await request<{ project: unknown }>(path, { method: 'POST', body: JSON.stringify({ title }) }, fetcher)).project),
    rename: async (projectId: string, title: string): Promise<Project> =>
      projectOf((await request<{ project: unknown }>(`${path}/${encodeURIComponent(projectId)}`, { method: 'PATCH', body: JSON.stringify({ title }) }, fetcher)).project),
    remove: async (projectId: string): Promise<void> => {
      await request(`${path}/${encodeURIComponent(projectId)}`, { method: 'DELETE' }, fetcher)
    },
  }
}

export type PythonLearningApi = ReturnType<typeof createPythonLearningApi>
