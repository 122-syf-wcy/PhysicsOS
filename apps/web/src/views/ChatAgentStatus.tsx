import { useEffect, useState } from 'react'
import type { LiveStageStep, LiveToolStep } from '../agent/python-model.ts'
import type { ExecutionStatus } from '../api/python-learning.ts'
import css from './ChatAgentStatus.module.css'

type IpMood = 'think' | 'solve' | 'write' | 'sad'

const executionLabels: Record<ExecutionStatus, string> = {
  running: '运行中', done: '执行完成', failed: '执行失败', timeout: '超时', unavailable: '不可用', warn: '警告',
  pending: '等待中', cancelled: '已取消', skipped: '已跳过', unknown: '状态未知',
}
export function executionLabel(status: string | undefined): string {
  return status && Object.hasOwn(executionLabels, status) ? executionLabels[status as ExecutionStatus] : executionLabels.unknown
}

function ToolTrace({ tools }: { tools: readonly LiveToolStep[] }) {
  return <ul className={css.traceList}>{tools.map((item, idx) => (
    <li key={`${item.name}:${idx}`} className={css.traceItem} data-execution-status={item.status}>
      <span className={css.traceLabel}>{item.label} · {executionLabel(item.status)}</span>
      {item.detail && <span className={css.traceDetail}>{item.detail}</span>}
    </li>
  ))}</ul>
}

interface StageSpec {
  readonly mood: IpMood
  readonly defaultText: string
}

const STAGE_SPEC: Record<string, StageSpec> = {
  connecting: { mood: 'think', defaultText: '正在连接物理助教' },
  retrying: { mood: 'think', defaultText: '主线路较慢，正在切换备用线路' },
  thinking: { mood: 'think', defaultText: '正在思考分析问题' },
  searching: { mood: 'solve', defaultText: '正在检索参考资料' },
  solving: { mood: 'solve', defaultText: '正在调用物理工具求解与验证' },
  writing: { mood: 'write', defaultText: '正在撰写回答' },
}

export function formatElapsedCompact(ms: number): string {
  const safeMs = Math.max(0, ms)
  if (safeMs < 60_000) return `${(safeMs / 1000).toFixed(1)}s`
  const totalSec = Math.floor(safeMs / 1000)
  const mins = Math.floor(totalSec / 60)
  const secs = totalSec % 60
  return `${mins}分${secs}秒`
}

export interface ChatAgentStatusProps {
  readonly mode: 'active' | 'done' | 'failed'
  readonly stage?: string
  readonly statusText?: string
  readonly startedAt?: number
  readonly elapsedMs?: number
  readonly steps?: readonly LiveStageStep[]
  readonly tools?: readonly LiveToolStep[]
  readonly failedMessage?: string
  readonly onRetry?: () => void
}

/**
 * Borderless ChatGPT/DSH-style inline AI status line with subtle IP character avatar,
 * luminous shimmer text sweep, and expandable tool/step trace (no heavy bordered card box).
 */
