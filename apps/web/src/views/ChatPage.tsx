import { Fragment, lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import {
  IconCheckOutlineRegular,
  IconChevronLeftOutlineRegular,
  IconChecklistOutlineRegular,
  IconCloseOutlineMedium,
  IconCopyOutlineRegular,
  IconRefreshOutlineRegular,
  MarkdownText,
  StateDot,
  writeClipboard,
} from '@physicsos/ui-kit'
import { AvatarImage } from '@product/AvatarPicker.tsx'
import { PhysicsOSMark } from '@product/PhysicsOSMark.tsx'
import { IconPhysicsLab } from '@product/icons/physics-icons.tsx'
import { markdownLabels } from '@product/markdown-labels.ts'
import { throwIfAborted } from '@product/utils/abort-signal.ts'
import type { ProductAttachment } from '@physicsos/product-contracts'
import { canContinueExamFrom, sessionHasPendingWork, sessionRewindBlocked, UnconfirmedSend, type ChatMessage } from '../agent/python-model.ts'
import { ProductHttpError } from '../api/http.ts'
import { memoryContextError, problemError, sessionTimelineChanged, type AutonomyMode, type ContextItemInput, type ContextScope, type DeltaArtifactEvent, type DeltaPlanStep, type DeltaSubagentEvent, type MemoryMode, type ProblemRef, type PythonLearningApi, type ReasoningEffort, type SessionRewindInput, type VisualizationJob } from '../api/python-learning.ts'
import { useSource } from '../kernel/observable.ts'
import { normalizePhoto } from '../kernel/photo.ts'
import { routeOf } from '../navigation.ts'
import type { ProductRuntime } from '../product-runtime.ts'
import { AgentComposer } from './AgentComposer.tsx'
import { AgentSplitPane, VisualizationSplitPane, type SplitPaneTab } from './AgentSplitPane.tsx'
import { VisualizationJobCard } from './VisualizationJobCard.tsx'
import { ChatAgentStatus, executionLabel } from './ChatAgentStatus.tsx'
import { PhysicsVerification } from './AnswerVerification.tsx'
import { ExamFollowupButton, ExamOriginalCard } from './ExamOriginalCard.tsx'
import { ProblemPicker, ProblemDialog, problemTitle } from './SessionProblems.tsx'
import { SessionRenameDialog } from './SessionRenameDialog.tsx'
import { SessionRewindDialog } from './SessionRewindDialog.tsx'
import rewindCss from './SessionRewind.module.css'
import problemsCss from './SessionProblems.module.css'
import { computeChatContext, isContextWindowSize, resolveContextWindowPreference } from './chat-context.ts'
import css from './shell.module.css'

const SceneCardBody = lazy(async () => ({ default: (await import('@product/SceneChatCard.tsx')).SceneCardBody }))

function attachmentUrl(attachment: ProductAttachment): string {
  const fallback = `/physicsos/v1/attachments/${encodeURIComponent(attachment.id)}`
  if (!attachment.url) return fallback
  const url = new URL(attachment.url, location.origin)
  return url.origin === location.origin && url.pathname.startsWith('/physicsos/') ? url.href : fallback
}

interface UserIdentity {
  readonly avatarUrl?: string | undefined
  readonly name: string
}

function copyFallback(text: string): boolean {
  if (typeof document === 'undefined' || !document.body) return false
  const area = document.createElement('textarea')
  area.value = text
  area.setAttribute('readonly', '')
  area.style.position = 'fixed'
  area.style.top = '-9999px'
  area.style.left = '-9999px'
  area.style.opacity = '0'
  document.body.appendChild(area)
  const selection = document.getSelection()
  const prevRange = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null
  area.select()
  area.setSelectionRange(0, text.length)
  let ok = false
  try { ok = document.execCommand('copy') } catch { ok = false }
  finally {
    document.body.removeChild(area)
    if (prevRange && selection) {
      selection.removeAllRanges()
      selection.addRange(prevRange)
    }
  }
  return ok
}

function CopyResultButton({ text, label = '复制' }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false)
  const timer = useRef<number>()
  useEffect(() => () => { if (timer.current !== undefined) window.clearTimeout(timer.current) }, [])
  const onCopy = (): void => {
    void writeClipboard(text).then(ok => {
      if (!(ok || copyFallback(text))) return
      setCopied(true)
      if (timer.current !== undefined) window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => { setCopied(false) }, 2000)
    })
  }
  return (
    <button
      type="button"
      className={`${css.msgActionBtn} ${copied ? css.msgActionBtnCopied : ''}`}
      aria-label={copied ? '已复制结果' : `复制${label}`}
      title={copied ? '已复制' : '复制回答内容'}
      data-copy-result
      onClick={onCopy}
    >
      {copied ? <IconCheckOutlineRegular size={14} /> : <IconCopyOutlineRegular size={14} />}
      <span>{copied ? '已复制' : label}</span>
    </button>
  )
}

const planStepLabels: Record<DeltaPlanStep['status'], string> = {
  done: '已完成', in_progress: '进行中', pending: '待执行', failed: '失败',
}

const planPixels = Array.from({ length: 49 }, (_, i) => {
  const dx = i % 7 - 3, dy = Math.floor(i / 7) - 3
  const radius = Math.hypot(dx, dy)
  const orbit = radius >= 2.2 && radius <= 3.25
  const phase = (Math.atan2(dy, dx) / (2 * Math.PI) + 1) % 1
  return { x: 11 + dx * 3, y: 11 + dy * 3, orbit, phase }
})

function PlanActivityGlyph() {
  return (
    <svg className={css.agentPlanMatrix} viewBox="0 0 22 22" width={20} height={20} aria-hidden="true">
      {planPixels.map(({ x, y, orbit, phase }) => (
        <circle key={`${x}:${y}`} cx={x} cy={y} r={1.05}
          fill={orbit && phase < 0.22 ? '#c4f8e8' : orbit ? '#58917e' : '#34584f'}
          data-plan-orbit={orbit ? '' : undefined}
          style={orbit ? { animationDelay: `${phase * -1800}ms` } : undefined} />
      ))}
    </svg>
  )
}

function AgentPlanBlock({ steps, live = false }: { steps: readonly DeltaPlanStep[]; live?: boolean }) {
  if (!steps.length) return null
  const doneCount = steps.filter(s => s.status === 'done').length
  const complete = !live && doneCount === steps.length
  return (
    <div className={css.agentPlanCard} data-agent-plan data-live={live ? '' : undefined}>
      <div className={css.agentPlanHead}>
        <span>执行规划</span>
        <span className={css.agentPlanCount} aria-label={`已完成 ${doneCount} 项，共 ${steps.length} 项`}>
          {complete ? '计划已完成 · ' : ''}{doneCount}/{steps.length}
        </span>
      </div>
      <ol className={css.agentPlanList} role="list" aria-label="执行步骤">
        {steps.map(step => {
          const status = !live && step.status === 'in_progress' ? 'pending' : step.status
          return (
            <li key={step.id} className={css.agentPlanItem} data-step-status={status}>
              <span className={css.agentPlanStatus}>
                {status === 'in_progress' ? <PlanActivityGlyph /> : (
                  <span className={css.agentPlanMarker} aria-hidden="true">
                    {status === 'failed' ? <IconCloseOutlineMedium size={14} />
                      : <StateDot state={status === 'done' ? 'done' : 'idle'} size={13} appearance="step" />}
                  </span>
                )}
                {!live && status === 'pending' ? '未完成' : planStepLabels[status]}
              </span>
              <span className={css.agentPlanTitle}>{step.title}</span>
            </li>
          )
        })}
      </ol>
    </div>
  )
}

function AgentSubagentsBlock({ subagents }: { subagents: readonly DeltaSubagentEvent[] }) {
  if (!subagents.length) return null
  return (
    <div className={css.agentSubRow} data-agent-subagents>
      {subagents.map((s, idx) => (
        <span key={s.id ?? idx} className={css.agentSubChip} title={s.summary ?? s.task} data-execution-status={s.status}>
          <span>{s.label ?? s.role} · {executionLabel(s.status)}</span>
          {s.durationMs !== undefined && <span>· {s.durationMs}ms</span>}
          {s.status !== 'running' && s.status !== 'done' && s.summary && <span>{s.summary}</span>}
        </span>
      ))}
    </div>
  )
}

