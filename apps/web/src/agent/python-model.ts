import { parsePhysicsScene } from '@physicsos/physics-scene'
import type { ProductAttachment } from '@physicsos/product-contracts'
import type { PhysicsSceneCardData } from '@product/physics-scene-card.ts'
import { domainOfScene } from '@product/physics/domain-of-scene.ts'
import { anySignal, throwIfAborted, timeoutSignal } from '@product/utils/abort-signal.ts'
import { isRecord, ProductHttpError } from '../api/http.ts'
import {
  HISTORY_PAGE_SIZE,
  deltaSubagentEvent,
  deltaToolEvent,
  memoryContextError,
  readCitationEvidence,
  problemError,
  readExamOriginal,
  readPlan,
  readProblemRef,
  readRecalledMemories,
  readSavedAdmission,
  readSceneReference,
  readSessionRewind,
  readVerification,
  readVisualizationJob,
  sessionTimelineChanged,
  visualizationError,
  type AnswerVerification,
  type AutonomyMode,
  type CitationEvidence,
  type ContextItemInput,
  type ContextScope,
  type DeltaArtifactEvent,
  type DeltaEvent,
  type DeltaPlanStep,
  type DeltaSubagentEvent,
  type DeltaToolEvent,
  type DeltaTraceSpanEvent,
  type ExamOriginalDescriptor,
  type ExamOriginalRef,
  type LearningMode,
  type MemoryMode,
  type ProductModel,
  type ProblemChoice,
  type ProblemContext,
  type ProblemCorrection,
  type ProblemRef,
  type SessionProblem,
  type PythonLearningApi,
  type PythonSession,
  type ReasoningEffort,
  type RecalledMemory,
  type RunInput,
  type RunReceipt,
  type SessionEvent,
  type SessionRewindInput,
  type VisualizationJob,
} from '../api/python-learning.ts'

export interface KnowledgeCitation {
  readonly kind?: 'knowledge'
  readonly documentId: string
  readonly documentRevision: number
  readonly chunkId: string
  readonly contentSha256: string
  readonly anchor: string
  readonly quote: string
  readonly headingPath?: string | null
}

export interface WebCitation {
  readonly kind: 'web'
  readonly url: string
  readonly title: string
  readonly snippet: string
  readonly engine?: string | null
}

export type LiveToolStep = DeltaToolEvent

export interface WebFigure {
  readonly id: string
  readonly url: string
  readonly alt: string
  readonly sourceUrl?: string
}

export interface ChatMessage {
  readonly id: string
  readonly rewindSeq?: number
  readonly runId?: string
  readonly role: 'user' | 'assistant' | 'system'
  readonly content: string
  readonly reasoning?: string
  readonly createdAt: string
  readonly attachments?: readonly ProductAttachment[]
  readonly citations?: readonly KnowledgeCitation[]
  readonly citationEvidence?: CitationEvidence
  readonly webCitations?: readonly WebCitation[]
  readonly webFigures?: readonly WebFigure[]
  readonly examOriginal?: ExamOriginalDescriptor & ExamOriginalRef
  readonly examFollowupAvailable?: boolean
  readonly toolTrace?: readonly LiveToolStep[]
  readonly plan?: readonly DeltaPlanStep[]
  readonly subagents?: readonly DeltaSubagentEvent[]
  readonly artifacts?: readonly DeltaArtifactEvent[]
  readonly verification?: AnswerVerification
  readonly activeSkills?: readonly { readonly id: string; readonly name: string }[]
  readonly recalledMemories?: readonly RecalledMemory[]
  readonly autonomyMode?: AutonomyMode
  readonly reasoningEffort?: ReasoningEffort
  readonly elapsedMs?: number
  readonly evidenceStatus?: string
  readonly legacyArchive?: boolean
  readonly visualizationJobId?: string
  readonly dispatchedJobId?: string
  readonly problemRef?: ProblemRef
  readonly problemStatus?: 'stale' | 'checking' | 'pending'
}

export function canContinueExamFrom(message: ChatMessage): boolean {
  return message.role === 'assistant' && message.examOriginal?.status !== 'unavailable'
    && (message.examFollowupAvailable === true || message.examOriginal?.kind === 'paper')
}

export interface LiveStageStep {
  readonly stage: string
  readonly text: string
  readonly at: number
}

function appendStage(steps: readonly LiveStageStep[], stage: string, text: string, at: number): readonly LiveStageStep[] {
  const last = steps.at(-1)
  return !last || last.stage !== stage || (text && last.text !== text)
    ? [...steps.slice(-5), { stage, text, at }] : steps
}

interface PlanProgress {
  readonly runId: string
  readonly plan: readonly DeltaPlanStep[]
  readonly steps: readonly LiveStageStep[]
}

export interface LiveReply {
  readonly runId: string
  readonly revision: number
  readonly content: string
  readonly reasoning: string
  readonly startedAt: number
  readonly stage?: string
  readonly statusText?: string
  readonly steps: readonly LiveStageStep[]
  readonly tools: readonly LiveToolStep[]
  readonly plan?: readonly DeltaPlanStep[]
  readonly subagents?: readonly DeltaSubagentEvent[]
  readonly artifacts?: readonly DeltaArtifactEvent[]
  readonly traceSpans?: readonly DeltaTraceSpanEvent[]
}

export interface ChatSessionSummary {
  readonly id: string
  readonly title: string
  readonly createdAt: string
  readonly updatedAt: string
  readonly seq: number
  readonly timelineRevision: number
  readonly rewindEnabled?: boolean
  readonly status: 'idle' | 'running' | 'failed'
  readonly archived: boolean
  readonly workspaceId?: string
  readonly mode: string
  readonly model?: string
  readonly parentSessionId?: string
  readonly isLegacyArchive: boolean
  readonly legacySummary?: string
}

export interface ChatSession extends ChatSessionSummary {
  readonly messages: readonly ChatMessage[]
  readonly live?: LiveReply
}

export interface SceneCard {
  readonly key: string
  readonly seq: number
  readonly runId?: string
  readonly data: PhysicsSceneCardData
}

export interface SessionView {
  readonly session: ChatSession
  readonly events: readonly SessionEvent[]
  readonly cards: readonly SceneCard[]
  readonly problems: readonly SessionProblem[]
  readonly problemHeads: ReadonlyMap<string, ProblemRef>
  readonly problemsReady: boolean
  readonly problemSyncError?: string
  readonly problemChoice?: ProblemChoice
  readonly visualizationJobs: readonly VisualizationJob[]
  readonly visualizationSyncError?: string
  readonly planProgress?: PlanProgress
  readonly checking?: { runId: string; at: number }
  readonly connection: 'connecting' | 'live' | 'reconnecting' | 'closed'
  readonly error?: string
  readonly timelineSyncing?: boolean
  readonly timelineError?: string
  readonly pending: readonly { requestId: string; content: string; queued?: boolean; uncertain?: boolean }[]
  readonly historyLoading: boolean
  readonly historyHasMore: boolean
  readonly historyBefore?: number
}

export interface AgentState {
  readonly sessions: readonly ChatSessionSummary[]
  readonly selected?: string
  readonly unresolvedSession?: string
  readonly views: Readonly<Record<string, SessionView>>
  readonly archivePending: ReadonlySet<string>
  readonly renamePending: ReadonlySet<string>
  readonly rewindPending: ReadonlySet<string>
  readonly models: readonly ProductModel[]
  readonly modelsReady: boolean
  readonly defaultModel?: string
  readonly loading: boolean
  readonly error?: string
}

export interface Observable<T> {
  getSnapshot(): T
  subscribe(listener: () => void): () => void
}

export function sessionHasPendingWork(state: AgentState, summary: ChatSessionSummary): boolean {
  const view = state.views[summary.id]
  return summary.status === 'running' || view?.session.status === 'running' || Boolean(view?.session.live || view?.pending.length)
    || (view?.visualizationJobs.some(job => ['queued', 'running', 'candidate', 'validating'].includes(job.status)) ?? false)
}

export function sessionRewindBlocked(state: AgentState, sessionId: string): string | undefined {
  const view = state.views[sessionId], summary = state.sessions.find(item => item.id === sessionId) ?? view?.session
  if (!view || !summary || state.selected !== sessionId || view.session.archived || summary.archived
    || view.session.isLegacyArchive || view.session.rewindEnabled !== true) return '此对话当前无法回退。'
  if (view.timelineSyncing || view.connection !== 'live' || state.unresolvedSession === sessionId
    || Math.max(summary.seq, view.session.seq) > (view.events.at(-1)?.seq ?? 0)) return '请等待对话同步完成。'
  if (state.archivePending.has(sessionId) || state.renamePending.has(sessionId) || state.rewindPending.has(sessionId)) return '对话正在更新。'
  if (sessionHasPendingWork(state, summary) || view.visualizationJobs.some(job => job.parentRunId && job.status === 'needs_input')) {
    return '请等发送、排队或运行中的任务结束。'
  }
}

const initial = (): AgentState => ({ sessions: [], views: {}, archivePending: new Set(), renamePending: new Set(), rewindPending: new Set(), models: [], modelsReady: false, loading: false })
const asError = (error: unknown): string => error instanceof Error ? error.message : String(error)
const mainRun = (id: string | null | undefined): id is string => Boolean(id && !id.startsWith('vpresent_'))
const legacyReadOnly = '旧版历史对话为只读归档，请点击「基于此继续」新开会话。'
const timelineConflict = (): ProductHttpError => new ProductHttpError(409, 'SESSION_TIMELINE_CHANGED', sessionTimelineChanged)

export class UnconfirmedSend extends Error {
  constructor() { super('暂未确认送达。') }
}

interface SendAdmission {
  readonly input: RunInput
  readonly generation: number
  readonly timelineRevision: number
  readonly after: number
  readonly choice?: ProblemChoice
  confirm?: () => void
}

function toMode(_mode?: string): LearningMode {
  // Always use the full streaming AI tutor graph (which has physics_solve_question built in)
  // so every learning mode (探索 / 解题 / 引导) converses naturally and streams tokens live.
  return 'tutor'
}

function toSummary(raw: PythonSession, running = false, failed = false): ChatSessionSummary {
  return {
    id: raw.id,
    title: raw.title,
    createdAt: raw.createdAt ?? raw.updatedAt,
    updatedAt: raw.updatedAt,
    seq: raw.seq,
    timelineRevision: raw.timelineRevision ?? 0,
    ...(raw.rewindEnabled == null ? {} : { rewindEnabled: raw.rewindEnabled }),
    status: running ? 'running' : failed ? 'failed' : 'idle',
    archived: raw.archived ?? raw.status === 'archived',
    ...(raw.workspaceId ? { workspaceId: raw.workspaceId } : {}),
    mode: raw.mode ?? 'tutor',
    ...(raw.modelId ? { model: raw.modelId } : {}),
    ...(raw.parentSessionId ? { parentSessionId: raw.parentSessionId } : {}),
    isLegacyArchive: raw.isLegacyArchive ?? false,
    ...(raw.legacySummary ? { legacySummary: raw.legacySummary } : {}),
  }
}