export function ChatAgentStatus({
  mode,
  stage,
  statusText,
  startedAt,
  elapsedMs,
  steps = [],
  tools = [],
  failedMessage,
  onRetry,
}: ChatAgentStatusProps) {
  const [fallbackStart] = useState(() => Date.now())
  const origin = startedAt ?? fallbackStart
  const [now, setNow] = useState(() => Date.now())
  const [userExpanded, setExpanded] = useState<boolean>()
  const problemCount = tools.filter(t => !['done', 'running', 'pending'].includes(t.status)).length
  const expanded = userExpanded ?? (problemCount > 0 || (mode === 'active' && tools.some(t => t.status === 'running')))

  useEffect(() => {
    if (mode !== 'active') return
    setNow(Date.now())
    const timer = window.setInterval(() => { setNow(Date.now()) }, 100)
    return () => { window.clearInterval(timer) }
  }, [mode, origin])

  if (mode === 'done') {
    if (tools.length === 0 && !elapsedMs) return null
    const summaryParts = ['答复已生成']
    if (elapsedMs && elapsedMs > 0) summaryParts.push(`用时 ${formatElapsedCompact(elapsedMs)}`)
    if (tools.length > 0) summaryParts.push(`已调用 ${tools.length} 项工具`)
    if (problemCount > 0) summaryParts.push(`${problemCount} 项需查看`)
    return (
      <div className={css.doneWrap} data-ai-status="done">
        <button
          type="button"
          className={css.doneTrigger}
          aria-expanded={expanded}
          disabled={tools.length === 0}
          onClick={() => { if (tools.length > 0) setExpanded(!expanded) }}
        >
          <span>{summaryParts.join(' · ')}</span>
          {tools.length > 0 && <span className={`${css.chevron} ${expanded ? css.chevronOpen : ''}`} aria-hidden="true">⌄</span>}
        </button>
        {expanded && tools.length > 0 && <ToolTrace tools={tools} />}
      </div>
    )
  }

  const failed = mode === 'failed'
  const spec = STAGE_SPEC[stage ?? 'connecting'] ?? STAGE_SPEC.connecting!
  const mood: IpMood = failed ? 'sad' : spec.mood
  const iconBase = `/physicsos/mascot/ai-status/${mood}`
  const rawLabel = failed
    ? (failedMessage || '本次运行未完成，请重试。')
    : (statusText || spec.defaultText).replace(/[….]+$/, '')

  if (failed) {
    return (
      <div className={css.inlineRow} role="status" aria-live="polite" data-ai-status="failed" data-mood="sad">
        <picture className={css.avatarWrap} data-mood="sad" aria-hidden="true">
          <source type="image/webp" srcSet={`${iconBase}.webp`} />
          <img className={css.avatarImg} src={`${iconBase}.png`} width={28} height={28} alt="" draggable={false} />
        </picture>
        <span className={css.failedText}>{rawLabel}</span>
        {onRetry && (
          <button type="button" className={css.retryLink} onClick={onRetry}>
            重试
          </button>
        )}
      </div>
    )
  }

  const hasTrace = tools.length > 0
  const previousSteps = steps.slice(0, -1).filter(step => step.stage !== 'connecting' && (step.text || STAGE_SPEC[step.stage]))
  return (
    <div className={css.activeWrap} role="status" aria-live="polite" data-ai-status={stage ?? 'connecting'} data-mood={mood}>
      {previousSteps.length > 0 && <ol className={css.traceList} aria-label="本轮执行进展" role="list">
        {previousSteps.map(({ stage, text, at }, idx) => (
          <li className={css.traceItem} key={`${at}:${stage}:${idx}`}>
            <span className={css.traceDetail}>{(text || STAGE_SPEC[stage]!.defaultText).replace(/[….]+$/, '')}</span>
          </li>
        ))}
      </ol>}
      <div className={css.inlineRow}>
        <picture className={css.avatarWrap} data-mood={mood} aria-hidden="true">
          <source type="image/webp" srcSet={`${iconBase}.webp`} />
          <img className={css.avatarImg} src={`${iconBase}.png`} width={28} height={28} alt="" draggable={false} />
        </picture>
        <button
          type="button"
          className={css.shimmerTrigger}
          aria-expanded={hasTrace ? expanded : undefined}
          onClick={() => { if (hasTrace) setExpanded(!expanded) }}
        >
          <span className={css.shimmerText}>{rawLabel}</span>
          <span className={css.pulseDots} aria-hidden="true"><i /><i /><i /></span>
          <span className={css.timer}>{formatElapsedCompact(now - origin)}</span>
          {hasTrace && <span className={`${css.chevron} ${expanded ? css.chevronOpen : ''}`} aria-hidden="true">⌄</span>}
        </button>
      </div>

      {hasTrace && expanded && <ToolTrace tools={tools} />}
    </div>
  )
}