function AgentArtifactsBlock({
  artifacts,
  onLaunchLab,
  onInspectLab,
}: {
  artifacts: readonly DeltaArtifactEvent[]
  onLaunchLab: (experimentId: string) => void
  onInspectLab: (experimentId: string) => void
}) {
  if (!artifacts.length) return null
  return (
    <>
      {artifacts.map(art => (
        <div key={art.id} className={css.agentArtifactCard} data-agent-artifact={art.kind}>
          <div style={{ minWidth: 0, flex: 1 }}>
            <strong className={css.agentArtifactTitle}>
              {art.kind === 'lab_launch' ? <IconPhysicsLab size={15} aria-hidden="true" />
                : <IconChecklistOutlineRegular size={15} aria-hidden="true" />}
              <span>{art.title}</span>
            </strong>
            {art.formula && <div style={{ fontSize: 12, opacity: 0.8, marginTop: 2, fontFamily: 'ui-monospace, monospace' }}>{art.formula}</div>}
            {(art.reason || art.summary) && <div style={{ fontSize: 12, opacity: 0.78, marginTop: 3 }}>{art.reason ?? art.summary}</div>}
          </div>
          {art.kind === 'lab_launch' && art.experimentId && (
            <div style={{ display: 'flex', gap: 6 }}>
              <button type="button" className={css.agentArtifactBtn} onClick={() => onLaunchLab(art.experimentId!)}>
                打开 3D 实验
              </button>
              <button type="button" className={css.msgActionBtn} onClick={() => onInspectLab(art.experimentId!)}>
                分屏查看
              </button>
            </div>
          )}
        </div>
      ))}
    </>
  )
}

function Message({
  message,
  labels,
  user,
  onRegenerate,
  onOpenTrace,
  originalApi,
  onExamFollowup,
  examFollowupDisabled,
  problemLabel,
  onOpenProblem,
  onRecalculate,
  recalculateDisabled,
  onRewind,
  rewindBlocked,
  onOpenVisualization,
  onLaunchLab,
  onInspectLab,
}: {
  message: ChatMessage
  labels: ReturnType<typeof markdownLabels>
  user: UserIdentity
  onRegenerate?: () => void
  onOpenTrace?: () => void
  originalApi?: PythonLearningApi
  onExamFollowup?: () => void
  examFollowupDisabled: boolean
  problemLabel?: string
  onOpenProblem?: () => void
  onRecalculate?: () => void
  recalculateDisabled?: boolean
  onRewind?: () => void
  rewindBlocked?: string
  onOpenVisualization?: () => void
  onLaunchLab: (experimentId: string) => void
  onInspectLab: (experimentId: string) => void
}) {
  const revisionLabel = message.problemRef && `${problemLabel ?? '原题'} · v${message.problemRef.revision}`
  const problemLink = revisionLabel && onOpenProblem && <button type="button" className={problemsCss.reference} onClick={onOpenProblem}
    aria-haspopup="dialog" aria-label={`查看原题：${revisionLabel}`} title={revisionLabel}>
    {revisionLabel}</button>
  const rewindButton = onRewind && <button type="button" className={`${css.msgActionBtn} ${rewindCss.messageButton}`}
    aria-haspopup="dialog" disabled={Boolean(rewindBlocked)} title={rewindBlocked ?? '回滚到此处'} onClick={onRewind}>
    <IconChevronLeftOutlineRegular size={14} />回滚到此处
  </button>
  if (message.role === 'user') {
    return (
      <article className={`${css.message} ${css.userRow}`} data-message-id={message.id} data-role="user">
        <div className={css.userBubble}>
          {problemLink}
          <MarkdownText text={message.content} labels={labels} />
          {message.attachments?.map(attachment => (
            <a key={attachment.id} href={attachmentUrl(attachment)} target="_blank" rel="noopener noreferrer" className={css.fileLink}>
              {attachment.mimeType.startsWith('image/') && <img src={attachmentUrl(attachment)} alt={attachment.name} loading="lazy" />}
              {attachment.name}
            </a>
          ))}
          {rewindButton && <div className={css.messageActions}>{rewindButton}</div>}
        </div>
        <AvatarImage src={user.avatarUrl} name={user.name} size={32} eager className={css.userAvatar} />
      </article>
    )
  }

  if (message.role === 'system') {
    return (
      <article className={`${css.message} ${css.systemMessage}`} data-message-id={message.id} data-role="system">
        {problemLink}
        <MarkdownText text={message.content} labels={labels} variant="compact" />
      </article>
    )
  }

  return (
    <article className={`${css.message} ${css.assistantMessage}`} data-message-id={message.id} data-role="assistant">
      {problemLink}
      {message.plan && <AgentPlanBlock steps={message.plan} />}
      {(message.toolTrace?.length || message.elapsedMs) ? (
        <ChatAgentStatus mode="done" elapsedMs={message.elapsedMs} tools={message.toolTrace} />
      ) : null}
      {message.subagents && <AgentSubagentsBlock subagents={message.subagents} />}
      {(message.verification || message.problemStatus) && <PhysicsVerification verification={message.verification} problemStatus={message.problemStatus} />}
      {onRecalculate && <button type="button" className={css.msgActionBtn} onClick={onRecalculate} disabled={recalculateDisabled}>
        <IconRefreshOutlineRegular size={14} />按当前版重算</button>}
      {(Boolean(message.activeSkills?.length) || Boolean(message.recalledMemories?.length)) && (
        <div className={css.agentSubRow}>
          {message.activeSkills?.map(sk => (
            <span key={sk.id} className={css.agentSubChip}>Skill · {sk.name}</span>
          ))}
          {message.recalledMemories?.map(mem => (
            <span key={mem.id} className={css.agentSubChip}><span style={{ overflowWrap: 'anywhere' }}>召回记忆 · {mem.title}</span></span>
          ))}
        </div>
      )}
      {originalApi && message.examOriginal && <ExamOriginalCard api={originalApi} original={message.examOriginal}
        onFollowup={onExamFollowup} followupDisabled={examFollowupDisabled} />}
      {message.webFigures && message.webFigures.length > 0 && (
        <div
          data-web-figures
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: '10px',
            margin: '8px 0 12px',
          }}
        >
          {message.webFigures.map((fig, idx) => (
            <figure
              key={fig.id}
              style={{
                margin: 0,
                padding: '8px',
                borderRadius: '10px',
                border: '1px solid var(--border, rgba(0,0,0,0.1))',
                background: '#fff',
                maxWidth: '100%',
              }}
            >
              <a href={fig.url} target="_blank" rel="noopener noreferrer" style={{ display: 'block' }}>
                <img
                  src={fig.url}
                  alt={fig.alt}
                  loading="lazy"
                  style={{
                    display: 'block',
                    maxWidth: 'min(100%, 420px)',
                    maxHeight: '300px',
                    objectFit: 'contain',
                    borderRadius: '6px',
                  }}
                />
              </a>
              <figcaption style={{ fontSize: '12px', color: '#555', marginTop: '4px', textAlign: 'center' }}>
                题图 {idx + 1}{fig.alt && fig.alt !== '题目配图' ? ` · ${fig.alt}` : ''}
              </figcaption>
            </figure>
          ))}
        </div>
      )}
      <MarkdownText text={message.content} labels={labels} />
      {message.artifacts && (
        <AgentArtifactsBlock artifacts={message.artifacts} onLaunchLab={onLaunchLab} onInspectLab={onInspectLab} />
      )}
      {message.citationEvidence && <div className={css.verification} data-citation-status={message.citationEvidence.status}>
        {message.citationEvidence.status === 'unverified'
          ? message.citationEvidence.retrievedCount > 0 ? '仅检索到资料，未绑定支持具体论断的引用。' : '没有与具体论断绑定的资料引用。'
          : `资料引用支持 ${message.citationEvidence.supportedClaimCount}/${message.citationEvidence.claimCount} 项论断，不代表物理核验。`}
      </div>}
      {message.citations && message.citations.length > 0 && (
        <details className={css.toolCalls}>
          <summary>教学资料引用（{message.citations.length}）</summary>
          <ul>
            {message.citations.map(item => (
              <li key={item.chunkId}>
                {message.citationEvidence?.supportedClaims?.filter(claim => claim.chunkIds.includes(item.chunkId)).map(claim => <span key={claim.claimIndex}>第 {claim.claimIndex} 项论断 · </span>)}
                <strong>{item.headingPath || item.anchor}</strong>（v{item.documentRevision}）：{item.quote.slice(0, 180)}
              </li>
            ))}
          </ul>
        </details>
      )}
      {message.webCitations && message.webCitations.length > 0 && (
        <details className={css.toolCalls}>
          <summary>公开网页参考（{message.webCitations.length}）</summary>
          <ul>
            {message.webCitations.map(item => (
              <li key={item.url}>
                <a href={item.url} target="_blank" rel="noopener noreferrer">{item.title}</a>
                {item.snippet ? ` — ${item.snippet.slice(0, 140)}` : ''}
              </li>
            ))}
          </ul>
        </details>
      )}
      {!message.examOriginal && onExamFollowup && (
        <ExamFollowupButton onClick={onExamFollowup} disabled={examFollowupDisabled} />
      )}
      {message.attachments?.map(attachment => (
        <a key={attachment.id} href={attachmentUrl(attachment)} target="_blank" rel="noopener noreferrer" className={css.fileLink}>
          {attachment.mimeType.startsWith('image/') && <img src={attachmentUrl(attachment)} alt={attachment.name} loading="lazy" />}
          {attachment.name}
        </a>
      ))}
      {(message.content.trim() || rewindButton) && (
        <div className={css.messageActions} data-message-actions style={{ flexWrap: 'wrap' }}>
          {message.content.trim() && <CopyResultButton text={message.content} label="复制" />}
          {onOpenVisualization && <button type="button" className={css.msgActionBtn} onClick={onOpenVisualization}><IconPhysicsLab size={14} />查看演示</button>}
          {onOpenTrace && (
            <button type="button" className={css.msgActionBtn} onClick={onOpenTrace}>
              <span>Trace 追踪</span>
            </button>
          )}
          {onRegenerate && (
            <button type="button" className={css.msgActionBtn} aria-label="重新生成" title="重新生成回答" onClick={onRegenerate}>
              <IconRefreshOutlineRegular size={14} />
              <span>重新生成</span>
            </button>
          )}
          {rewindButton}
        </div>
      )}
    </article>
  )
}