function readCitations(raw: unknown): readonly KnowledgeCitation[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined
  const out: KnowledgeCitation[] = []
  for (const item of raw) {
    if (!isRecord(item) || typeof item.chunkId !== 'string' || !item.chunkId || typeof item.quote !== 'string' || !item.quote.trim()
      || typeof item.documentId !== 'string' || !item.documentId || typeof item.documentRevision !== 'number' || !Number.isSafeInteger(item.documentRevision) || item.documentRevision < 1
      || typeof item.contentSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(item.contentSha256) || typeof item.anchor !== 'string') continue
    out.push({
      kind: 'knowledge',
      documentId: item.documentId,
      documentRevision: item.documentRevision,
      chunkId: item.chunkId,
      contentSha256: item.contentSha256,
      anchor: item.anchor,
      quote: item.quote,
      ...(typeof item.headingPath === 'string' ? { headingPath: item.headingPath } : {}),
    })
  }
  return out.length ? out : undefined
}

function readSteps<T>(raw: unknown, schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } }): T[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const steps = raw.flatMap(item => { const result = schema.safeParse(item); return result.success ? [result.data] : [] })
  return steps.length ? steps : undefined
}

function readWebCitations(raw: unknown): readonly WebCitation[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined
  const out: WebCitation[] = []
  for (const item of raw) {
    if (!isRecord(item) || typeof item.url !== 'string' || typeof item.title !== 'string') continue
    out.push({
      kind: 'web',
      url: item.url,
      title: item.title,
      snippet: typeof item.snippet === 'string' ? item.snippet : '',
      ...(typeof item.engine === 'string' ? { engine: item.engine } : {}),
    })
  }
  return out.length ? out : undefined
}

function readWebFigures(raw: unknown): readonly WebFigure[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined
  const out: WebFigure[] = []
  for (const item of raw) {
    if (!isRecord(item) || typeof item.id !== 'string' || typeof item.url !== 'string') continue
    if (!/^\/physicsos\/v1\/web-figures\/[0-9a-f]{64}$/.test(item.url)) continue
    out.push({
      id: item.id,
      url: item.url,
      alt: typeof item.alt === 'string' && item.alt.trim() ? item.alt : '题目配图',
      ...(typeof item.sourceUrl === 'string' ? { sourceUrl: item.sourceUrl } : {}),
    })
  }
  return out.length ? out : undefined
}

function mergeJobs(current: readonly VisualizationJob[], incoming: readonly VisualizationJob[]): readonly VisualizationJob[] {
  if (!incoming.length) return current
  const jobs = new Map(current.map(job => [job.id, job]))
  for (const job of incoming) {
    const old = jobs.get(job.id)
    // revision identifies the edition; eventSeq orders changes within an edition.
    if (!old || (old.parentRunId === job.parentRunId && (
      old.eventSeq !== undefined && job.eventSeq !== undefined ? job.eventSeq > old.eventSeq
        : job.revision !== old.revision ? job.revision > old.revision
          : old.updatedAt && job.updatedAt ? job.updatedAt > old.updatedAt : old.eventSeq === undefined && job.eventSeq !== undefined
    ))) jobs.set(job.id, job)
  }
  return [...jobs.values()]
}

function eventJobs(events: readonly SessionEvent[], sessionId: string): VisualizationJob[] {
  return events.flatMap(event => {
    if (event.eventType !== 'visualization.job' || event.sessionId !== sessionId) return []
    const job = readVisualizationJob(event.data.job, sessionId)
    return job ? [{ ...job, eventSeq: event.seq }] : []
  })
}

// Replay may annotate an already-seen event after its immutable revision was superseded.
function mergeEvent(map: Map<number, SessionEvent>, event: SessionEvent, replace = false): boolean {
  const old = map.get(event.seq)
  if (!old) { map.set(event.seq, event); return true }
  if (old.eventId !== event.eventId || old.runId !== event.runId) return false
  const data = replace ? event.data : old.data
  const superseded = old.data.superseded === true || event.data.superseded === true
  const ref = data.problemRef === undefined ? readProblemRef((replace ? old : event).data.problemRef) : undefined
  const previous = readExamOriginal(old), next = readExamOriginal(event)
  const original = previous?.status === 'unavailable' ? previous
    : next?.status === 'unavailable' ? next
      : previous && (!next || next.kind !== previous.kind) ? { ...previous, status: 'unavailable' as const }
        : next
  const originalChanged = original?.status !== previous?.status || original?.kind !== previous?.kind
  if (!replace && !ref && !originalChanged && (!superseded || data.superseded === true)) return false
  map.set(event.seq, { ...(replace ? event : old), data: {
    ...data, ...(superseded ? { superseded: true } : {}), ...(ref ? { problemRef: ref } : {}),
    ...(original ? { examOriginal: original } : {}),
  } })
  return true
}

function problemBindings(events: readonly SessionEvent[], problems: readonly SessionProblem[], ready: boolean) {
  const byId = new Map(problems.map(item => [item.problemId, item]))
  const heads = new Map<string, ProblemRef>(byId)
  const runRefs = new Map<string, ProblemRef>()
  const superseded = new Set<string>()
  const key = (ref: ProblemRef) => `${ref.problemId}/${ref.revision}`
  // A revision can arrive before the answer, or outside the loaded history page.
  // Never infer a message's subject from the session's active problem or the preceding turn.
  for (const event of events) {
    const ref = readProblemRef(event.data.problemRef)
    if (!ref) continue
    const head = heads.get(ref.problemId)
    if (!head || head.revision < ref.revision) heads.set(ref.problemId, ref)
    if (event.data.superseded === true) superseded.add(key(ref))
    if (event.eventType === 'user.message' && mainRun(event.runId)) runRefs.set(event.runId, ref)
  }
  function bind(event: SessionEvent): Pick<ChatMessage, 'problemRef' | 'problemStatus'> {
    const ref = event.data.problemRef !== undefined ? readProblemRef(event.data.problemRef) : event.runId ? runRefs.get(event.runId) : undefined
    if (!ref) return event.data.superseded === true ? { problemStatus: 'stale' } : event.data.problemRef != null ? { problemStatus: 'checking' } : {}
    const head = heads.get(ref.problemId)!, item = byId.get(ref.problemId)
    const stale = superseded.has(key(ref)) || head.revision > ref.revision || (head.digest && ref.digest && ref.digest !== head.digest)
    return { problemRef: ref, ...(stale ? { problemStatus: 'stale' } : event.data.requiresTeacherConfirmation === true ? { problemStatus: 'pending' }
      : !ready || !item || item.revision !== ref.revision ? { problemStatus: 'checking' } : {}) }
  }
  return { heads, bind }
}

const stageFromCheckpoint: Readonly<Record<string, string>> = {
  model: 'thinking', tools: 'solving', answer: 'writing',
  thinking: 'thinking', searching: 'searching', solving: 'solving', writing: 'writing',
}
const terminalRunEvents = new Set(['assistant.message', 'physics.question.result', 'run.failed', 'run.interrupted', 'run.cancelled'])

const contextTooLarge = '本轮材料超出模型上下文容量。请缩小上下文范围、减少附件页数，或选择支持更大窗口的模型。'
const runFailureExplanations: Readonly<Record<string, string>> = {
  CONTEXT_WINDOW_EXCEEDED: contextTooLarge,
  PROBLEM_CONTEXT_TOO_LARGE: contextTooLarge,
  MODEL_CONTEXT_UNAVAILABLE: '模型上下文配置已变化。请检查窗口后再手动重试。',
  MODEL_ROUTE_UNAVAILABLE: '没有符合本轮要求的模型线路。请切换支持所需能力的模型后重试。',
  MODEL_CONNECTION_NOT_ESTABLISHED: '未能连到模型，本步请求未发送。请稍后重试。',
  MODEL_OUTCOME_UNKNOWN: '上游可能已接收本轮请求，但未返回可确认的结果。系统没有自动重发。',
  MODEL_LENGTH: '模型达到输出上限，未生成完整回复。请缩短问题或降低思考档位后重试。',
  RUN_DEADLINE_EXCEEDED: '本轮执行超时，未取得最终回复。请稍后重试。',
}

