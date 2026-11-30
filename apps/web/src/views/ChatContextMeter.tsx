import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { IconChevronDownOutlineMedium } from '@physicsos/ui-kit'
import type { ContextItemInput, ContextScope, MemoryMode } from '../api/python-learning.ts'
import {
  BUILTIN_EXPERIMENT_CONTEXTS,
  BUILTIN_TOPIC_CONTEXTS,
  CONTEXT_SCOPE_OPTIONS,
  formatTokenCount,
  type ChatContextStats,
} from './chat-context.ts'
import css from './ChatContextMeter.module.css'

export interface ChatContextMeterProps {
  readonly stats: ChatContextStats
  readonly scope: ContextScope
  readonly memoryMode?: MemoryMode
  readonly memoryModeDisabled?: boolean
  readonly selectedItems: readonly ContextItemInput[]
  readonly availableSessions?: readonly ContextItemInput[]
  readonly availableProjects?: readonly ContextItemInput[]
  readonly modelName?: string
  readonly side?: 'top' | 'bottom'
  readonly canFork?: boolean
  readonly onChangeScope: (scope: ContextScope) => void
  readonly onChangeMemoryMode?: (mode: MemoryMode | undefined) => void
  readonly onToggleItem: (item: ContextItemInput) => void
  readonly onClearItems: () => void
  readonly onFork?: () => void
  readonly onNewChat?: () => void
}

type CategoryTab = 'all' | 'experiment' | 'topic' | 'session' | 'project'

const CATEGORY_TABS: readonly { readonly id: CategoryTab; readonly label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'experiment', label: '实验' },
  { id: 'topic', label: '专题' },
  { id: 'session', label: '对话' },
  { id: 'project', label: '工作区' },
]

const KIND_BADGE: Record<ContextItemInput['kind'], string> = {
  experiment: '实验',
  topic: '专题',
  session: '对话',
  project: '工作区',
  scene: '场景',
  memory: '记忆',
  skill: '技能',
}

/**
 * Allows selecting conversation context scope (auto / full / single) and attaching
 * experiments, physics topics, prior conversations, and workspaces into agent context.
 */