function ZenEmblem() {
  return <PhysicsOSMark size={54} />
}

const QUICK_STARTERS = [
  { label: '/plan 动态平衡五法精讲', cmd: '/plan', text: '系统梳理高中物理共点力动态平衡五种经典方法，并配对应的 3D 实验演示' },
  { label: '/lab 斜面与挡板转动 3D', cmd: '/lab', text: '启动斜面与挡板转动动态平衡 3D 实验，并验证挡板在 β=90° 时弹力最小' },
  { label: '/verify 速度选择器量纲与数值', cmd: '/verify', text: '推导速度选择器 v=E/B 的成立条件并用物理沙箱验证 V/m 除以 T 的量纲' },
  { label: '/quiz 力学动态平衡分层题', cmd: '/quiz', text: '围绕晾衣绳活结和恒角双绳辅助圆模型生成 2 道高考变式题' },
]

function hasChatDeepLink(): boolean {
  // Startup can render the home surface before navigation selects the requested session.
  try { const route = routeOf(window.location.hash); return route.path === '/chat' && Boolean(route.id) }
  catch { return false }
}

export default function ChatPage({ runtime }: { runtime: ProductRuntime }) {
  const { user } = useSource(runtime.auth.store)
  return <AccountChat key={JSON.stringify([runtime.accountKey(), user?.role])} runtime={runtime} />
}