function foldEvents(
  events: readonly SessionEvent[],
  sceneCache: ReadonlyMap<string, unknown>,
  activeRunHint: string | null | undefined,
  problems: readonly SessionProblem[], problemsReady: boolean,
) {
  const bindings = problemBindings(events, problems, problemsReady)
  const messages: ChatMessage[] = []
  const cards = new Map<string, SceneCard>()
  const activeRuns = new Set<string>(mainRun(activeRunHint) ? [activeRunHint] : [])
  const plans = new Map<string, PlanProgress>()
  let checking: SessionView['checking']
  let failed = false

  for (const event of events) {
    const data = event.data
    if (event.runId && terminalRunEvents.has(event.eventType)) plans.delete(event.runId)
    switch (event.eventType) {
      case 'session.rewound': {
        // A retained user message need not retain its run's terminal event.
        activeRuns.clear()
        plans.clear()
        checking = undefined
        failed = false
        break
      }
      case 'session.forked': {
        const parentTitle = typeof data.parentTitle === 'string' ? data.parentTitle : '历史会话'
        const summary = typeof data.summary === 'string' ? data.summary : ''
        messages.push({
          id: event.eventId,
          role: 'system',
          content: `已基于《${parentTitle}》创建新对话，继承上下文摘要：\n\n${summary}`,
          createdAt: event.at,
        })
        break
      }
      case 'user.message': {
        if (event.runId) activeRuns.add(event.runId)
        failed = false
        const content = typeof data.content === 'string' ? data.content : ''
        const attIds = Array.isArray(data.attachments) ? data.attachments.filter((v): v is string => typeof v === 'string') : []
        const attachments: ProductAttachment[] = attIds.map(attId => ({
          id: attId,
          name: attId,
          mimeType: 'application/octet-stream',
          size: 0,
          url: `/physicsos/v1/attachments/${encodeURIComponent(attId)}`,
        }))
        messages.push({
          id: event.eventId,
          rewindSeq: event.seq,
          ...(event.runId ? { runId: event.runId } : {}),
          role: 'user',
          ...bindings.bind(event),
          content,
          createdAt: event.at,
          ...(attachments.length ? { attachments } : {}),
          ...(data.legacyArchive === true ? { legacyArchive: true } : {}),
        })
        break
      }
      case 'run.progress': {
        if (mainRun(event.runId)) {
          activeRuns.add(event.runId)
          if (data.stage === 'solving' && data.statusText === '正在核验' && data.superseded !== true) {
            checking = { runId: event.runId, at: Date.parse(event.at) }
          }
          const plan = data.superseded !== true ? readPlan(data.plan) : undefined
          if (plan) {
            const stage = typeof data.stage === 'string' && Object.hasOwn(stageFromCheckpoint, data.stage) ? stageFromCheckpoint[data.stage] : undefined
            const steps = plans.get(event.runId)?.steps ?? []
            const text = typeof data.statusText === 'string' ? data.statusText : ''
            plans.set(event.runId, { runId: event.runId, plan, steps: stage ? appendStage(steps, stage, text, Date.parse(event.at)) : steps })
          }
        }
        break
      }
      case 'assistant.message': {
        const jobId = typeof data.visualizationJobId === 'string' ? data.visualizationJobId : undefined
        if (event.runId) activeRuns.delete(event.runId)
        if (!jobId) failed = false
        const content = typeof data.content === 'string'
          ? data.content
          : data.code === 'KNOWLEDGE_SOURCE_CHANGED'
            ? '本条回复引用的教学资料已被撤稿或权限变更，已隐藏原内容。'
            : ''
        const finalKind = data.final_kind ?? data.evidenceStatus
        const available = readCitations(data.citations)
        const citationEvidence = readCitationEvidence(data.citationEvidence, available?.map(c => c.chunkId) ?? [], finalKind)
        const citations = available?.filter(c => citationEvidence.claimedChunkIds.includes(c.chunkId))
        const webCitations = readWebCitations(data.webCitations)
        const webFigures = readWebFigures(data.webFigures)
        const examOriginal = readExamOriginal(event)
        const toolTrace = readSteps(data.toolTrace, deltaToolEvent)
        const plan = readPlan(data.plan)
        const subagents = readSteps(data.subagents, deltaSubagentEvent)
        const artifacts = Array.isArray(data.artifacts) && data.artifacts.length ? (data.artifacts as DeltaArtifactEvent[]) : undefined
        const verification = readVerification(data.verification)
        const activeSkills = Array.isArray(data.activeSkills) && data.activeSkills.length
          ? data.activeSkills
            .filter((s): s is { id: string; name: string } => isRecord(s) && typeof s.id === 'string' && typeof s.name === 'string')
          : undefined
        const recalledMemories = readRecalledMemories(data.recalledMemories)
        const elapsedMs = typeof data.elapsedMs === 'number' && data.elapsedMs >= 0 ? data.elapsedMs : undefined
        messages.push({
          id: event.eventId,
          rewindSeq: event.seq,
          ...(event.runId ? { runId: event.runId } : {}),
          role: 'assistant',
          ...bindings.bind(event),
          ...(jobId ? { visualizationJobId: jobId } : {}),
          ...(typeof data.jobId === 'string' ? { dispatchedJobId: data.jobId } : {}),
          content,
          createdAt: event.at,
          ...(citations?.length ? { citations } : {}),
          ...(data.citationEvidence || available?.length ? { citationEvidence } : {}),
          ...(webCitations ? { webCitations } : {}),
          ...(webFigures ? { webFigures } : {}),
          ...(examOriginal ? { examOriginal: { ...examOriginal, sessionId: event.sessionId, eventId: event.eventId } } : {}),
          ...(data.examFollowupAvailable === true && examOriginal?.status !== 'unavailable' ? { examFollowupAvailable: true } : {}),
          ...(toolTrace ? { toolTrace } : {}),
          ...(plan?.length ? { plan } : {}),
          ...(subagents ? { subagents } : {}),
          ...(artifacts ? { artifacts } : {}),
          ...(!jobId && !data.jobId || data.verification ? { verification } : {}),
          ...(activeSkills?.length ? { activeSkills } : {}),
          ...(recalledMemories ? { recalledMemories } : {}),
          ...(elapsedMs !== undefined ? { elapsedMs } : {}),
          ...(typeof finalKind === 'string' ? { evidenceStatus: finalKind } : {}),
          ...(data.legacyArchive === true ? { legacyArchive: true } : {}),
        })
        break
      }
      case 'physics.question.result': {
        if (event.runId) activeRuns.delete(event.runId)
        failed = false
        const solution = isRecord(data.solution) ? data.solution : undefined
        const summaryText = typeof solution?.summary === 'string'
          ? solution.summary
          : typeof solution?.status === 'string'
            ? `物理求解状态：${solution.status}`
            : '已收到物理求解结果。'
        messages.push({
          id: event.eventId,
          ...(event.runId ? { runId: event.runId } : {}),
          role: 'assistant',
          ...bindings.bind(event),
          content: summaryText,
          verification: readVerification(data.verification),
          createdAt: event.at,
        })
        break
      }
      case 'run.failed':
      case 'run.interrupted': {
        if (event.runId) activeRuns.delete(event.runId)
        failed = true
        const code = typeof data.code === 'string' ? data.code : 'AGENT_STEP_FAILED'
        const explanation = memoryContextError(code) ?? (Object.hasOwn(runFailureExplanations, code) ? runFailureExplanations[code] : undefined)
        messages.push({
          id: event.eventId,
          role: 'system',
          ...bindings.bind(event),
          content: explanation ?? (event.eventType === 'run.interrupted'
            ? `本次运行因服务重启中断（${code}），可重新发送继续。`
            : `本次运行未完成（${code}），请重试。`),
          createdAt: event.at,
        })
        break
      }
      case 'run.cancelled': {
        if (event.runId) activeRuns.delete(event.runId)
        break
      }
    }

    const sceneRef = readSceneReference(data.scene)
    if (sceneRef) {
      const snapshot = sceneCache.get(`${sceneRef.id}:${sceneRef.revision}:${sceneRef.sha256}`)
      if (snapshot !== undefined) {
        const parsed = parsePhysicsScene(snapshot)
        if (parsed.ok) {
          const key = event.runId ? `run:${event.runId}` : `scene:${sceneRef.id}`
          const solve = isRecord(data.solve) ? data.solve : isRecord(data.solution) ? data.solution : undefined
          const cardData = {
            sceneId: sceneRef.id,
            revision: parsed.value.revision,
            title: parsed.value.metadata.title ?? '物理场景',
            domain: domainOfScene(parsed.value),
            cause: 'solved' as const,
            scene: snapshot,
            ...(solve ? { solve } : {}),
          } as PhysicsSceneCardData
          cards.set(key, { key, seq: event.seq, ...(event.runId ? { runId: event.runId } : {}), data: cardData })
        }
      }
    }
  }

  return {
    messages,
    problemHeads: bindings.heads,
    cards: [...cards.values()].sort((a, b) => a.seq - b.seq),
    activeRuns,
    planProgress: [...plans.values()].findLast(progress => activeRuns.has(progress.runId)),
    failed,
    checking: checking && activeRuns.has(checking.runId) ? checking : undefined,
  }
}

/** Python /physicsos/v1 session model with transient token deltas, durable replay, scenes and legacy archive forking. */
export class PythonSessionModel implements Observable<AgentState> {
  private state = initial()
  private readonly listeners = new Set<() => void>()
  private generation = 0
  private selectionRevision = 0
  private owner?: string
  private readonly streams = new Map<string, AbortController>()
  private readonly pendingRequests = new Map<AbortController, string | undefined>()
  private readonly admissions = new Map<string, SendAdmission>()
  private readonly sessionReads = new Map<string, AbortController>()
  private listRead?: AbortController
  private modelRead?: AbortController
  private metadataRevision = 0
  private readonly metadataChanges = new Map<string, {
    updatedAt: string
    archive?: { revision: number; archived: boolean }
    rename?: { revision: number; title: string }
    timeline?: number
  }>()
  private readonly eventMaps = new Map<string, Map<number, SessionEvent>>()
  // The delivered cursor skips retired ranges. The fence rejects old frames outside a new projection's loaded tail.
  private readonly cursors = new Map<string, number>()
  private readonly eventFences = new Map<string, number>()
  private readonly activeRunHints = new Map<string, string>()
  private readonly activeRuns = new Map<string, ReadonlySet<string>>()
  private readonly sceneCache = new Map<string, Map<string, unknown>>()
  private readonly sceneInFlight = new Map<string, AbortController>()
  private readonly problemReads = new Map<string, AbortController>()
  private searchEnabled = (() => {
    try {
      const stored = typeof localStorage !== 'undefined' ? localStorage.getItem('physicsos.chat-search-enabled') : null
      return stored !== 'false'
    } catch {
      return true
    }
  })()

  constructor(
    readonly api: PythonLearningApi,
    private readonly id: () => string = () => crypto.randomUUID(),
    readonly canAuthorVisualizations: () => boolean = () => true,
  ) {}