export function ChatContextMeter({
  stats,
  scope,
  memoryMode,
  memoryModeDisabled,
  selectedItems,
  availableSessions = [],
  availableProjects = [],
  modelName,
  side = 'top',
  canFork = false,
  onChangeScope,
  onChangeMemoryMode,
  onToggleItem,
  onClearItems,
  onFork,
  onNewChat,
}: ChatContextMeterProps) {
  const [open, setOpen] = useState(false)
  const [tab, setTab] = useState<CategoryTab>('all')
  const [query, setQuery] = useState('')
  const [popStyle, setPopStyle] = useState<CSSProperties | undefined>(undefined)
  const popoverId = useId()
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)

  const reposition = useCallback(() => {
    const trigger = triggerRef.current
    if (!trigger) return
    const rect = trigger.getBoundingClientRect()
    const vw = window.innerWidth
    const vh = window.innerHeight
    const margin = 12
    const gap = 8
    const popW = Math.min(356, vw - margin * 2)
    const left = Math.max(margin, Math.min(rect.right - popW, vw - popW - margin))
    const spaceAbove = rect.top - margin - gap
    const spaceBelow = vh - rect.bottom - margin - gap
    const preferBottom = side === 'bottom'
    const openBelow = preferBottom
      ? spaceBelow >= 280 || spaceBelow >= spaceAbove
      : spaceAbove < 280 && spaceBelow > spaceAbove
    if (openBelow) {
      setPopStyle({
        position: 'fixed',
        top: Math.round(rect.bottom + gap),
        bottom: 'auto',
        left: Math.round(left),
        right: 'auto',
        width: popW,
        maxHeight: Math.max(0, Math.floor(spaceBelow)),
      })
    } else {
      setPopStyle({
        position: 'fixed',
        bottom: Math.round(vh - rect.top + gap),
        top: 'auto',
        left: Math.round(left),
        right: 'auto',
        width: popW,
        maxHeight: Math.max(0, Math.floor(spaceAbove)),
      })
    }
  }, [side])

  useLayoutEffect(() => {
    if (!open) return
    reposition()
    popoverRef.current?.focus({ preventScroll: true })
  }, [open, reposition])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as Node
      if (rootRef.current?.contains(target) || popoverRef.current?.contains(target)) return
      setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setOpen(false)
        triggerRef.current?.focus()
      }
    }
    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', reposition)
    window.addEventListener('scroll', reposition, true)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', reposition)
      window.removeEventListener('scroll', reposition, true)
    }
  }, [open, reposition])

  const selectedKeys = useMemo(
    () => new Set(selectedItems.map(item => `${item.kind}:${item.id}`)),
    [selectedItems],
  )

  const candidates = useMemo(() => {
    const combined: ContextItemInput[] = [
      ...BUILTIN_TOPIC_CONTEXTS,
      ...BUILTIN_EXPERIMENT_CONTEXTS,
      ...availableSessions,
      ...availableProjects,
    ]
    const needle = query.trim().toLowerCase()
    return combined.filter(item => {
      if (tab !== 'all' && item.kind !== tab) return false
      if (!needle) return true
      return item.title.toLowerCase().includes(needle)
        || (item.summary?.toLowerCase().includes(needle) ?? false)
        || item.id.toLowerCase().includes(needle)
    })
  }, [availableSessions, availableProjects, tab, query])

  const scopeMeta = CONTEXT_SCOPE_OPTIONS.find(o => o.id === scope) ?? CONTEXT_SCOPE_OPTIONS[0]!
  const estimate = formatTokenCount(stats.estimatedTokens)
  const triggerText = selectedItems.length > 0
    ? `上下文 · ${selectedItems.length} 项`
    : scope === 'auto' ? '上下文' : `上下文 · ${scopeMeta.shortLabel}`
  const memoryOff = memoryMode === 'off'
  const summaryTitle = `选择上下文（${scopeMeta.label}；已选 ${selectedItems.length} 项${memoryOff ? '；本轮不使用长期记忆' : ''}）`

  const popoverNode = open ? (
    <div
      ref={popoverRef}
      id={popoverId}
      className={css.popover}
      style={popStyle}
      role="dialog"
      aria-label="选择上下文"
      tabIndex={-1}
      data-context-popover
    >
      <div className={css.popHeader}>
        <span className={css.popTitle}>上下文选择</span>
        <span className={css.popBadge}>本地估算：{estimate} tokens</span>
      </div>

      <div className={css.scopeSection}>
        <div className={css.sectionLabel}>对话历史范围</div>
        <div className={css.scopeGroup} role="radiogroup" aria-label="对话上下文模式">
          {CONTEXT_SCOPE_OPTIONS.map(option => {
            const active = option.id === scope
            return (
              <button
                key={option.id}
                type="button"
                role="radio"
                aria-checked={active}
                className={`${css.scopeBtn} ${active ? css.scopeBtnActive : ''}`}
                title={option.desc}
                onClick={() => { onChangeScope(option.id) }}
              >
                {option.shortLabel}
              </button>
            )
          })}
        </div>
        <p className={css.scopeHint}>{scopeMeta.desc}</p>
      </div>

      {(onChangeMemoryMode || memoryOff) && (
        <div className={css.scopeSection}>
          <label className={css.sectionLabel} title="不读取或写入长期记忆，不改变对话历史范围">
            <input type="checkbox" checked={memoryOff} disabled={!onChangeMemoryMode || memoryModeDisabled}
              onChange={event => onChangeMemoryMode?.(event.currentTarget.checked ? 'off' : undefined)} /> 本轮不使用长期记忆
          </label>
        </div>
      )}

      <div className={css.pickerSection}>
        <div className={css.pickerHeader}>
          <span className={css.sectionLabel}>挂载参考上下文（可多选，上限 8 项）</span>
          {selectedItems.length > 0 && (
            <button type="button" className={css.clearLink} onClick={onClearItems}>
              清空已选
            </button>
          )}
        </div>
        <input
          type="search"
          className={css.searchInput}
          placeholder="搜索实验、物理专题、历史对话或工作区…"
          value={query}
          onChange={event => { setQuery(event.currentTarget.value) }}
          aria-label="搜索上下文"
        />
        <div className={css.tabs} role="tablist" aria-label="上下文分类">
          {CATEGORY_TABS.map(item => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              className={`${css.tabBtn} ${tab === item.id ? css.tabBtnActive : ''}`}
              onClick={() => { setTab(item.id) }}
            >
              {item.label}
            </button>
          ))}
        </div>
        <ul className={css.optionList}>
          {candidates.length === 0 ? (
            <li className={css.emptyState}>未找到匹配的上下文项</li>
          ) : candidates.map(item => {
            const key = `${item.kind}:${item.id}`
            const checked = selectedKeys.has(key)
            const disabled = !checked && selectedItems.length >= 8
            return (
              <li key={key}>
                <button
                  type="button"
                  className={`${css.optionRow} ${checked ? css.optionRowChecked : ''}`}
                  aria-pressed={checked}
                  disabled={disabled}
                  onClick={() => { onToggleItem(item) }}
                >
                  <span className={css.optionCheck} aria-hidden="true">{checked ? '✓' : '+'}</span>
                  <span className={css.optionMain}>
                    <span className={css.optionTop}>
                      <span className={css.kindTag}>{KIND_BADGE[item.kind]}</span>
                      <span className={css.optionTitle}>{item.title}</span>
                    </span>
                    {item.summary && <span className={css.optionDesc}>{item.summary}</span>}
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      </div>

      <div className={css.footer}>
        <span className={css.footerMeta}>
          {stats.turns} 轮 · {modelName || '默认模型'}
        </span>
        <div className={css.footerActions}>
          {canFork && onFork && (
            <button type="button" className={css.footerLink} onClick={() => { setOpen(false); onFork() }}>
              创建分支
            </button>
          )}
          {onNewChat && (
            <button type="button" className={css.footerLink} onClick={() => { setOpen(false); onNewChat() }}>
              新上下文
            </button>
          )}
        </div>
      </div>
    </div>
  ) : null

  return (
    <div className={css.root} ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className={`${css.trigger} ${selectedItems.length > 0 || scope !== 'auto' || memoryOff ? css.triggerActive : ''}`}
        aria-label={summaryTitle}
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        aria-haspopup="dialog"
        title={summaryTitle}
        onClick={() => setOpen(!open)}
      >
        <span className={css.triggerLabel}>{memoryOff ? '本轮记忆关闭' : triggerText}</span>
        <IconChevronDownOutlineMedium size={11} />
      </button>

      {popoverNode && typeof document !== 'undefined' ? createPortal(popoverNode, document.body) : popoverNode}
    </div>
  )
}