function AccountChat({ runtime }: { runtime: ProductRuntime }) {
  const state = useSource(runtime.agent)
  const auth = useSource(runtime.auth.store)
  const language = useSource(runtime.language)
  const draftModel = useSource(runtime.draftModel)
  const workRoute = useSource(runtime.visualization)

  const currentUser: UserIdentity = useMemo(() => ({
    avatarUrl: auth.user?.avatarUrl,
    name: auth.user?.displayName || auth.user?.username || '同学',
  }), [auth.user?.avatarUrl, auth.user?.displayName, auth.user?.username])

  const view = state.selected ? state.views[state.selected] : undefined
  const selected = state.selected
  const owner = runtime.accountKey()
  const timelineRevision = view?.session.timelineRevision
  const [invalidatedWork, setInvalidatedWork] = useState<typeof workRoute>()
  const workVersion = workRoute?.kind === 'chat' && workRoute !== invalidatedWork && workRoute.sessionId === selected && !view?.timelineSyncing ? workRoute.versionId : undefined
  const workJob = workVersion ? view?.visualizationJobs.find(job => job.status === 'ready' && job.versionId === workVersion) : undefined
  const storageKey = (id?: string): string => `physicsos.chat-draft.${owner ?? 'guest'}.${id ?? 'new'}`

  const [draft, setDraft] = useState(() => {
    try { return sessionStorage.getItem(storageKey(selected)) ?? '' } catch { return '' }
  })
  const [uploadedAttachments, setUploadedAttachments] = useState<ProductAttachment[]>([])
  const [uploading, setUploading] = useState(false)
  const [contextScope, setContextScope] = useState<ContextScope>('auto')
  const [memoryMode, setMemoryMode] = useState<MemoryMode>()
  const contextPreferenceKey = `physicsos.contextWindowsByModel.${owner ?? 'guest'}`
  const [contextWindowsByModel, setContextWindowsByModel] = useState(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(contextPreferenceKey) ?? '{}')
      if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
        return new Map(Object.entries(saved).filter((entry): entry is [string, number] => isContextWindowSize(entry[1])))
      }
    } catch { /* Storage unavailable or corrupt. */ }
    return new Map<string, number>()
  })
  const [contextItems, setContextItems] = useState<ContextItemInput[]>([])
  const [autonomyMode, setAutonomyMode] = useState<AutonomyMode>(() => {
    try {
      const saved = localStorage.getItem('physicsos.autonomyMode')
      return saved === 'auto' || saved === 'plan' || saved === 'turbo' || saved === 'fast' ? saved : 'turbo'
    } catch { return 'turbo' }
  })
  const [reasoningEffort, setReasoningEffort] = useState<ReasoningEffort>(() => {
    try {
      const saved = localStorage.getItem('physicsos.reasoningEffort')
      return saved === 'low' || saved === 'medium' || saved === 'high' || saved === 'extra_high' ? saved : 'high'
    } catch { return 'high' }
  })
  const [slashCommand, setSlashCommand] = useState<string | null>(null)
  const [codeEnabled, setCodeEnabled] = useState(false)
  const canAuthor = runtime.agent.canAuthorVisualizations()
  const canVisualizeCode = canAuthor && codeEnabled
  const [splitPaneOpen, setSplitPaneOpen] = useState(false)
  const [splitTab, setSplitTab] = useState<SplitPaneTab>('trace')
  const [traceRunId, setTraceRunId] = useState<string>()
  const [focusedExperimentId, setFocusedExperimentId] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string>()
  const [searchEnabled, setSearchEnabled] = useState(() => runtime.agent.getSearchEnabled())
  const [preview, setPreview] = useState<{ sessionId: string; sceneId: string }>()
  const [renamingSessionId, setRenamingSessionId] = useState<string>()
  const [problem, setProblem] = useState<{ sid: string; ref: ProblemRef }>()
  const [blankNewProblem, setBlankNewProblem] = useState(false)
  const [rewind, setRewind] = useState<{ sid: string; input: SessionRewindInput }>()

  const draftSession = useRef(selected)
  const latestDraft = useRef(draft)
  const draftRevision = useRef(0)
  const mounted = useRef(true)
  const changeDraft = (value: string, persist = true): void => {
    ++draftRevision.current
    latestDraft.current = value
    setDraft(value)
    if (!persist) return
    try {
      const key = storageKey(draftSession.current)
      if (value) sessionStorage.setItem(key, value)
      else sessionStorage.removeItem(key)
    } catch { /* Storage unavailable. */ }
  }
  const sendingRef = useRef(false)
  const seenTimelines = useRef(new Map<string, number>())
  const focusAfterRewind = useRef<string>()
  const uploadAbort = useRef<AbortController>()
  const chatRegion = useRef<HTMLElement>(null)
  const bottom = useRef<HTMLDivElement>(null)
  const stickToBottom = useRef(true)
  const workOpener = useRef<HTMLElement>()
  const labels = useMemo(() => markdownLabels(runtime.t), [runtime, language])

  const cards = view?.cards ?? []
  const currentPreview = preview && preview.sessionId === selected ? cards.find(card => card.data.sceneId === preview.sceneId) : undefined
  const unresolved = selected ? !view || state.unresolvedSession === selected : hasChatDeepLink()
  const isLegacyArchive = view?.session.isLegacyArchive === true
  const isArchived = view?.session.archived === true
  const readOnly = isLegacyArchive || isArchived
  const archivePending = Boolean(selected && state.archivePending.has(selected))
  const renamePending = Boolean(selected && state.renamePending.has(selected))
  const timelineBusy = Boolean(view?.timelineSyncing || (selected && state.rewindPending.has(selected)))
  const rewindBlocked = sending || uploading ? '请等待发送或上传完成。' : selected ? sessionRewindBlocked(state, selected) : undefined
  const composerAvailable = !unresolved && !readOnly
  const canWrite = composerAvailable && !archivePending && !timelineBusy
  const canWriteNow = useCallback((): boolean => {
    const snapshot = runtime.agent.getSnapshot()
    if (!canWrite || runtime.accountKey() !== owner || snapshot.selected !== selected) return false
    if (!selected) return !hasChatDeepLink()
    const current = snapshot.views[selected]
    return Boolean(current && current.session.timelineRevision === timelineRevision && !current.session.archived && !current.session.isLegacyArchive
      && !current.timelineSyncing && !snapshot.archivePending.has(selected) && !snapshot.rewindPending.has(selected) && snapshot.unresolvedSession !== selected)
  }, [runtime, owner, selected, canWrite, timelineRevision])
  const regenerateQuestionCode = useCallback<ProductRuntime['regenerateQuestionCode']>(async sceneId => {
    if (!selected || !canWriteNow()) return { ok: false, error: '此对话当前不可编辑。' }
    return runtime.regenerateQuestionCode(sceneId)
  }, [runtime, selected, canWriteNow])
  const blank = composerAvailable && !timelineBusy && (!view || (view.session.messages.length === 0 && !view.session.live && view.pending.length === 0 && view.visualizationJobs.length === 0))
  const live = view?.session.live
  const checkpoint = !live || view?.planProgress?.runId === live.runId ? view?.planProgress : undefined
  const livePlan = live?.plan ?? checkpoint?.plan
  const activity = live?.stage && live.stage !== 'connecting' ? live.steps : checkpoint?.steps ?? live?.steps
  const currentActivity = activity?.at(-1)
  const running = view?.session.status === 'running'
  const hasPending = view?.pending.some(item => !item.uncertain) ?? false
  const hasUnconfirmed = view?.pending.some(item => item.uncertain) ?? false
  const showActiveStatus = Boolean(view?.session.live || running || hasPending)
  const summary = state.sessions.find(item => item.id === selected) ?? view?.session
  const tailMessage = view?.session.messages.at(-1)
  const showFailedStatus = !showActiveStatus && view?.session.status === 'failed' && tailMessage?.role === 'system'
  const visibleMessages = showFailedStatus && view ? view.session.messages.slice(0, -1) : (view?.session.messages ?? [])
  const problemLinks = new Set<string>()
  const jobs = useMemo(() => {
    const messages = view?.session.messages ?? []
    const requests = new Map(messages.filter(m => m.role === 'user' && m.runId).map(m => [m.runId, m.id]))
    const dispatches = new Map(messages.filter(m => m.dispatchedJobId).map(m => [m.dispatchedJobId, m.id]))
    const atMessage = new Map<string, VisualizationJob[]>(), earlier: VisualizationJob[] = [], byId = new Map<string, VisualizationJob>()
    for (const job of view?.visualizationJobs ?? []) {
      byId.set(job.id, job)
      const anchor = (job.parentRunId && requests.get(job.parentRunId)) || dispatches.get(job.id)
      if (anchor) {
        const group = atMessage.get(anchor) ?? []
        group.push(job); atMessage.set(anchor, group)
      } else earlier.push(job)
    }
    return { atMessage, earlier, byId }
  }, [view?.session.messages, view?.visualizationJobs])
  const lastUserPrompt = useMemo(() => {
    if (!view) return undefined
    for (let i = view.session.messages.length - 1; i >= 0; i -= 1) {
      const m = view.session.messages[i]
      if (m?.role === 'user' && m.content.trim()) return m.content
    }
    return undefined
  }, [view])

  const modelId = (selected ? view?.session.model : draftModel) ?? state.defaultModel
  const modelCapacity = state.models.find(model => model.id === modelId)?.contextWindowTokens
  const contextWindowTokens = modelId ? resolveContextWindowPreference(modelCapacity, contextWindowsByModel.get(modelId)) : undefined
  const contextWindowOverride = modelId && contextWindowTokens !== undefined ? { contextWindowTokens, contextModelId: modelId } : undefined

  useEffect(() => { void runtime.agent.refreshModels() }, [runtime])
  useEffect(() => {
    if (!state.modelsReady) return
    const capacities = new Map(state.models.map(model => [model.id, model.contextWindowTokens]))
    setContextWindowsByModel(current => {
      const valid = [...current].filter(([id, tokens]) => resolveContextWindowPreference(capacities.get(id), tokens) !== undefined)
      return valid.length === current.size ? current : new Map(valid)
    })
  }, [state.models, state.modelsReady])
  useEffect(() => {
    try {
      if (contextWindowsByModel.size) localStorage.setItem(contextPreferenceKey, JSON.stringify(Object.fromEntries(contextWindowsByModel)))
      else localStorage.removeItem(contextPreferenceKey)
    } catch { /* Storage unavailable. */ }
  }, [contextPreferenceKey, contextWindowsByModel])
  useEffect(() => {
    if (!canAuthor || !owner) return
    const controller = new AbortController()
    void runtime.agent.api.visualizationCodeCapability(controller.signal).then(({ enabled }) => {
      if (!controller.signal.aborted) setCodeEnabled(enabled)
    }).catch(() => { if (!controller.signal.aborted) setCodeEnabled(false) })
    return () => controller.abort()
  }, [runtime, canAuthor, owner])

  const contextStats = useMemo(() => computeChatContext({
    messages: view?.session.messages,
    live: view?.session.live,
    pending: view?.pending,
    cards,
    draft,
    draftAttachmentCount: uploadedAttachments.length,
    legacySummary: view?.session.legacySummary,
    contextScope,
    contextItems,
  }), [view?.session.messages, view?.session.live, view?.pending, cards, draft, uploadedAttachments.length, view?.session.legacySummary, contextScope, contextItems])

  useLayoutEffect(() => {
    if (draftSession.current === selected) return
    draftSession.current = selected
    setUploadedAttachments([]); setSlashCommand(null); setError(undefined)
    let stored = ''
    try { stored = sessionStorage.getItem(storageKey(selected)) ?? '' } catch { /* Storage unavailable. */ }
    changeDraft(stored)
  }, [selected, owner])

  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  useEffect(() => () => uploadAbort.current?.abort(), [selected, owner])
  useEffect(() => { setRenamingSessionId(undefined); stickToBottom.current = true }, [selected])
  useEffect(() => { setTraceRunId(undefined); setProblem(undefined); setBlankNewProblem(false); setRewind(undefined) }, [owner, selected])
  useLayoutEffect(() => {
    if (!selected || timelineRevision === undefined) return
    const previous = seenTimelines.current.get(selected)
    seenTimelines.current.set(selected, timelineRevision)
    if (previous === undefined || timelineRevision <= previous) return
    if (rewind?.sid === selected) focusAfterRewind.current = selected
    setRewind(undefined)
    setProblem(undefined)
    setBlankNewProblem(false)
    setPreview(undefined)
    setTraceRunId(undefined)
    setSplitPaneOpen(false)
    setFocusedExperimentId(null)
    if (workRoute?.kind === 'chat' && workRoute.sessionId === selected) setInvalidatedWork(workRoute)
    uploadAbort.current?.abort()
    // Unsent text and user preferences survive. File and context selections may point into a retired turn.
    setUploadedAttachments([])
    setContextItems([])
    setContextScope('auto')
    setSlashCommand(null)
    setError(undefined)
    stickToBottom.current = true
  }, [selected, timelineRevision, rewind, workRoute])
  useEffect(() => {
    if (timelineBusy || unresolved || !selected || focusAfterRewind.current !== selected) return
    focusAfterRewind.current = undefined
    if (document.activeElement === document.body) chatRegion.current?.querySelector<HTMLElement>('[data-composer-input]')?.focus({ preventScroll: true })
  }, [selected, timelineBusy, unresolved])
  useEffect(() => {
    if (composerAvailable) return
    uploadAbort.current?.abort()
    setProblem(undefined)
    setRenamingSessionId(undefined)
  }, [composerAvailable])
  useEffect(() => {
    if (!canWrite) return
    const fill = (event: Event): void => {
      const value = (event as CustomEvent<unknown>).detail
      if (typeof value === 'string' && !sendingRef.current) changeDraft(value)
    }
    window.addEventListener('dsh-fill-composer', fill)
    return () => window.removeEventListener('dsh-fill-composer', fill)
  }, [canWrite])

  useEffect(() => {
    if (stickToBottom.current && !workVersion) bottom.current?.scrollIntoView?.({ block: 'nearest', behavior: 'auto' })
  }, [view?.session.messages.length, view?.session.live?.content.length, view?.session.live?.stage, view?.pending.length])

  useEffect(() => {
    if (workVersion || !workOpener.current) return
    if (workOpener.current.isConnected && document.activeElement === document.body) workOpener.current.focus({ preventScroll: true })
    workOpener.current = undefined
  }, [workVersion])

  const toggleContextItem = (item: ContextItemInput): void => {
    if (!canWriteNow()) return
    setContextItems(prev => {
      const key = `${item.kind}:${item.id}`
      if (prev.some(existing => `${existing.kind}:${existing.id}` === key)) {
        return prev.filter(existing => `${existing.kind}:${existing.id}` !== key)
      }
      if (prev.length >= 8 || (memoryMode === 'off' && item.kind === 'memory')) return prev
      return [...prev, item]
    })
  }

  const changeMemoryMode = (mode: MemoryMode | undefined): void => {
    setMemoryMode(mode)
    if (mode === 'off') setContextItems(items => items.filter(item => item.kind !== 'memory'))
  }

  const changeContextWindow = (tokens: number | undefined): void => {
    if (!modelId || !canWriteNow() || sendingRef.current ||
      (tokens !== undefined && resolveContextWindowPreference(modelCapacity, tokens) === undefined)) return
    setContextWindowsByModel(current => {
      if (current.get(modelId) === tokens) return current
      const next = new Map(current)
      if (tokens === undefined) next.delete(modelId)
      else next.set(modelId, tokens)
      return next
    })
  }

  const handleUploadFiles = async (fileList: FileList): Promise<void> => {
    if (!canWriteNow() || uploadAbort.current || sendingRef.current) return
    const incoming = [...fileList]
    if (uploadedAttachments.length + incoming.length > 8) {
      setError('一次最多添加 8 个附件。')
      return
    }
    setUploading(true)
    setError(undefined)
    const controller = new AbortController()
    uploadAbort.current = controller
    try {
      const created: ProductAttachment[] = []
      for (const file of incoming) {
        if (file.size > 20 * 1024 * 1024) throw new Error(`${file.name} 超过 20 MB。`)
        created.push(await runtime.agent.api.upload(await normalizePhoto(file), controller.signal))
      }
      throwIfAborted(controller.signal)
      setUploadedAttachments(prev => [...prev, ...created])
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : '附件上传失败。')
    } finally {
      if (uploadAbort.current === controller) {
        uploadAbort.current = undefined
        setUploading(false)
      }
    }
  }

  const submit = async (override?: { content?: string; cmd?: string | null; examSourceEventId?: string }): Promise<void> => {
    if (sendingRef.current || uploadAbort.current || hasUnconfirmed || !canWriteNow()) return
    const raw = (override?.content ?? draft).trim()
    const typedCommand = /^\/(visualize-code|visualize)(?=\s|$)/.exec(raw)?.[1]
    const text = typedCommand ? raw.slice(typedCommand.length + 1).trim() : raw
    const cmd = typedCommand ?? (override?.cmd !== undefined ? override.cmd : slashCommand)
    if (cmd === 'visualize' && !runtime.agent.canAuthorVisualizations()) { setError('当前账号不能创建演示。'); return }
    if (cmd === 'visualize-code' && (!canVisualizeCode || !runtime.agent.canAuthorVisualizations())) {
      setError('当前账号不能创建 Three.js 作品。仍可选择普通演示。'); return
    }
    const fromComposer = override?.content === undefined
    const files = fromComposer ? uploadedAttachments : []
    if (!text && files.length === 0) return
    sendingRef.current = true
    setSending(true)
    setError(undefined)
    let sessionId = selected
    let sentRevision = timelineRevision
    const projectId = runtime.selectedProject.getSnapshot()
    const sameIdentity = (): boolean => runtime.accountKey() === owner && runtime.auth.store.getSnapshot().user?.role === auth.user?.role
    let accountChanged = false
    const stopTrackingAccount = runtime.auth.store.subscribe(() => { if (!sameIdentity()) accountChanged = true })
    const sameAccount = (): boolean => !accountChanged && sameIdentity()
    if (fromComposer) {
      changeDraft('', Boolean(selected))
      setUploadedAttachments([])
      setSlashCommand(null)
      setMemoryMode(undefined)
    }
    let clearedRevision = draftRevision.current
    try {
      const activeSkillIds = contextItems.filter(i => i.kind === 'skill').map(i => i.id)
      if (!sessionId) {
        sessionId = await runtime.createConversation(projectId, () => mounted.current && sameAccount())
        if (!sameAccount() || runtime.agent.getSnapshot().selected !== sessionId) throw new Error('账号或会话已经切换。')
        sentRevision = runtime.agent.getSnapshot().views[sessionId]?.session.timelineRevision
        draftSession.current = sessionId
        clearedRevision = draftRevision.current
        if (blankNewProblem) runtime.agent.chooseProblem(sessionId, { new: true })
      }
      if (!mounted.current || !sameAccount() || runtime.agent.getSnapshot().selected !== sessionId) throw new Error('账号或会话已经切换。')
      const attachmentPrompt = cmd === 'visualize-code' ? '请根据附件生成 Three.js 作品。'
        : cmd === 'visualize' ? '请根据附件生成物理演示。' : '请分析我上传的附件内容。'
      const admitted = runtime.sendMessage(text || attachmentPrompt, files, false, override?.examSourceEventId ? {
        examSourceEventId: override.examSourceEventId,
        reasoningEffort,
        ...contextWindowOverride,
      } : {
        contextScope,
        ...(memoryMode === 'off' ? { memoryMode } : {}),
        ...contextWindowOverride,
        contextItems: memoryMode === 'off' ? contextItems.filter(item => item.kind !== 'memory') : contextItems,
        autonomyMode,
        reasoningEffort,
        ...(cmd ? { slashCommand: cmd } : {}),
        ...(activeSkillIds.length ? { activeSkillIds } : {}),
        ...(projectId ? { projectId } : {}),
      })
      if (!selected && fromComposer) {
        try { sessionStorage.removeItem(storageKey()) } catch { /* Storage unavailable. */ }
      }
      await admitted
      if (!fromComposer && !override?.examSourceEventId && mounted.current && sameAccount() && runtime.agent.getSnapshot().selected === sessionId) setMemoryMode(undefined)
    } catch (reason) {
      if (!(reason instanceof UnconfirmedSend) && sameAccount()) {
        const stateNow = runtime.agent.getSnapshot()
        const inComposer = mounted.current && stateNow.selected === sessionId && draftSession.current === sessionId
        if (inComposer) {
          setError(reason instanceof Error ? reason.message : '发送失败，请重试。')
          if (fromComposer && draftRevision.current === clearedRevision && !latestDraft.current) {
            changeDraft(draft)
            if (!sessionId || stateNow.views[sessionId]?.session.timelineRevision === sentRevision) {
              setUploadedAttachments(files)
              setSlashCommand(slashCommand)
              setMemoryMode(memoryMode)
            }
          }
        } else if (fromComposer && draft) {
          // Preserve the rejected text only in the originating draft, not in whichever chat is now open.
          try {
            const key = storageKey(sessionId)
            if (sessionStorage.getItem(key) === null) sessionStorage.setItem(key, draft)
          } catch { /* Storage unavailable. */ }
        }
      }
    } finally {
      stopTrackingAccount()
      sendingRef.current = false
      if (mounted.current) setSending(false)
    }
  }

  const retryAdmission = async (sessionId: string, requestId: string): Promise<void> => {
    if (sendingRef.current || !canWriteNow()) return
    sendingRef.current = true
    setSending(true)
    setError(undefined)
    try { await runtime.agent.retryPendingSend(sessionId, requestId) }
    catch (reason) {
      if (!(reason instanceof UnconfirmedSend) && mounted.current && runtime.accountKey() === owner && runtime.agent.getSnapshot().selected === sessionId) {
        setError(reason instanceof Error ? reason.message : '暂未确认送达。')
      }
    } finally {
      sendingRef.current = false
      if (mounted.current) setSending(false)
    }
  }

  const retryLast = async (): Promise<void> => {
    if (sending || !canWrite || !lastUserPrompt) return
    await submit({ content: lastUserPrompt, cmd: null })
  }

  const recalculate = async (sid: string, problemId: string): Promise<void> => {
    if (sendingRef.current || !canWriteNow()) return
    sendingRef.current = true
    setSending(true); setError(undefined)
    try {
      await runtime.agent.recalculateProblem(sid, problemId, { memoryMode, ...contextWindowOverride })
      if (owner === runtime.accountKey() && sid === runtime.agent.getSnapshot().selected) setMemoryMode(undefined)
    }
    catch (reason) {
      if (owner === runtime.accountKey() && sid === runtime.agent.getSnapshot().selected) {
        setError((reason instanceof ProductHttpError ? memoryContextError(reason.code) : undefined) ?? problemError(reason))
      }
    }
    finally { sendingRef.current = false; setSending(false) }
  }

  const openRewind = (eventId: string): void => {
    if (!selected || sendingRef.current || uploadAbort.current || !canWriteNow()) return
    try {
      setRewind({ sid: selected, input: runtime.agent.prepareRewind(selected, eventId) })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : sessionTimelineChanged)
    }
  }

  const changeArchive = async (button: HTMLButtonElement): Promise<void> => {
    if (!selected || archivePending || renamePending || timelineBusy || unresolved || runtime.agent.getSnapshot().selected !== selected || runtime.accountKey() !== owner) return
    const shouldRestoreFocus = document.activeElement === button
    try {
      await runtime.agent.update(selected, { archived: !isArchived })
      // Restoring an empty session replaces the header with the welcome/composer layout.
      if (shouldRestoreFocus) requestAnimationFrame(() => {
        if (!button.isConnected && document.activeElement === document.body && runtime.accountKey() === owner && runtime.agent.getSnapshot().selected === selected) {
          chatRegion.current?.querySelector<HTMLElement>('[data-composer-input]')?.focus()
        }
      })
    } catch (reason) { runtime.report(reason) }
  }

  const exportSession = (): void => {
    if (!view) return
    const url = URL.createObjectURL(new Blob([JSON.stringify({ session: view.session, events: view.events }, null, 2)], { type: 'application/json' }))
    const link = document.createElement('a')
    link.href = url
    link.download = `${view.session.title.replace(/[\\/:*?"<>|]/g, '_') || 'PhysicsOS'}.json`
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  const openPreview = (sceneId: string): void => { if (selected) setPreview({ sessionId: selected, sceneId }) }
  const inspectWork = (versionId: string): void => {
    if (!selected) return
    workOpener.current = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
    setSplitPaneOpen(false); setPreview(undefined)
    runtime.inspectVisualization(selected, versionId)
  }
  const jobCard = (job: VisualizationJob) => <div key={job.id}><VisualizationJobCard job={job} agent={runtime.agent}
    readOnly={!canWrite} opened={Boolean(workVersion && job.versionId === workVersion)} onOpen={inspectWork} /></div>
  const openLabInspect = (expId: string): void => {
    setFocusedExperimentId(expId)
    setSplitTab('lab')
    setSplitPaneOpen(true)
  }
  const hasTelemetryBadge = Boolean(
    view?.session.live?.plan?.length ||
    view?.session.live?.artifacts?.length ||
    visibleMessages.some(m => m.plan?.length || m.artifacts?.length || m.toolTrace?.length),
  )
  const titleAction = view && (readOnly ? (
    <span className={css.sessionTitle}>{view.session.title || '新对话'}</span>
  ) : (
    <button type="button" className={css.sessionTitle} title="重命名会话" aria-haspopup="dialog"
      aria-disabled={archivePending || renamePending || timelineBusy || undefined}
      onClick={() => { if (canWrite && !renamePending) setRenamingSessionId(view.session.id) }}>
      {view.session.title || '新对话'}
    </button>
  ))

  return (
    <section ref={chatRegion} className={css.conversation} data-phase={blank ? 'hero' : 'plain'} data-work-split={Boolean(workVersion) || undefined} aria-label="PhysicsOS Agent 对话">
      <div className={css.chatColumn}>
        {view?.timelineSyncing && <div className={`${css.routeNotice} ${rewindCss.notice}`} role={view.timelineError ? 'alert' : 'status'}>
          {view.timelineError ?? '正在同步最新对话…'}
          {view.timelineError && <button type="button" onClick={() => { void runtime.agent.reloadTimeline(view.session.id).catch(() => {}) }}>重新加载</button>}
        </div>}
        {blank && view && <header className={css.chatHeader}>{titleAction}</header>}
        {unresolved ? (
          <p className={css.routeNotice} role={state.error ? 'alert' : 'status'} data-chat-opening>
            {state.error ?? '正在打开对话…'}
          </p>
        ) : blank ? (
          <div className={css.heroStage}>
            <div className={css.heroEmblem} aria-hidden="true">
              <ZenEmblem />
            </div>
            <h1 className={css.heroGreeting}>
              {language === 'en'
                ? `Welcome back, ${currentUser.name}. Where should we pick up?`
                : `欢迎回来，${currentUser.name}。接下来想探究什么？`}
            </h1>
            <div className={css.heroQuickRow}>
              {QUICK_STARTERS.map(st => (
                <button
                  key={st.label}
                  type="button"
                  className={css.heroQuickChip}
                  onClick={() => {
                    if (!canWriteNow() || sendingRef.current) return
                    setSlashCommand(st.cmd)
                    changeDraft(st.text)
                  }}
                >
                  {st.label}
                </button>
              ))}
            </div>
          </div>
        ) : view ? (
          <>
            <header className={css.chatHeader}>
              {titleAction}
              <div className={css.chatActions}>
                {view.connection === 'reconnecting' && <span role="status" className={css.connectionNotice}>正在重连…</span>}
                {!workVersion && <button
                  type="button"
                  aria-pressed={splitPaneOpen}
                  onClick={() => setSplitPaneOpen(prev => !prev)}
                >
                  {splitPaneOpen ? '收起分屏' : 'Trace · 分屏'}
                </button>}
                {cards.length > 0 && !workVersion && (
                  <button
                    type="button"
                    aria-pressed={currentPreview !== undefined}
                    onClick={() => {
                      const last = cards.at(-1)
                      if (currentPreview) setPreview(undefined)
                      else if (last) openPreview(last.data.sceneId)
                    }}
                  >
                    实验预览
                  </button>
                )}
                <button type="button" onClick={exportSession}>导出</button>
                {canWrite && <button type="button" onClick={() => { void runtime.forkSession(view.session.id).catch(runtime.report) }}>分支</button>}
                {!isLegacyArchive && (isArchived || (!sending && summary && !sessionHasPendingWork(state, summary))) && (
                  <button type="button" aria-disabled={archivePending || renamePending || timelineBusy || undefined} aria-busy={archivePending || undefined}
                    data-chat-archive-action={isArchived ? 'restore' : 'archive'} onClick={event => { void changeArchive(event.currentTarget) }}>
                    {isArchived ? '恢复对话' : '归档'}
                  </button>
                )}
              </div>
            </header>

            <div className={css.transcript} data-conversation-scroll onScroll={e => {
              const el = e.currentTarget
              stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 72
            }}>
              {isLegacyArchive && (
                <div className={css.routeNotice} role="status" data-legacy-archive-banner>
                  <span>这是旧版只读归档会话，点击「基于此继续」可继承上下文开启新对话。</span>
                  <button type="button" onClick={() => { void runtime.forkSession(view.session.id).catch(runtime.report) }}>基于此继续</button>
                </div>
              )}
              {isArchived && !isLegacyArchive && (
                <div className={css.routeNotice} role="status" data-archived-session-banner>
                  此对话已归档，当前为只读。
                  {!view.session.messages.length && !view.historyHasMore && !cards.length && !view.visualizationJobs.length && ' 暂无消息。'}
                </div>
              )}
              {readOnly && view.error && <p className={css.routeNotice} role="alert">{view.error}</p>}
              {view.historyHasMore && (
                <button className={css.textAction} type="button" disabled={view.historyLoading || view.timelineSyncing} onClick={() => { stickToBottom.current = false; void runtime.agent.older(view.session.id) }}>
                  {view.historyLoading ? '正在加载历史…' : '加载更早记录'}
                </button>
              )}

              {view.visualizationSyncError && <p className={css.routeNotice} role="status">同步演示任务：{view.visualizationSyncError}
                <button type="button" onClick={() => { void runtime.agent.refreshVisualizationJobs(view.session.id) }}>重新同步</button></p>}
              {jobs.earlier.length > 0 && <section aria-label="较早的演示任务"><small>此会话的较早任务</small>{jobs.earlier.map(jobCard)}</section>}
              {visibleMessages.map((message, idx) => {
                const completed = message.visualizationJobId ? jobs.byId.get(message.visualizationJobId) : undefined
                const ref = message.problemRef
                const key = ref && message.runId ? JSON.stringify([message.runId, ref.problemId, ref.revision, ref.digest]) : undefined
                const openProblem = ref && canWrite && (!key || !problemLinks.has(key))
                if (openProblem && key) problemLinks.add(key)
                return <Fragment key={message.id}>
                <Message
                  message={message}
                  labels={labels}
                  user={currentUser}
                  originalApi={owner && !unresolved && !timelineBusy && message.examOriginal?.sessionId === selected ? runtime.agent.api : undefined}
                  onExamFollowup={canWrite && !view.session.workspaceId && canContinueExamFrom(message)
                    ? () => { void submit({ content: '找其中一道题我看看', cmd: null, examSourceEventId: message.id }) } : undefined}
                  examFollowupDisabled={sending || uploading || hasUnconfirmed || showActiveStatus}
                  problemLabel={openProblem ? problemTitle(view.problems, ref.problemId) : undefined}
                  onOpenProblem={openProblem ? () => setProblem({ sid: view.session.id, ref }) : undefined}
                  onRecalculate={message.role === 'assistant' && message.problemStatus === 'stale' && message.problemRef && canWrite
                    ? () => { void recalculate(view.session.id, message.problemRef!.problemId) } : undefined}
                  recalculateDisabled={sending || showActiveStatus}
                  onRewind={!readOnly && view.session.rewindEnabled === true && message.rewindSeq !== undefined && message !== tailMessage
                    ? () => openRewind(message.id) : undefined}
                  rewindBlocked={rewindBlocked}
                  onOpenVisualization={completed?.status === 'ready' && completed.versionId ? () => inspectWork(completed.versionId!) : undefined}
                  onOpenTrace={message.runId ? () => { setTraceRunId(message.runId); setSplitTab('trace'); setSplitPaneOpen(true) } : undefined}
                  onLaunchLab={id => { void runtime.openExperimentById(id) }}
                  onInspectLab={openLabInspect}
                  onRegenerate={
                    canWrite && !showActiveStatus && message.problemStatus !== 'stale' && !message.visualizationJobId && !message.dispatchedJobId && message.role === 'assistant' && idx === visibleMessages.length - 1 && lastUserPrompt
                      ? () => { if (message.problemRef) void recalculate(view.session.id, message.problemRef.problemId); else void retryLast() }
                      : undefined
                  }
                />
                {jobs.atMessage.get(message.id)?.map(jobCard)}
                </Fragment>
              })}

              {view.pending.map(item => (
                <article key={item.requestId} className={`${css.message} ${css.userRow}`} data-role="user">
                  <div className={css.userBubble}>
                    <span>{item.content}</span>
                    {item.uncertain ? <div className={css.messageActions}>
                      <span className={css.pendingTag} role="status">暂未确认送达</span>
                      <button type="button" className={css.msgActionBtn} disabled={sending || !canWrite}
                        onClick={() => { void retryAdmission(view.session.id, item.requestId) }}><IconRefreshOutlineRegular size={14} />确认并重试</button>
                    </div> : item.queued ? <span className={css.pendingTag} role="status">已排队</span> : null}
                  </div>
                  <AvatarImage src={currentUser.avatarUrl} name={currentUser.name} size={32} eager className={css.userAvatar} />
                </article>
              ))}

              {showActiveStatus ? (
                <article className={`${css.message} ${css.assistantMessage} ${css.streamingMessage}`} data-role="assistant" data-streaming="true" aria-live="polite">
                  {livePlan && <AgentPlanBlock steps={livePlan} live />}
                  <ChatAgentStatus
                    mode="active"
                    stage={currentActivity?.stage ?? (view.checking ? 'solving' : 'connecting')}
                    statusText={currentActivity?.text || (currentActivity && currentActivity.stage !== 'connecting' ? undefined : view.checking ? '正在核验'
                      : running || view.pending.some(item => item.queued) ? '已接收，等待 Agent 开始' : '正在发送问题…')}
                    startedAt={live?.startedAt ?? checkpoint?.steps[0]?.at ?? view.checking?.at}
                    steps={activity}
                    tools={view.session.live?.tools}
                  />
                  {view.session.live?.subagents?.length ? <AgentSubagentsBlock subagents={view.session.live.subagents} /> : null}
                  {view.session.live?.content ? <MarkdownText text={view.session.live.content} streaming labels={labels} /> : null}
                  {view.session.live?.artifacts?.length ? (
                    <AgentArtifactsBlock
                      artifacts={view.session.live.artifacts}
                      onLaunchLab={id => { void runtime.openExperimentById(id) }}
                      onInspectLab={openLabInspect}
                    />
                  ) : null}
                </article>
              ) : showFailedStatus && tailMessage ? (
                <article className={`${css.message} ${css.assistantMessage}`} data-message-id={tailMessage.id} data-role="system">
                  <ChatAgentStatus
                    mode="failed"
                    failedMessage={tailMessage.content}
                    onRetry={lastUserPrompt && canWrite ? () => { void retryLast() } : undefined}
                  />
                </article>
              ) : null}

              {cards.map(card => (
                <Suspense key={card.key} fallback={<p role="status">正在加载实验卡片…</p>}>
                  <SceneCardBody
                    data={card.data}
                    presentation="attachment"
                    t={runtime.t}
                    questionCodeOwner={runtime.questionOwner}
                    openSceneInLab={ref => runtime.surface.open('lab', ref)}
                    openScenePreview={openPreview}
                    requestSceneInCanvas={runtime.requestSceneInCanvas}
                    regenerateQuestionCode={canWrite ? regenerateQuestionCode : undefined}
                    recordAttempt={canWrite ? runtime.recordAttempt : undefined}
                  />
                </Suspense>
              ))}
              <div ref={bottom} />
            </div>
          </>
        ) : null}

        {composerAvailable && (
          <div className={css.composerDock}>
            {sending && !selected && <p className={css.connectionNotice} role="status">正在创建对话并发送…</p>}
            {(error || view?.error || state.error) && (
              <p className={css.composerError} role="alert">
                {error ?? view?.error ?? state.error}
              </p>
            )}
            <AgentComposer
              key={timelineRevision ?? 0}
              runtime={runtime}
              draft={draft}
              onDraftChange={changeDraft}
              attachments={uploadedAttachments}
              onRemoveAttachment={id => setUploadedAttachments(prev => prev.filter(a => a.id !== id))}
              onUploadFiles={fl => { void handleUploadFiles(fl) }}
              uploading={uploading}
              running={Boolean(running)}
              disabled={sending || hasUnconfirmed || !canWrite}
              contextScope={contextScope}
              onContextScopeChange={scope => { if (canWriteNow()) setContextScope(scope) }}
              memoryMode={memoryMode}
              onMemoryModeChange={changeMemoryMode}
              contextItems={contextItems}
              onToggleContextItem={toggleContextItem}
              onClearContextItems={() => setContextItems([])}
              contextEstimate={contextStats}
              problemPicker={canWrite && (
                <ProblemPicker agent={runtime.agent} view={view} blankNew={blankNewProblem} onBlankNew={setBlankNewProblem}
                  onOpen={ref => { if (view) setProblem({ sid: view.session.id, ref }) }} />
              )}
              searchEnabled={searchEnabled}
              onToggleSearch={() => {
                const next = !searchEnabled
                setSearchEnabled(next)
                runtime.agent.setSearchEnabled(next)
              }}
              models={state.models}
              activeModelId={modelId}
              onSelectModel={id => { if (id !== modelId) void runtime.selectModel(id).catch(runtime.report) }}
              contextWindowTokens={contextWindowTokens}
              onContextWindowChange={changeContextWindow}
              autonomyMode={autonomyMode}
              onAutonomyModeChange={m => {
                setAutonomyMode(m)
                try { localStorage.setItem('physicsos.autonomyMode', m) } catch { /* ignore */ }
              }}
              reasoningEffort={reasoningEffort}
              onReasoningEffortChange={eff => {
                setReasoningEffort(eff)
                try { localStorage.setItem('physicsos.reasoningEffort', eff) } catch { /* ignore */ }
              }}
              slashCommand={slashCommand}
              canVisualizeCode={canVisualizeCode}
              onSlashCommandChange={setSlashCommand}
              splitPaneOpen={splitPaneOpen || Boolean(workVersion)}
              splitPaneBadge={hasTelemetryBadge}
              onToggleSplitPane={() => workVersion ? runtime.closeVisualization() : setSplitPaneOpen(prev => !prev)}
              onSubmit={(e?: FormEvent) => { e?.preventDefault(); void submit() }}
              onStop={() => { if (canWrite) void runtime.agent.cancel().catch(runtime.report) }}
            />
          </div>
        )}
      </div>

      {/* Right Split-Pane Inspector (Observability Trace / Plan & Artifacts / 3D Lab / Context Engineering) */}
      {problem && view && selected === problem.sid && canWrite && <ProblemDialog key={`${selected}/${problem.ref.problemId}/${problem.ref.revision}`}
        agent={runtime.agent} view={view} refAt={problem.ref} canCorrect={['TEACHER', 'SCHOOL_ADMIN', 'SUPER_ADMIN'].includes(auth.user?.role ?? '')} onClose={() => setProblem(undefined)} />}
      {workVersion && <VisualizationSplitPane key={`${selected}:${timelineRevision}:${workVersion}`} runtime={runtime} versionId={workVersion} jobId={workJob?.id} />}
      {splitPaneOpen && !workVersion && !view?.timelineSyncing && (
        <AgentSplitPane
          key={`${owner}:${selected}:${timelineRevision}`}
          runtime={runtime}
          sessionId={selected}
          runId={traceRunId}
          onSelectRun={setTraceRunId}
          live={view?.session.live}
          messages={visibleMessages}
          activeTab={splitTab}
          onTabChange={setSplitTab}
          focusedExperimentId={focusedExperimentId}
          onSelectExperiment={setFocusedExperimentId}
          onClose={() => setSplitPaneOpen(false)}
        />
      )}

      {currentPreview && selected && !unresolved && !splitPaneOpen && !workVersion && (
        <aside className={css.scenePreview} aria-label="实验预览" key={`${owner}:${selected}`}>
          <header>
            <IconPhysicsLab size={18} />
            <h2>实验预览</h2>
            <select aria-label="选择场景" value={currentPreview.data.sceneId} onChange={event => openPreview(event.currentTarget.value)}>
              {cards.map(card => <option key={card.key} value={card.data.sceneId}>{card.data.title}</option>)}
            </select>
            <button type="button" aria-label="关闭实验预览" onClick={() => setPreview(undefined)}>
              <IconCloseOutlineMedium size={16} />
            </button>
          </header>
          <Suspense fallback={<p className={css.sceneCardLoading} role="status">正在加载实验运行时…</p>}>
            <SceneCardBody
              key={`${selected}:${currentPreview.data.sceneId}`}
              data={currentPreview.data}
              presentation="preview"
              t={runtime.t}
              questionCodeOwner={runtime.questionOwner}
              openSceneInLab={ref => runtime.surface.open('lab', ref)}
              requestSceneInCanvas={runtime.requestSceneInCanvas}
              regenerateQuestionCode={canWrite ? regenerateQuestionCode : undefined}
              recordAttempt={canWrite ? runtime.recordAttempt : undefined}
            />
          </Suspense>
        </aside>
      )}

      {renamingSessionId !== undefined && view?.session.id === renamingSessionId && composerAvailable && (
        <SessionRenameDialog key={renamingSessionId} agent={runtime.agent} session={view.session}
          onClose={() => setRenamingSessionId(current => current === renamingSessionId ? undefined : current)} />
      )}
      {rewind && rewind.sid === selected && view?.session.timelineRevision === rewind.input.timelineRevision && (
        <SessionRewindDialog key={rewind.input.requestId}
          blocked={view.session.seq === rewind.input.expectedSeq ? rewindBlocked : sessionTimelineChanged}
          onConfirm={async () => {
            if (sendingRef.current || uploadAbort.current || runtime.accountKey() !== owner || runtime.auth.store.getSnapshot().user?.role !== auth.user?.role) {
              throw new ProductHttpError(409, 'SESSION_BUSY', '当前不能回退。')
            }
            await runtime.agent.rewind(rewind.sid, rewind.input)
          }}
          onClose={() => setRewind(current => current === rewind ? undefined : current)} />
      )}
    </section>
  )
}