  getSnapshot = (): AgentState => this.state
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  getSearchEnabled = (): boolean => this.searchEnabled
  setSearchEnabled = (enabled: boolean): void => {
    this.searchEnabled = enabled
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem('physicsos.chat-search-enabled', enabled ? 'true' : 'false')
    } catch { /* ignore storage errors */ }
  }

  private publish(patch: Partial<AgentState>): void {
    this.state = { ...this.state, ...patch }
    for (const listener of [...this.listeners]) {
      try { listener() } catch (error) { console.error('PythonSessionModel observer failed', error) }
    }
  }

  private updateView(sessionId: string, update: (view: SessionView) => SessionView): void {
    const previous = this.state.views[sessionId]
    if (!previous) return
    this.publish({ views: { ...this.state.views, [sessionId]: update(previous) } })
  }

  private upsertSummary(summary: ChatSessionSummary): void {
    const previous = this.state.sessions.find(item => item.id === summary.id)
    if (previous && previous.timelineRevision > summary.timelineRevision) return
    if (previous && previous.timelineRevision === summary.timelineRevision && previous.seq > summary.seq) {
      summary = { ...summary, seq: previous.seq, status: previous.status }
    }
    this.publish({
      sessions: [...this.state.sessions.filter(item => item.id !== summary.id), summary]
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    })
  }

  private sessionSummary(sessionId: string): ChatSessionSummary | undefined {
    return this.state.sessions.find(item => item.id === sessionId) ?? this.state.views[sessionId]?.session
  }

  // Reads or unrelated patches started earlier must not undo a confirmed write.
  private preserveNewerMetadata(raw: PythonSession, revision: number): PythonSession {
    const change = this.metadataChanges.get(raw.id)
    const previous = this.sessionSummary(raw.id)
    if (raw.rewindEnabled == null && previous?.rewindEnabled !== undefined) {
      raw = { ...raw, rewindEnabled: previous.rewindEnabled }
    }
    const newerSession = previous && Date.parse(previous.updatedAt) > Date.parse(raw.updatedAt) ? previous : undefined
    const archive = change?.archive, rename = change?.rename
    const newerArchive = archive && archive.revision > revision ? archive : undefined
    const newerTitle = rename && rename.revision > revision ? rename : undefined
    if (!newerArchive && !newerTitle && !newerSession) return raw
    const confirmedAt = change && (newerArchive || newerTitle) && Date.parse(change.updatedAt) > Date.parse(raw.updatedAt)
      ? change.updatedAt : raw.updatedAt
    return { ...raw, updatedAt: newerSession && Date.parse(newerSession.updatedAt) > Date.parse(confirmedAt) ? newerSession.updatedAt : confirmedAt,
      archived: newerArchive?.archived ?? newerSession?.archived ?? raw.archived,
      title: newerTitle?.title ?? newerSession?.title ?? raw.title,
    }
  }

  private requireWritableSession(sessionId: string): SessionView {
    const view = this.state.views[sessionId]
    if (view?.session.isLegacyArchive) throw new Error(legacyReadOnly)
    if (view?.session.archived) throw new Error('对话已归档，请先恢复再继续。')
    if (this.state.archivePending.has(sessionId)) throw new Error('正在更新对话的归档状态。')
    if (!this.owner || !view || this.state.unresolvedSession === sessionId) throw new Error('对话尚未打开。')
    if (view.timelineSyncing || this.state.rewindPending.has(sessionId)) throw new Error('正在同步回退，请稍后继续。')
    return view
  }

  private controller(sessionId?: string): AbortController {
    const value = new AbortController()
    this.pendingRequests.set(value, sessionId)
    return value
  }

  private current(generation: number): boolean {
    return generation === this.generation && this.owner !== undefined
  }

  async setAccount(account: string | undefined): Promise<void> {
    if (account === this.owner) return
    this.owner = account
    ++this.generation
    for (const stream of this.streams.values()) stream.abort()
    for (const req of this.pendingRequests.keys()) req.abort()
    this.streams.clear()
    this.pendingRequests.clear()
    this.admissions.clear()
    this.listRead = undefined
    this.modelRead = undefined
    this.sessionReads.clear()
    this.metadataChanges.clear()
    this.eventMaps.clear()
    this.cursors.clear()
    this.eventFences.clear()
    this.activeRunHints.clear()
    this.activeRuns.clear()
    this.sceneCache.clear()
    this.sceneInFlight.clear()
    this.problemReads.clear()
    this.state = initial()
    this.publish({})
    if (account !== undefined) await this.refresh()
  }

  async refreshModels(): Promise<void> {
    if (this.owner === undefined) return
    this.modelRead?.abort()
    const generation = this.generation, controller = this.controller()
    const isCurrentRead = (): boolean => this.current(generation) && this.modelRead === controller
    this.modelRead = controller
    try {
      const catalog = await this.api.models(controller.signal)
      if (isCurrentRead()) this.publish({ models: catalog.models, defaultModel: catalog.defaultModel, modelsReady: true })
    } catch {
      if (isCurrentRead()) this.publish({ models: [], defaultModel: undefined, modelsReady: false })
    } finally {
      if (this.modelRead === controller) this.modelRead = undefined
      this.pendingRequests.delete(controller)
    }
  }

  async refresh(): Promise<void> {
    if (this.owner === undefined) return
    this.listRead?.abort()
    const generation = this.generation, revision = this.metadataRevision, controller = this.controller()
    this.listRead = controller
    const isCurrentRead = (): boolean => this.current(generation) && this.listRead === controller
    this.publish({ loading: true, error: undefined })
    try {
      const [sessions] = await Promise.all([
        this.api.list(controller.signal, true),
        this.refreshModels(),
      ])
      if (!isCurrentRead()) return
      const summaries = new Map<string, ChatSessionSummary>()
      for (const raw of sessions) {
        const item = this.preserveNewerMetadata(raw, revision)
        const next = toSummary(item, mainRun(item.activeRunId))
        const previous = this.sessionSummary(item.id)
        if (previous && next.timelineRevision < previous.timelineRevision) {
          summaries.set(item.id, previous)
          continue
        }
        if (this.resetTimeline(item.id, next.timelineRevision, item.seq, item.updatedAt, item)) {
          void this.loadSession(item.id).catch(() => {})
        }
        const view = this.state.views[item.id]
        const summary = view && view.session.seq > next.seq ? { ...next, seq: view.session.seq, status: view.session.status } : next
        summaries.set(item.id, summary)
      }
      for (const summary of this.state.sessions) {
        const change = this.metadataChanges.get(summary.id)
        if (!summaries.has(summary.id) && Math.max(change?.archive?.revision ?? 0, change?.rename?.revision ?? 0, change?.timeline ?? 0) > revision) {
          summaries.set(summary.id, summary)
        }
      }
      const views = { ...this.state.views }
      for (const summary of summaries.values()) {
        const view = views[summary.id]
        if (view) views[summary.id] = { ...view, session: { ...view.session, archived: summary.archived, title: summary.title, rewindEnabled: summary.rewindEnabled } }
      }
      this.publish({
        sessions: [...summaries.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
        views,
      })
      const selected = this.state.selected
      if (selected && this.state.views[selected] && !this.state.views[selected].timelineSyncing) await this.refreshProblems(selected)
    } catch (error) {
      if (isCurrentRead()) this.publish({ error: asError(error) })
    } finally {
      this.pendingRequests.delete(controller)
      if (isCurrentRead()) {
        this.listRead = undefined
        this.publish({ loading: false })
      }
    }
  }

  select(id: string | undefined): void {
    ++this.selectionRevision
    this.publish({ selected: id, unresolvedSession: undefined })
  }

  async create(input: {
    title?: string
    mode?: string
    workspaceId?: string
    model?: string
    parentSessionId?: string
  } = {}, canSelect?: () => boolean): Promise<ChatSession> {
    const generation = this.generation, selection = this.selectionRevision, controller = this.controller()
    try {
      const created = await this.api.create(
        {
          ...(input.title ? { title: input.title } : {}),
          ...(input.mode ? { mode: input.mode } : {}),
          ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
          ...(input.model ? { modelId: input.model } : {}),
          ...(input.parentSessionId ? { parentSessionId: input.parentSessionId } : {}),
        },
        controller.signal,
      )
      if (!this.current(generation)) throw new Error('账号已经切换。')
      const view = this.initView(created, [])
      if (selection !== this.selectionRevision || (canSelect && !canSelect())) throw new Error('页面已切换，未在新对话中发送。')
      this.select(created.id)
      this.startStream(created.id)
      if (created.timelineRevision !== undefined && created.rewindEnabled == null) void this.refreshRewindCapability(created.id)
      return view.session
    } finally {
      this.pendingRequests.delete(controller)
    }
  }

  async fork(sourceSessionId: string, input: { title?: string; workspaceId?: string; mode?: string } = {}): Promise<ChatSession> {
    if (this.state.views[sourceSessionId]?.timelineSyncing || this.state.rewindPending.has(sourceSessionId)) {
      throw new Error('正在同步回退，请稍后继续。')
    }
    const generation = this.generation, controller = this.controller()
    try {
      const forked = await this.api.fork(sourceSessionId, input, controller.signal)
      if (!this.current(generation)) throw new Error('账号已经切换。')
      const events = await this.catchUp(forked.id, 0, controller.signal)
      if (!this.current(generation)) throw new Error('账号已经切换。')
      const view = this.initView(forked, events)
      this.select(forked.id)
      this.startStream(forked.id)
      if (forked.timelineRevision !== undefined && forked.rewindEnabled == null) void this.refreshRewindCapability(forked.id)
      void this.refreshProblems(forked.id)
      return view.session
    } finally {
      this.pendingRequests.delete(controller)
    }
  }

  async open(sessionId: string): Promise<void> {
    if (!this.owner) throw new Error('请先登录。')
    ++this.selectionRevision
    this.publish({ selected: sessionId, unresolvedSession: sessionId, error: undefined })
    await this.loadSession(sessionId)
  }

  private async refreshRewindCapability(sessionId: string): Promise<void> {
    const generation = this.generation, controller = this.controller(sessionId)
    try {
      const raw = await this.api.open(sessionId, controller.signal)
      if (!this.current(generation) || controller.signal.aborted || !this.state.views[sessionId]) return
      const revision = raw.timelineRevision ?? 0
      if (this.resetTimeline(sessionId, revision, raw.seq, raw.updatedAt, raw)) {
        await this.loadSession(sessionId)
      } else if (raw.rewindEnabled != null && this.state.views[sessionId]?.session.timelineRevision === revision) {
        this.applySessionMetadata(sessionId, raw.updatedAt, { rewindEnabled: raw.rewindEnabled })
      }
    } catch { /* Without an explicit capability, leave rewind unavailable. */ }
    finally { this.pendingRequests.delete(controller) }
  }

  async reloadTimeline(sessionId: string): Promise<void> {
    if (!this.owner || this.state.selected !== sessionId) return
    await this.loadSession(sessionId)
  }

  prepareRewind(sessionId: string, eventId: string): SessionRewindInput {
    const view = this.assertRewindAvailable(sessionId, eventId)
    return { requestId: this.id(), eventId, expectedSeq: view.session.seq, timelineRevision: view.session.timelineRevision }
  }

  private assertRewindAvailable(sessionId: string, eventId: string): SessionView {
    const blocked = sessionRewindBlocked(this.state, sessionId)
    if (!this.owner || blocked) throw new ProductHttpError(409, 'SESSION_REWIND_BLOCKED', blocked ?? '请先登录。')
    const view = this.state.views[sessionId]!
    if (!view.session.messages.slice(0, -1).some(message => message.id === eventId && message.rewindSeq !== undefined)) {
      throw new ProductHttpError(422, 'INVALID_REWIND_TARGET', '这条消息不能作为回退位置。')
    }
    return view
  }

  async rewind(sessionId: string, input: SessionRewindInput): Promise<void> {
    const view = this.assertRewindAvailable(sessionId, input.eventId)
    if (input.timelineRevision !== view.session.timelineRevision || input.expectedSeq !== view.session.seq) throw timelineConflict()
    const generation = this.generation, controller = this.controller()
    this.publish({ rewindPending: new Set([...this.state.rewindPending, sessionId]) })
    try {
      const updated = await this.api.rewind(sessionId, input, controller.signal)
      if (!this.current(generation)) return
      if (updated.id !== sessionId || updated.seq <= input.expectedSeq || (updated.timelineRevision ?? 0) <= input.timelineRevision) {
        throw new ProductHttpError(502, 'INVALID_RESPONSE', '回退响应不匹配。')
      }
      if (this.resetTimeline(sessionId, updated.timelineRevision!, updated.seq, updated.updatedAt, updated)) {
        await this.loadSession(sessionId).catch(() => {})
      }
    } catch (error) {
      if (!this.current(generation)) return
      if ((this.sessionSummary(sessionId)?.timelineRevision ?? 0) > input.timelineRevision) return
      if (error instanceof ProductHttpError && error.code === 'SESSION_REWIND_UNAVAILABLE') {
        void this.refreshRewindCapability(sessionId)
      }
      const shouldCheck = !(error instanceof ProductHttpError) || error.status >= 500 || error.code === 'SESSION_TIMELINE_CHANGED'
      // Read back on conflict/ambiguous delivery; never replay a destructive request automatically.
      if (shouldCheck) await this.reconcileTimeline(sessionId)
      if (this.current(generation) && (this.sessionSummary(sessionId)?.timelineRevision ?? 0) === input.timelineRevision) throw error
    } finally {
      this.pendingRequests.delete(controller)
      if (this.current(generation)) {
        const rewindPending = new Set(this.state.rewindPending)
        rewindPending.delete(sessionId)
        this.publish({ rewindPending })
      }
    }
  }

  private invalidateTimeline(sessionId: string, keep?: AbortController): void {
    const stream = this.streams.get(sessionId)
    this.streams.delete(sessionId)
    stream?.abort()
    for (const [controller, scopedSession] of this.pendingRequests) {
      if (scopedSession === sessionId && controller !== keep) controller.abort()
    }
    this.admissions.delete(sessionId)
    this.removeSavedAdmission(sessionId)
    this.eventMaps.delete(sessionId)
    this.cursors.delete(sessionId)
    this.eventFences.delete(sessionId)
    this.activeRuns.delete(sessionId)
    this.activeRunHints.delete(sessionId)
    this.sceneCache.delete(sessionId)
    try { sessionStorage.removeItem(this.choiceKey(sessionId)) } catch { /* Storage unavailable. */ }
  }

  private resetTimeline(sessionId: string, revision: number, seq: number, at: string, raw?: PythonSession, keep?: AbortController): boolean {
    const previous = this.state.views[sessionId]
    if (!previous || revision <= previous.session.timelineRevision) return false
    this.invalidateTimeline(sessionId, keep)
    const { messages: _messages, live: _live, ...metadata } = previous.session
    const summary = { ...metadata, ...(raw ? toSummary(this.preserveNewerMetadata(raw, this.metadataRevision), mainRun(raw.activeRunId)) : {}),
      timelineRevision: revision, seq: Math.max(seq, metadata.seq), updatedAt: Date.parse(at) > Date.parse(metadata.updatedAt) ? at : metadata.updatedAt }
    const view: SessionView = {
      session: { ...summary, messages: [] }, events: [], cards: [], problems: [], problemsReady: false, problemHeads: new Map(),
      visualizationJobs: [], connection: 'connecting', pending: [], historyLoading: false, historyHasMore: false, timelineSyncing: true,
    }
    this.metadataChanges.set(sessionId, { ...this.metadataChanges.get(sessionId), updatedAt: summary.updatedAt, timeline: ++this.metadataRevision })
    this.publish({
      views: { ...this.state.views, [sessionId]: view },
      sessions: [...this.state.sessions.filter(item => item.id !== sessionId), summary].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    })
    return true
  }

  private async reconcileTimeline(sessionId: string): Promise<void> {
    this.updateView(sessionId, view => ({ ...view, timelineSyncing: true, timelineError: undefined }))
    await this.loadSession(sessionId).catch(() => {})
  }

  private async loadSession(sessionId: string, minimumRevision = 0): Promise<void> {
    const generation = this.generation, revision = this.metadataRevision, controller = this.controller(sessionId)
    this.sessionReads.get(sessionId)?.abort()
    this.sessionReads.set(sessionId, controller)
    const isCurrentRead = (): boolean => this.current(generation) && !controller.signal.aborted
    try {
      const summary = await this.api.open(sessionId, controller.signal)
      if (!isCurrentRead()) return
      const activeRevision = summary.timelineRevision ?? 0
      if (activeRevision < Math.max(minimumRevision, this.sessionSummary(sessionId)?.timelineRevision ?? 0)) throw timelineConflict()
      this.resetTimeline(sessionId, activeRevision, summary.seq, summary.updatedAt, summary, controller)
      const existingCursor = this.cursors.get(sessionId)
      const tailOnly = existingCursor === undefined && (activeRevision > 0 || summary.seq > HISTORY_PAGE_SIZE)
      const events = tailOnly
        ? await this.api.historyBefore(sessionId, summary.seq + 1, controller.signal)
        : await this.catchUp(sessionId, existingCursor ?? 0, controller.signal, activeRevision)
      if (!isCurrentRead()) return
      const reset = events.filter(event => (readSessionRewind(event)?.timelineRevision ?? 0) > activeRevision).at(-1)
      if (reset) {
        const { timelineRevision } = readSessionRewind(reset)!
        this.resetTimeline(sessionId, timelineRevision, reset.seq, reset.at)
        return this.loadSession(sessionId, timelineRevision)
      }
      // A rewind can commit between the detail and the bounded tail read.
      if (tailOnly && (events.at(-1)?.seq ?? 0) < summary.seq) throw timelineConflict()
      const syncing = this.state.views[sessionId]?.timelineSyncing
      this.initView(this.preserveNewerMetadata(summary, revision), events, tailOnly)
      if (this.state.unresolvedSession === sessionId) this.publish({ unresolvedSession: undefined })
      if (!summary.isLegacyArchive) {
        if (!syncing) this.startStream(sessionId)
        await Promise.all([this.refreshVisualizationJobs(sessionId), this.refreshProblems(sessionId)])
      }
      if (syncing && isCurrentRead()) {
        this.updateView(sessionId, view => ({ ...view, timelineSyncing: false, timelineError: undefined }))
        if (!summary.isLegacyArchive) this.startStream(sessionId)
      }
    } catch (error) {
      if (isCurrentRead()) {
        if (this.state.views[sessionId]?.timelineSyncing) {
          this.updateView(sessionId, view => ({ ...view, timelineError: '暂未同步到最新记录，请重新加载。' }))
        }
        if (this.state.unresolvedSession === sessionId) this.publish({ error: asError(error) })
        throw error
      }
    } finally {
      if (this.sessionReads.get(sessionId) === controller) this.sessionReads.delete(sessionId)
      this.pendingRequests.delete(controller)
    }
  }

  private async catchUp(sessionId: string, startCursor: number, signal: AbortSignal,
    timelineRevision = this.state.views[sessionId]?.session.timelineRevision ?? 0): Promise<SessionEvent[]> {
    let cursor = startCursor
    const collected: SessionEvent[] = []
    while (!signal.aborted) {
      const page = await this.api.history(sessionId, cursor, signal)
      if (page.length === 0) break
      collected.push(...page)
      if (page.some(event => (readSessionRewind(event)?.timelineRevision ?? 0) > timelineRevision)) break
      cursor = page[page.length - 1]!.seq
      if (page.length < HISTORY_PAGE_SIZE) break
    }
    return collected
  }

  private advanceCursor(sessionId: string, seq: number): void {
    this.cursors.set(sessionId, Math.max(this.cursors.get(sessionId) ?? 0, seq))
  }

  private hydrateScenes(sessionId: string, events: readonly SessionEvent[], generation: number): void {
    const cache = this.sceneCache.get(sessionId) ?? new Map<string, unknown>()
    this.sceneCache.set(sessionId, cache)
    for (const event of events) {
      const ref = readSceneReference(event.data.scene)
      if (!ref) continue
      const cacheKey = `${ref.id}:${ref.revision}:${ref.sha256}`
      const scopedKey = `${sessionId}/${cacheKey}`
      const inFlight = this.sceneInFlight.get(scopedKey)
      if (cache.has(cacheKey) || (inFlight && !inFlight.signal.aborted)) continue
      const controller = this.controller(sessionId)
      this.sceneInFlight.set(scopedKey, controller)
      void this.api.scene(sessionId, ref, controller.signal).then(snapshot => {
        if (!this.current(generation) || controller.signal.aborted) return
        cache.set(cacheKey, snapshot)
        this.rebuildView(sessionId)
      }).catch(() => {}).finally(() => {
        if (this.sceneInFlight.get(scopedKey) === controller) this.sceneInFlight.delete(scopedKey)
        this.pendingRequests.delete(controller)
      })
    }
  }

  private initView(raw: PythonSession, incomingEvents: readonly SessionEvent[], tailOnly = false): SessionView {
    const map = this.eventMaps.get(raw.id) ?? new Map<number, SessionEvent>()
    const initialPage = !this.eventMaps.has(raw.id)
    this.eventMaps.set(raw.id, map)
    for (const ev of incomingEvents) if (ev.sessionId === raw.id) mergeEvent(map, ev, true)
    const events = [...map.values()].sort((a, b) => a.seq - b.seq)
    const deliveredSeq = events.at(-1)?.seq ?? 0
    this.advanceCursor(raw.id, deliveredSeq)
    if (initialPage && (raw.timelineRevision ?? 0) > 0) this.eventFences.set(raw.id, deliveredSeq)
    if (raw.activeRunId) this.activeRunHints.set(raw.id, raw.activeRunId)
    else this.activeRunHints.delete(raw.id)
    const previous = this.state.views[raw.id]
    const problems = previous?.problems ?? [], problemsReady = previous?.problemsReady ?? false
    const folded = foldEvents(events, this.sceneCache.get(raw.id) ?? new Map(), raw.activeRunId, problems, problemsReady)
    this.activeRuns.set(raw.id, folded.activeRuns)
    const summary = { ...toSummary(raw, folded.activeRuns.size > 0, folded.failed), seq: Math.max(raw.seq, deliveredSeq, previous?.session.seq ?? 0) }
    const historyHasMore = initialPage ? tailOnly && incomingEvents.length >= HISTORY_PAGE_SIZE && (events[0]?.seq ?? 1) > 1 : previous?.historyHasMore ?? false
    const admittedRequests = new Set(
      events
        .filter(ev => ev.eventType === 'user.message' && typeof ev.data.request_id === 'string')
        .map(ev => String(ev.data.request_id)),
    )
    const choice = previous ? previous.problemChoice : this.restoreChoice(raw.id, summary.timelineRevision)
    const restored = !previous && !summary.archived && !summary.isLegacyArchive
      ? this.restoreAdmission(raw.id, summary.timelineRevision, choice) : undefined
    const view: SessionView = {
      session: {
        ...summary,
        messages: folded.messages,
        ...(previous?.session.live && folded.activeRuns.has(previous.session.live.runId) ? { live: previous.session.live } : {}),
      },
      events,
      cards: folded.cards,
      problems, problemsReady, problemHeads: folded.problemHeads,
      problemChoice: choice,
      problemSyncError: previous?.problemSyncError,
      visualizationJobs: this.canAuthorVisualizations() ? mergeJobs(previous?.visualizationJobs ?? [], eventJobs(events, raw.id)) : [],
      checking: folded.checking,
      planProgress: folded.planProgress,
      connection: raw.isLegacyArchive ? 'closed' : (previous?.connection ?? 'connecting'),
      pending: previous?.pending.filter(item => !admittedRequests.has(item.requestId))
        ?? (restored && !admittedRequests.has(restored.input.requestId)
          ? [{ requestId: restored.input.requestId, content: restored.input.content, uncertain: true }] : []),
      timelineSyncing: previous?.timelineSyncing,
      historyLoading: previous?.historyLoading ?? false,
      historyHasMore,
      ...(historyHasMore && events[0] ? { historyBefore: events[0].seq } : {}),
    }
    this.publish({ views: { ...this.state.views, [raw.id]: view } })
    this.upsertSummary(summary)
    this.observeAdmission(raw.id, incomingEvents)
    this.hydrateScenes(raw.id, incomingEvents, this.generation)
    return view
  }

  private rebuildView(sessionId: string, incoming: readonly SessionEvent[] = [], ledger?: Pick<SessionView, 'problems' | 'problemsReady' | 'problemSyncError'>): void {
    const previous = this.state.views[sessionId]
    const map = this.eventMaps.get(sessionId)
    if (!previous || !map) return
    const events = [...map.values()].sort((a, b) => a.seq - b.seq)
    const folded = foldEvents(events, this.sceneCache.get(sessionId) ?? new Map(), this.activeRunHints.get(sessionId), ledger?.problems ?? previous.problems, ledger?.problemsReady ?? previous.problemsReady)
    this.activeRuns.set(sessionId, folded.activeRuns)
    const latest = events.at(-1)
    const { live, ...session } = previous.session
    const nextSession: ChatSession = {
      ...session,
      seq: Math.max(previous.session.seq, latest?.seq ?? 0),
      updatedAt: latest && Date.parse(latest.at) > Date.parse(session.updatedAt) ? latest.at : session.updatedAt,
      status: folded.activeRuns.size ? 'running' : folded.failed ? 'failed' : 'idle',
      messages: folded.messages,
      ...(live && folded.activeRuns.has(live.runId) ? { live } : {}),
    }
    const admittedRequests = new Set(
      events
        .filter(ev => ev.eventType === 'user.message' && typeof ev.data.request_id === 'string')
        .map(ev => String(ev.data.request_id)),
    )
    const nextView: SessionView = {
      ...previous,
      session: nextSession,
      events,
      cards: folded.cards,
      ...ledger, problemHeads: folded.problemHeads,
      visualizationJobs: this.canAuthorVisualizations() ? mergeJobs(previous.visualizationJobs, eventJobs(incoming, sessionId)) : [],
      checking: folded.checking,
      planProgress: folded.planProgress,
      pending: previous.pending.filter(item => !admittedRequests.has(item.requestId)),
    }
    this.publish({ views: { ...this.state.views, [sessionId]: nextView } })
    this.upsertSummary(nextSession)
    this.observeAdmission(sessionId, incoming)
  }

  acceptEvent = (event: SessionEvent): void => {
    const previous = this.state.views[event.sessionId]
    if (!this.owner || !previous) return
    if (event.eventType === 'session.rewound') {
      const reset = readSessionRewind(event)
      if (reset && this.resetTimeline(event.sessionId, reset.timelineRevision, event.seq, event.at)) {
        void this.loadSession(event.sessionId).catch(() => {})
      }
      return
    }
    const map = this.eventMaps.get(event.sessionId)
    if (!map || (!map.has(event.seq) && event.seq <= (this.eventFences.get(event.sessionId) ?? 0))) return
    if (!mergeEvent(map, event)) return
    this.advanceCursor(event.sessionId, event.seq)
    this.rebuildView(event.sessionId, [event])
    if (event.eventType === 'run.failed' && (event.data.code === 'MODEL_CONTEXT_UNAVAILABLE' || event.data.code === 'CONTEXT_WINDOW_EXCEEDED')) {
      void this.refreshModels()
    }
    this.hydrateScenes(event.sessionId, [event], this.generation)
    const ref = readProblemRef(event.data.problemRef), head = ref && previous.problemHeads.get(ref.problemId)
    if (ref && (!head || ref.revision > head.revision)) void this.refreshProblems(event.sessionId)
  }

  acceptDelta = (delta: DeltaEvent): void => {
    if (!mainRun(delta.runId)) return
    this.updateView(delta.sessionId, view => {
      const active = this.activeRuns.get(delta.sessionId)?.has(delta.runId)
      // A buffered delta cannot reopen a settled or rewound run.
      if (view.timelineSyncing || (!active && (view.session.timelineRevision > 0
        || view.events.some(event => event.runId === delta.runId && terminalRunEvents.has(event.eventType))))) return view
      const live = view.session.live
      const sameRun = live?.runId === delta.runId
      if (sameRun && delta.revision <= live.revision) return view
      const now = Date.now()
      const prevStage = sameRun ? live.stage : undefined
      const inferredStage = delta.stage
        ?? (delta.content ? 'writing' : delta.reasoning ? 'thinking' : prevStage ?? 'connecting')
      const nextStatusText = delta.statusText
        ?? (inferredStage !== prevStage ? undefined : sameRun ? live.statusText : undefined)
      const prevSteps = sameRun ? live.steps : []
      const nextSteps = delta.stage || delta.statusText || inferredStage !== prevStage
        ? appendStage(prevSteps, inferredStage, nextStatusText ?? '', now) : prevSteps
      const prevTools = sameRun ? live.tools : []
      let nextTools = prevTools
      if (delta.tool) {
        const incoming = delta.tool
        const existingIdx = prevTools.findIndex(
          item => item.name === incoming.name && item.status === 'running',
        )
        if (existingIdx >= 0 && incoming.status !== 'running') {
          nextTools = prevTools.map((item, idx) => idx === existingIdx ? { ...item, ...incoming, detail: incoming.detail ?? item.detail } : item)
        } else {
          nextTools = [...prevTools.slice(-11), incoming]
        }
      }
      const baseContent = delta.resetContent ? '' : (sameRun ? live.content : '')
      const nextPlan = delta.plan ?? (sameRun ? live.plan : undefined)
      const prevSubagents = sameRun ? (live.subagents ?? []) : []
      let nextSubagents = prevSubagents
      if (delta.subagent) {
        const sub = delta.subagent
        const idx = prevSubagents.findIndex(item => item.status === 'running' && (sub.id && item.id ? sub.id === item.id : item.role === sub.role))
        nextSubagents = idx >= 0 && sub.status !== 'running'
          ? prevSubagents.map((item, i) => (i === idx ? sub : item))
          : [...prevSubagents.slice(-11), sub]
      }
      const prevArtifacts = sameRun ? (live.artifacts ?? []) : []
      const nextArtifacts = delta.artifact
        ? [...prevArtifacts.filter(a => a.id !== delta.artifact!.id), delta.artifact]
        : prevArtifacts
      const prevSpans = sameRun ? (live.traceSpans ?? []) : []
      const nextSpans = delta.traceSpan
        ? [...prevSpans.slice(-39), delta.traceSpan]
        : prevSpans
      const nextLive: LiveReply = {
        runId: delta.runId,
        revision: delta.revision,
        content: baseContent + (delta.content ?? ''),
        reasoning: (sameRun ? live.reasoning : '') + (delta.reasoning ?? ''),
        startedAt: sameRun ? live.startedAt : now,
        stage: inferredStage,
        ...(nextStatusText ? { statusText: nextStatusText } : {}),
        steps: nextSteps,
        tools: nextTools,
        plan: nextPlan,
        subagents: nextSubagents,
        artifacts: nextArtifacts,
        traceSpans: nextSpans,
      }
      return {
        ...view,
        session: {
          ...view.session,
          status: 'running',
          live: nextLive,
        },
      }
    })
  }

  private startStream(sessionId: string): void {
    if (this.streams.has(sessionId)) return
    const controller = new AbortController(), generation = this.generation
    this.streams.set(sessionId, controller)
    void (async () => {
      let attempt = 0
      while (!controller.signal.aborted && this.current(generation)) {
        this.updateView(sessionId, view => ({ ...view, connection: attempt === 0 ? 'connecting' : 'reconnecting' }))
        try {
          if (attempt > 0) {
            const missed = await this.catchUp(sessionId, this.cursors.get(sessionId) ?? 0, controller.signal)
            if (!this.current(generation) || controller.signal.aborted) break
            const reset = missed.filter(ev => (readSessionRewind(ev)?.timelineRevision ?? 0) > (this.state.views[sessionId]?.session.timelineRevision ?? 0)).at(-1)
            if (reset) this.acceptEvent(reset)
            if (controller.signal.aborted) break
            for (const ev of missed) this.acceptEvent(ev)
            void this.refreshVisualizationJobs(sessionId)
            void this.refreshProblems(sessionId)
          }
          await this.api.follow(
            sessionId,
            this.cursors.get(sessionId) ?? 0,
            controller.signal,
            event => {
              if (!this.current(generation) || controller.signal.aborted) return
              attempt = 0
              this.acceptEvent(event)
              if (!controller.signal.aborted) this.updateView(sessionId, view => ({ ...view, connection: 'live', error: undefined }))
            },
            () => {
              if (!this.current(generation) || controller.signal.aborted) return
              attempt = 0
              this.updateView(sessionId, view => ({ ...view, connection: 'live', error: undefined }))
            },
            delta => {
              if (!this.current(generation) || controller.signal.aborted) return
              this.acceptDelta(delta)
            },
          )
        } catch (error) {
          if (controller.signal.aborted || !this.current(generation)) break
          this.updateView(sessionId, view => ({ ...view, connection: 'reconnecting', error: asError(error) }))
          if (error instanceof ProductHttpError && [401, 403, 404].includes(error.status)) break
        }
        if (controller.signal.aborted || !this.current(generation)) break
        attempt += 1
        await new Promise<void>(resolve => {
          const done = (): void => {
            clearTimeout(timer)
            controller.signal.removeEventListener('abort', done)
            resolve()
          }
          const timer = setTimeout(done, Math.min(20_000, 750 * 2 ** Math.min(attempt, 5)))
          controller.signal.addEventListener('abort', done, { once: true })
        })
      }
      if (this.streams.get(sessionId) === controller) {
        this.streams.delete(sessionId)
        if (this.current(generation)) this.updateView(sessionId, view => ({ ...view, connection: 'closed' }))
      }
    })()
  }

  private choiceKey(sessionId: string): string { return `physicsos.problem-choice.${JSON.stringify([this.owner, sessionId])}` }

  private restoreChoice(sessionId: string, timelineRevision: number): ProblemChoice | undefined {
    try {
      const value: unknown = JSON.parse(sessionStorage.getItem(this.choiceKey(sessionId)) ?? 'null')
      if (!isRecord(value) || (value.timelineRevision ?? 0) !== timelineRevision) return undefined
      if (value.new === true) return { new: true }
      return readProblemRef(value)
    } catch { return undefined }
  }

  chooseProblem(sessionId: string, choice?: ProblemChoice): void {
    const view = this.state.views[sessionId]
    if (!this.owner || this.state.selected !== sessionId || !view || view.session.isLegacyArchive || view.session.archived
      || this.state.unresolvedSession === sessionId || this.state.archivePending.has(sessionId) || view.timelineSyncing || this.state.rewindPending.has(sessionId)) return
    // Store only the unsent reference, not the stem, image text or the last active problem.
    try {
      if (choice) sessionStorage.setItem(this.choiceKey(sessionId), JSON.stringify({ ...choice, timelineRevision: view.session.timelineRevision }))
      else sessionStorage.removeItem(this.choiceKey(sessionId))
    } catch { /* Session storage may be disabled. */ }
    this.updateView(sessionId, view => ({ ...view, problemChoice: choice }))
  }

  async refreshProblems(sessionId: string): Promise<void> {
    const view = this.state.views[sessionId]
    if (!this.owner || !view || view.session.isLegacyArchive || !this.eventMaps.has(sessionId)) return
    const generation = this.generation, controller = this.controller(sessionId)
    this.problemReads.get(sessionId)?.abort()
    this.problemReads.set(sessionId, controller)
    try {
      const items = await this.api.problems(sessionId, controller.signal)
      if (!this.current(generation) || controller.signal.aborted || !this.state.views[sessionId]) return
      const known = new Map(this.state.views[sessionId]!.problems.map(item => [item.problemId, item]))
      const problems = items.map(item => { const old = known.get(item.problemId); return old && old.revision > item.revision ? old : item })
      this.rebuildView(sessionId, [], { problems, problemsReady: true, problemSyncError: undefined })
    } catch (error) {
      if (this.current(generation) && !controller.signal.aborted) {
        const inaccessible = error instanceof ProductHttpError && [401, 403, 404].includes(error.status)
        this.rebuildView(sessionId, [], { problems: inaccessible ? [] : this.state.views[sessionId]?.problems ?? [], problemsReady: false, problemSyncError: problemError(error) })
      }
    } finally {
      if (this.problemReads.get(sessionId) === controller) this.problemReads.delete(sessionId)
      this.pendingRequests.delete(controller)
    }
  }

  private activeProblemView(sessionId: string): SessionView {
    const view = this.state.views[sessionId]
    if (!this.owner || this.state.selected !== sessionId || !view || view.session.isLegacyArchive || view.timelineSyncing) {
      throw new ProductHttpError(404, 'UNAVAILABLE', '请先打开原题所在的会话。')
    }
    return view
  }

  async loadProblem(sessionId: string, problemId: string, version?: number, signal?: AbortSignal): Promise<ProblemContext> {
    this.activeProblemView(sessionId)
    const generation = this.generation, controller = this.controller(sessionId)
    try {
      const scoped = anySignal([controller.signal, signal])
      const item = await this.api.problem(sessionId, problemId, version, scoped)
      throwIfAborted(scoped)
      if (!this.current(generation)) throw new Error('账号已经切换。')
      this.activeProblemView(sessionId)
      return item
    } finally { this.pendingRequests.delete(controller) }
  }

  async correctProblem(sessionId: string, problemId: string, patch: Omit<ProblemCorrection, 'requestId'>, requestId = this.id()): Promise<ProblemContext> {
    this.activeProblemView(sessionId)
    this.requireWritableSession(sessionId)
    const generation = this.generation, controller = this.controller(sessionId)
    try {
      const item = await this.api.reviseProblem(sessionId, problemId, { ...patch, requestId }, controller.signal)
      if (!this.current(generation)) throw new Error('账号已经切换。')
      if (controller.signal.aborted) throw timelineConflict()
      const view = this.activeProblemView(sessionId)
      const old = view.problems.find(p => p.problemId === problemId)
      if (!item.stale && (!old || item.revision >= old.revision)) {
        const { sessionId: sid, title, revision, digest, active, sourceRefs } = item
        const summary = { sessionId: sid, problemId, title, revision, digest, active, sourceRefs }
        this.rebuildView(sessionId, [], { problems: [...view.problems.filter(p => p.problemId !== problemId), summary], problemsReady: view.problemsReady, problemSyncError: view.problemSyncError })
      }
      return item
    } finally { this.pendingRequests.delete(controller) }
  }

  async recalculateProblem(sessionId: string, problemId: string, options?: {
    readonly memoryMode?: MemoryMode
    readonly contextWindowTokens?: number
    readonly contextModelId?: string
  }): Promise<void> {
    this.requireWritableSession(sessionId)
    const generation = this.generation
    const item = await this.loadProblem(sessionId, problemId)
    if (!this.current(generation)) throw new Error('账号已经切换。')
    const head = this.activeProblemView(sessionId).problemHeads.get(problemId)
    if (item.stale || (head && head.revision > item.revision)) throw new ProductHttpError(409, 'PROBLEM_REVISION_CONFLICT', '原题已更新，请刷新后重算。')
    // Do not replay an old prompt/attachment or change the composer's independent selection.
    await this.send('请按这道题当前版本的原题条件重新求解并核验结果。', [], false, { ...options, problemRef: { problemId, revision: item.revision } })
  }

  async send(
    content: string,
    attachments: readonly ProductAttachment[] = [],
    interrupt = false,
    contextOptions?: {
      readonly contextScope?: ContextScope
      readonly memoryMode?: MemoryMode
      readonly contextWindowTokens?: number
      readonly contextModelId?: string
      readonly contextItems?: readonly ContextItemInput[]
      readonly autonomyMode?: AutonomyMode
      readonly reasoningEffort?: ReasoningEffort
      readonly slashCommand?: string
      readonly activeSkillIds?: readonly string[]
      readonly projectId?: string
      readonly problemRef?: ProblemChoice
      readonly examSourceEventId?: string
    },
  ): Promise<void> {
    const examSourceEventId = contextOptions?.examSourceEventId
    const files = examSourceEventId ? [] : attachments
    if (!content.trim() && files.length === 0) throw new Error('请输入问题或添加附件。')
    const generation = this.generation
    if (examSourceEventId && !this.state.selected) throw new Error('题源已不在当前对话中。')
    const sessionId = this.state.selected ?? (await this.create()).id
    if (!this.current(generation)) throw new Error('账号已经切换。')
    if (this.state.selected !== sessionId) throw new Error('对话已经切换。')
    const view = this.requireWritableSession(sessionId)
    if (this.admissions.has(sessionId)) throw new Error('请先确认上一条消息是否送达。')
    if (examSourceEventId) {
      if (!view.session.messages.some(message => message.id === examSourceEventId && canContinueExamFrom(message))) {
        throw new Error('题源已不在当前对话中。')
      }
      // Source-bound turns inherit model settings, never the composer's private context.
      contextOptions = {
        reasoningEffort: contextOptions?.reasoningEffort,
        contextWindowTokens: contextOptions?.contextWindowTokens,
        contextModelId: contextOptions?.contextModelId,
      }
    }
    const choice = examSourceEventId ? undefined : contextOptions?.problemRef ?? view.problemChoice
    const problemRef = choice && ('new' in choice ? { new: true } as const : { problemId: choice.problemId, revision: choice.revision })
    const window = contextOptions?.contextWindowTokens
    const modelId = view.session.model ?? this.state.defaultModel
    if (window !== undefined) {
      const cap = this.state.models.find(model => model.id === modelId)?.contextWindowTokens
      const missing = !modelId || modelId !== contextOptions?.contextModelId || cap === undefined
      if (missing || !Number.isSafeInteger(window) || window < 8_192 || window > cap) {
        void this.refreshModels()
        throw missing
          ? new ProductHttpError(422, 'MODEL_CONTEXT_UNAVAILABLE', '模型上下文配置已变化，请重新选择。')
          : new ProductHttpError(422, 'CONTEXT_WINDOW_EXCEEDED', '所选窗口超过当前模型上限，请重新选择。')
      }
    }
    const input: RunInput = {
      requestId: this.id(), sessionId,
      ...(view.session.timelineRevision > 0 ? { timelineRevision: view.session.timelineRevision } : {}),
      content: content.trim() || '请分析我上传的附件内容。',
      mode: toMode(view.session.mode),
      ...(problemRef ? { problemRef } : {}),
      ...(examSourceEventId ? { examSourceEventId } : {}),
      ...(files.length ? { attachments: files.map(a => a.id) } : {}),
      ...(interrupt ? { interrupt: true } : {}),
      ...(window === undefined ? (view.session.model ? { modelId: view.session.model } : {}) : { modelId, contextWindowTokens: window }),
      ...(this.searchEnabled && !examSourceEventId ? { searchEnabled: true } : {}),
      ...(contextOptions?.contextScope ? { contextScope: contextOptions.contextScope } : {}),
      ...(contextOptions?.memoryMode ? { memoryMode: contextOptions.memoryMode } : {}),
      ...(contextOptions?.contextItems?.length ? { contextItems: contextOptions.contextItems.map(item => ({ ...item })) } : {}),
      ...(contextOptions?.autonomyMode ? { autonomyMode: contextOptions.autonomyMode } : {}),
      ...(contextOptions?.reasoningEffort ? { reasoningEffort: contextOptions.reasoningEffort } : {}),
      ...(contextOptions?.slashCommand ? { slashCommand: contextOptions.slashCommand } : {}),
      ...(contextOptions?.activeSkillIds?.length ? { activeSkillIds: [...contextOptions.activeSkillIds] } : {}),
      ...(contextOptions?.projectId ? { projectId: contextOptions.projectId } : {}),
    }
    const entry: SendAdmission = {
      input, generation, timelineRevision: view.session.timelineRevision, after: view.session.seq,
      choice: contextOptions?.problemRef ? undefined : choice,
    }
    this.admissions.set(sessionId, entry)
    try { sessionStorage.setItem(this.admissionKey(sessionId), JSON.stringify({ after: entry.after, input })) }
    catch { /* Sending still works without tab storage. */ }
    this.updateView(sessionId, v => ({ ...v, pending: [...v.pending, { requestId: input.requestId, content: input.content }], error: undefined }))
    await this.dispatchAdmission(entry, false)
  }

  async retryPendingSend(sessionId: string, requestId: string): Promise<void> {
    const entry = this.admissions.get(sessionId)
    if (this.state.selected !== sessionId || !entry || entry.input.requestId !== requestId || entry.confirm) return
    this.requireWritableSession(sessionId)
    await this.dispatchAdmission(entry, true)
  }

  private finishAdmission(entry: SendAdmission): void {
    const { sessionId } = entry.input
    if (this.admissions.get(sessionId) !== entry) return
    this.admissions.delete(sessionId)
    this.removeSavedAdmission(sessionId)
    if (entry.choice && this.state.views[sessionId]?.problemChoice === entry.choice) this.clearSentChoice(sessionId)
  }

  private observeAdmission(sessionId: string, incoming: readonly SessionEvent[]): void {
    const entry = this.admissions.get(sessionId)
    if (!entry || this.state.views[sessionId]?.session.timelineRevision !== entry.timelineRevision) return
    const committed = incoming.some(event => event.sessionId === sessionId && event.seq > entry.after
      && event.eventType === 'user.message' && mainRun(event.runId) && event.data.request_id === entry.input.requestId)
    if (!committed) return
    if (entry.confirm) entry.confirm()
    else this.finishAdmission(entry)
  }

  private admissionKey(sessionId: string): string {
    return `physicsos.pending-send.${JSON.stringify([this.owner, sessionId])}`
  }

  private removeSavedAdmission(sessionId: string): void {
    try { sessionStorage.removeItem(this.admissionKey(sessionId)) } catch { /* Storage unavailable. */ }
  }

  private restoreAdmission(sessionId: string, timelineRevision: number, choice?: ProblemChoice): SendAdmission | undefined {
    try {
      const stored = readSavedAdmission(JSON.parse(sessionStorage.getItem(this.admissionKey(sessionId)) ?? 'null'))
      if (!stored || stored.input.sessionId !== sessionId || (stored.input.timelineRevision ?? 0) !== timelineRevision) {
        this.removeSavedAdmission(sessionId)
        return
      }
      const ref = stored.input.problemRef
      const matchesChoice = choice && ref && ('new' in choice
        ? 'new' in ref : 'problemId' in ref && ref.problemId === choice.problemId && ref.revision === choice.revision)
      const entry: SendAdmission = { ...stored, generation: this.generation, timelineRevision, choice: matchesChoice ? choice : undefined }
      this.admissions.set(sessionId, entry)
      return entry
    } catch { this.removeSavedAdmission(sessionId) }
  }

  private async dispatchAdmission(entry: SendAdmission, retry: boolean): Promise<void> {
    const { sessionId, requestId } = entry.input
    const controller = this.controller(sessionId)
    const requireCurrentTimeline = (): void => {
      if (!this.current(entry.generation)) throw new Error('账号已经切换。')
      if (controller.signal.aborted || this.state.views[sessionId]?.session.timelineRevision !== entry.timelineRevision) throw timelineConflict()
    }
    const isMatching = (value?: RunReceipt): value is RunReceipt => value?.sessionId === sessionId && value.requestId === requestId
    const lookup = async (): Promise<RunReceipt | undefined> => {
      try {
        const value = await this.api.receipt(sessionId, requestId, anySignal([controller.signal, timeoutSignal(4_000)]))
        if (isMatching(value)) return value
      } catch { /* Even a receipt 404 can precede a commit. */ }
    }
    let rejectOnAbort!: () => void
    const committed = new Promise<undefined>((resolve, reject) => {
      entry.confirm = () => resolve(undefined)
      rejectOnAbort = () => {
        try { requireCurrentTimeline() } catch (reason) { reject(reason) }
      }
    })
    controller.signal.addEventListener('abort', rejectOnAbort, { once: true })
    const request = async (): Promise<RunReceipt> => {
      const recovered = retry ? await lookup() : undefined
      requireCurrentTimeline()
      if (recovered) return recovered
      try {
        const value = await this.api.enqueue(entry.input, controller.signal)
        if (isMatching(value)) return value
      } catch (reason) {
        requireCurrentTimeline()
        if (reason instanceof ProductHttpError && (reason.code === 'SESSION_TIMELINE_CHANGED'
          || (!retry && [400, 401, 403, 404, 405, 409, 410, 413, 415, 422, 429].includes(reason.status)))) throw reason
      }
      const value = await lookup()
      requireCurrentTimeline()
      if (value) return value
      throw new UnconfirmedSend()
    }
    try {
      const receipt = await Promise.race([committed, request()])
      requireCurrentTimeline()
      this.finishAdmission(entry)
      this.updateView(sessionId, v => ({ ...v, pending: v.pending.map(item => item.requestId === requestId
        ? { ...item, queued: receipt?.queued, uncertain: undefined } : item) }))
      if (receipt && (this.state.views[sessionId]?.connection !== 'live'
        || ['completed', 'cancelled', 'failed', 'interrupted'].includes(receipt.status))) {
        void this.loadSession(sessionId).catch(() => {})
      }
    } catch (error) {
      requireCurrentTimeline()
      if (error instanceof UnconfirmedSend) {
        this.updateView(sessionId, v => ({ ...v, pending: v.pending.map(item => item.requestId === requestId ? { ...item, uncertain: true } : item) }))
      } else {
        this.admissions.delete(sessionId)
        this.removeSavedAdmission(sessionId)
        this.updateView(sessionId, v => ({ ...v, pending: v.pending.filter(item => item.requestId !== requestId) }))
        if (error instanceof ProductHttpError) {
          if (error.code === 'SESSION_TIMELINE_CHANGED') void this.reconcileTimeline(sessionId)
          if (['MODEL_CONTEXT_UNAVAILABLE', 'CONTEXT_WINDOW_EXCEEDED'].includes(error.code)) void this.refreshModels()
          if (['PROBLEM_REVISION_CONFLICT', 'PROBLEM_SELECTION_REQUIRED'].includes(error.code)) void this.refreshProblems(sessionId)
          const memoryMessage = memoryContextError(error.code)
          if (memoryMessage) throw new ProductHttpError(error.status, error.code, memoryMessage)
        }
      }
      throw error
    } finally {
      entry.confirm = undefined
      controller.signal.removeEventListener('abort', rejectOnAbort)
      controller.abort()
      this.pendingRequests.delete(controller)
    }
  }

  private clearSentChoice(sessionId: string): void {
    try { sessionStorage.removeItem(this.choiceKey(sessionId)) } catch { /* Storage unavailable. */ }
    this.updateView(sessionId, view => ({ ...view, problemChoice: undefined }))
  }

  async cancel(): Promise<void> {
    const sessionId = this.state.selected
    if (sessionId) {
      this.requireWritableSession(sessionId)
      await this.api.cancelSession(sessionId)
    }
  }

  async refreshVisualizationJobs(sessionId: string): Promise<void> {
    if (!this.owner || !this.canAuthorVisualizations() || !this.eventMaps.has(sessionId)) return
    const generation = this.generation, controller = this.controller(sessionId)
    try {
      const jobs = await this.api.visualizationJobs(sessionId, controller.signal)
      if (!this.current(generation) || controller.signal.aborted) return
      this.updateView(sessionId, view => ({ ...view, visualizationJobs: mergeJobs(view.visualizationJobs, jobs), visualizationSyncError: undefined }))
    } catch (reason) {
      if (this.current(generation) && !controller.signal.aborted) {
        this.updateView(sessionId, view => ({ ...view, visualizationSyncError: visualizationError(reason) }))
      }
    } finally { this.pendingRequests.delete(controller) }
  }

  async updateVisualization(job: VisualizationJob, action: 'refresh' | 'cancel' | { text: string; attachmentIds: readonly string[] }): Promise<void> {
    const view = this.state.views[job.sessionId]
    if (!this.owner || !this.canAuthorVisualizations() || view?.timelineSyncing || !view?.visualizationJobs.some(item => item.id === job.id)) {
      throw new ProductHttpError(404, 'UNAVAILABLE', '任务不可用。')
    }
    if (action !== 'refresh') this.requireWritableSession(job.sessionId)
    const generation = this.generation, controller = this.controller(job.sessionId)
    try {
      const next = action === 'refresh' ? await this.api.visualizationJob(job.id, controller.signal)
        : action === 'cancel' ? await this.api.cancelVisualization(job.id, controller.signal)
          : await this.api.supplementVisualization(job.id, action.text, action.attachmentIds, controller.signal)
      if (!this.current(generation) || controller.signal.aborted) return
      if (next.sessionId !== job.sessionId || next.parentRunId !== job.parentRunId) throw new ProductHttpError(502, 'INVALID_RESPONSE', '响应不匹配。')
      this.updateView(job.sessionId, v => ({ ...v, visualizationJobs: mergeJobs(v.visualizationJobs, [next]) }))
    } finally { this.pendingRequests.delete(controller) }
  }

  async update(sessionId: string, patch: { title?: string; archived?: boolean; workspaceId?: string; mode?: string }): Promise<void> {
    const session = this.sessionSummary(sessionId), { archived } = patch
    const title = patch.title?.trim()
    if (!this.owner || !session || this.state.unresolvedSession === sessionId) throw new Error('对话尚未打开。')
    if (session.isLegacyArchive) throw new Error(legacyReadOnly)
    if (this.state.views[sessionId]?.timelineSyncing || this.state.rewindPending.has(sessionId)) throw new Error('正在同步回退，请稍后继续。')
    if (session.archived && (title !== undefined || archived === undefined)) throw new Error('对话已归档，请先恢复再继续。')
    if (title === '') throw new Error('请输入会话标题。')
    if (this.state.archivePending.has(sessionId)) {
      if (archived !== undefined && title === undefined) return
      throw new Error('正在更新对话的归档状态。')
    }
    if (this.state.renamePending.has(sessionId)) throw new Error('正在保存会话标题。')
    if (archived === session.archived && title === undefined) return
    if (archived && sessionHasPendingWork(this.state, session)) {
      throw new Error('对话正在发送、排队或运行，请等本轮结束后再归档。')
    }
    const generation = this.generation, controller = this.controller()
    if (archived !== undefined || title !== undefined) {
      this.publish({
        ...(archived !== undefined && { archivePending: new Set([...this.state.archivePending, sessionId]) }),
        ...(title !== undefined && { renamePending: new Set([...this.state.renamePending, sessionId]) }),
      })
    }
    try {
      const updated = await this.api.update(sessionId, title === undefined ? patch : { ...patch, title }, controller.signal)
      if (!this.current(generation)) return
      if (updated.id !== sessionId) throw new ProductHttpError(502, 'INVALID_RESPONSE', '会话响应不匹配。')
      if (archived !== undefined && (updated.archived ?? updated.status === 'archived') !== archived) {
        throw new ProductHttpError(502, 'INVALID_RESPONSE', '归档状态未更新。')
      }
      if (title !== undefined && updated.title !== title) throw new ProductHttpError(502, 'INVALID_RESPONSE', '会话标题未更新。')
      if (archived !== undefined || title !== undefined) {
        const confirmed = ++this.metadataRevision
        this.metadataChanges.set(sessionId, { ...this.metadataChanges.get(sessionId), updatedAt: updated.updatedAt,
          ...(archived !== undefined && { archive: { revision: confirmed, archived } }),
          ...(title !== undefined && { rename: { revision: confirmed, title } }),
        })
      }
      this.applySessionMetadata(sessionId, updated.updatedAt, {
        ...(archived !== undefined && { archived }),
        ...(title !== undefined && { title }),
        ...(patch.mode !== undefined && updated.mode !== undefined && { mode: updated.mode }),
        ...(patch.workspaceId !== undefined && { workspaceId: updated.workspaceId ?? undefined }),
        ...((updated.timelineRevision ?? 0) >= (this.sessionSummary(sessionId)?.timelineRevision ?? 0)
          && updated.rewindEnabled != null && { rewindEnabled: updated.rewindEnabled }),
      })
      if (archived === false && updated.rewindEnabled == null && updated.timelineRevision !== undefined && this.state.views[sessionId]) {
        void this.refreshRewindCapability(sessionId)
      }
    } catch (error) {
      if (this.current(generation)) throw error
    } finally {
      this.pendingRequests.delete(controller)
      if (this.current(generation) && (archived !== undefined || title !== undefined)) {
        const archivePending = new Set(this.state.archivePending), renamePending = new Set(this.state.renamePending)
        if (archived !== undefined) archivePending.delete(sessionId)
        if (title !== undefined) renamePending.delete(sessionId)
        this.publish({ archivePending, renamePending })
      }
    }
  }

  async selectModel(model: string): Promise<void> {
    if (!this.state.selected) {
      await this.create({ model })
      return
    }
    const sessionId = this.state.selected, generation = this.generation
    this.requireWritableSession(sessionId)
    const updated = await this.api.selectModel(sessionId, model)
    if (!this.current(generation)) return
    if (updated.id !== sessionId) throw new ProductHttpError(502, 'INVALID_RESPONSE', '会话响应不匹配。')
    this.applySessionMetadata(sessionId, updated.updatedAt, { model: updated.modelId ?? undefined })
  }

  private applySessionMetadata(sessionId: string, updatedAt: string,
    patch: Partial<Pick<ChatSessionSummary, 'archived' | 'title' | 'mode' | 'workspaceId' | 'model' | 'rewindEnabled'>>): void {
    const view = this.state.views[sessionId]
    const previous = view?.session ?? this.sessionSummary(sessionId)
    if (!previous) return
    const metadata = { ...patch, updatedAt: Date.parse(updatedAt) > Date.parse(previous.updatedAt) ? updatedAt : previous.updatedAt }
    const summary = { ...previous, ...metadata }
    this.publish({
      sessions: [...this.state.sessions.filter(item => item.id !== summary.id), summary].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
      ...(view ? { views: { ...this.state.views, [sessionId]: { ...view, session: { ...view.session, ...metadata } } } } : {}),
    })
  }

  async remove(sessionId: string): Promise<void> {
    const generation = this.generation
    await this.api.remove(sessionId)
    if (!this.current(generation)) return
    this.invalidateTimeline(sessionId)
    const views = { ...this.state.views }
    delete views[sessionId]
    this.publish({
      sessions: this.state.sessions.filter(item => item.id !== sessionId),
      views,
      ...(this.state.selected === sessionId ? { selected: undefined } : {}),
    })
  }

  async older(sessionId: string): Promise<void> {
    const view = this.state.views[sessionId]
    if (!view || view.timelineSyncing || view.historyLoading || !view.historyHasMore || !view.historyBefore) return
    const generation = this.generation, controller = this.controller(sessionId)
    this.updateView(sessionId, v => ({ ...v, historyLoading: true }))
    try {
      const page = await this.api.historyBefore(sessionId, view.historyBefore, controller.signal)
      if (!this.current(generation) || controller.signal.aborted) return
      const map = this.eventMaps.get(sessionId)
      if (!map) return
      for (const ev of page) if (ev.sessionId === sessionId) mergeEvent(map, ev)
      this.rebuildView(sessionId, page)
      this.hydrateScenes(sessionId, page, generation)
      const earliest = page[0]?.seq
      this.updateView(sessionId, v => ({
        ...v,
        historyLoading: false,
        historyHasMore: earliest !== undefined && earliest > 1 && page.length >= HISTORY_PAGE_SIZE,
        ...(earliest !== undefined ? { historyBefore: earliest } : {}),
      }))
    } catch (error) {
      if (this.current(generation) && !controller.signal.aborted) this.updateView(sessionId, v => ({ ...v, historyLoading: false, error: asError(error) }))
    } finally {
      this.pendingRequests.delete(controller)
    }
  }

  dispose(): void {
    void this.setAccount(undefined)
    this.listeners.clear()
  }
}
