import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react'
import {
  IconChevronDownOutlineMedium, IconCodeOutlineMedium, IconFolderOpenOutlineMedium, IconGaugeOutlineMedium, IconGlobeOutlineMedium,
  IconMicrophoneOutlineMedium, IconPlusOutlineMedium, IconStopFillMedium,
} from '@physicsos/ui-kit'
import { IconPhysicsLab } from '@product/icons/physics-icons.tsx'
import type { ProductAttachment } from '@physicsos/product-contracts'
import {
  agentOsApi,
  type AgentCustomizationItem,
  type AutonomyMode,
  type ReasoningEffort,
} from '../api/agent-os.ts'
import type { ContextItemInput, ContextScope, MemoryMode, ProductModel } from '../api/python-learning.ts'
import { useSource } from '../kernel/observable.ts'
import type { ProductRuntime } from '../product-runtime.ts'
import { ChatContextMeter } from './ChatContextMeter.tsx'
import { BUILTIN_TOPIC_CONTEXTS, contextWindowChoices, type ChatContextStats } from './chat-context.ts'
import css from './AgentComposer.module.css'

export interface SlashCommandSpec {
  readonly command: string
  readonly label: string
  readonly description: string
}

export const SLASH_COMMANDS: readonly SlashCommandSpec[] = [
  { command: '/visualize', label: '生成演示', description: '将题目和所选附件交给演示助手' },
  { command: '/visualize-code', label: 'Three.js 作品', description: '生成可查看源码的 Three.js 场景' },
  { command: '/plan', label: '规划执行', description: '先输出结构化分步计划，再逐步求解与验证' },
  { command: '/lab', label: '启动 3D 实验', description: '匹配并直接弹出可交互的 3D 物理实验室卡片' },
  { command: '/verify', label: '守恒与量纲审校', description: '启动物理沙箱数值复核 + Critic 独立审校' },
  { command: '/quiz', label: '分层训练题', description: '按当前专题与薄弱点生成 2–3 道变式物理题' },
  { command: '/review', label: '记忆与错题复盘', description: '结合跨会话长期记忆梳理薄弱点与学习建议' },
  { command: '/eval', label: '打开评测基准', description: '跳转到 Agent Evaluation 物理评测面板' },
]

const AUTONOMY_META: Record<AutonomyMode, { label: string; desc: string }> = {
  turbo: { label: 'Turbo', desc: '全自主多步规划、子 Agent 协作与 Critic 审校' },
  auto: { label: 'Auto', desc: '按需自动调用物理沙箱、实验与联网工具' },
  plan: { label: 'Plan', desc: '先制定清晰步骤清单，再分步执行验证' },
  fast: { label: 'Fast', desc: '快速响应，精简工具轮次' },
}

const EFFORT_STOPS = ['low', 'medium', 'high', 'extra_high'] as const
const EFFORT_LABELS: Record<ReasoningEffort, string> = {
  low: '快速',
  medium: '标准',
  high: '深入',
  extra_high: '极深',
}

export interface AgentComposerProps {
  readonly runtime: ProductRuntime
  readonly draft: string
  readonly onDraftChange: (value: string) => void
  readonly attachments: readonly ProductAttachment[]
  readonly onRemoveAttachment: (id: string) => void
  readonly onUploadFiles: (files: FileList) => void
  readonly uploading: boolean
  readonly running: boolean
  readonly disabled: boolean
  readonly contextScope: ContextScope
  readonly onContextScopeChange: (scope: ContextScope) => void
  readonly memoryMode?: MemoryMode
  readonly onMemoryModeChange: (mode: MemoryMode | undefined) => void
  readonly contextItems: readonly ContextItemInput[]
  readonly onToggleContextItem: (item: ContextItemInput) => void
  readonly onClearContextItems: () => void
  readonly contextEstimate: ChatContextStats
  readonly problemPicker?: ReactNode
  readonly searchEnabled: boolean
  readonly onToggleSearch: () => void
  readonly models: readonly ProductModel[]
  readonly activeModelId?: string
  readonly onSelectModel: (id: string) => void
  readonly contextWindowTokens?: number
  readonly onContextWindowChange: (tokens: number | undefined) => void
  readonly autonomyMode: AutonomyMode
  readonly onAutonomyModeChange: (mode: AutonomyMode) => void
  readonly reasoningEffort: ReasoningEffort
  readonly onReasoningEffortChange: (effort: ReasoningEffort) => void
  readonly slashCommand: string | null
  readonly canVisualizeCode?: boolean
  readonly onSlashCommandChange: (cmd: string | null) => void
  readonly splitPaneOpen: boolean
  readonly splitPaneBadge?: boolean
  readonly onToggleSplitPane: () => void
  readonly onSubmit: (e?: FormEvent) => void
  readonly onStop: () => void
}

interface MentionCandidate {
  readonly item: ContextItemInput
  readonly badge: string
}

function ReasoningSlider({ value, disabled, onChange }: {
  readonly value: ReasoningEffort
  readonly disabled: boolean
  readonly onChange: (effort: ReasoningEffort) => void
}) {
  const id = useId()
  const step = EFFORT_STOPS.indexOf(value)
  const last = EFFORT_STOPS.length - 1
  return <div className={css.reasoningControl}>
    <div className={css.reasoningHeading}>
      <label htmlFor={id}>思考程度</label>
      <span aria-hidden="true">{EFFORT_LABELS[value]}</span>
    </div>
    <div className={css.reasoningRail}>
      <div className={css.reasoningTrack} aria-hidden="true">
        <span className={css.reasoningFill} style={{ width: `${100 * step / last}%` }} />
        <div className={css.reasoningStops}>
          {EFFORT_STOPS.map((effort, index) => <span key={effort} data-reached={index <= step} />)}
        </div>
      </div>
      <input id={id} className={css.reasoningSlider} type="range" min={0} max={last} step={1}
        value={step} aria-valuetext={EFFORT_LABELS[value]} disabled={disabled}
        onChange={event => {
          const effort = EFFORT_STOPS[event.currentTarget.valueAsNumber]
          if (effort !== undefined) onChange(effort)
        }} />
    </div>
    <div className={css.reasoningLabels} aria-hidden="true">
      {EFFORT_STOPS.map(effort => <span key={effort} data-active={effort === value}>{EFFORT_LABELS[effort]}</span>)}
    </div>
  </div>
}

export function AgentComposer(props: AgentComposerProps) {
  const {
    runtime,
    draft,
    onDraftChange,
    attachments,
    onRemoveAttachment,
    onUploadFiles,
    uploading,
    running,
    disabled,
    contextScope,
    onContextScopeChange,
    memoryMode,
    onMemoryModeChange,
    contextItems,
    onToggleContextItem,
    onClearContextItems,
    contextEstimate,
    problemPicker,
    searchEnabled,
    onToggleSearch,
    models,
    activeModelId,
    onSelectModel,
    contextWindowTokens,
    onContextWindowChange,
    autonomyMode,
    onAutonomyModeChange,
    reasoningEffort,
    onReasoningEffortChange,
    slashCommand,
    canVisualizeCode = false,
    onSlashCommandChange,
    splitPaneOpen,
    splitPaneBadge,
    onToggleSplitPane,
    onSubmit,
    onStop,
  } = props

  const projects = useSource(runtime.projects)
  const selectedProjectId = useSource(runtime.selectedProject)
  const agentState = useSource(runtime.agent)
  const canVisualize = runtime.agent.canAuthorVisualizations()

  const fileInputRef = useRef<HTMLInputElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const modelTriggerRef = useRef<HTMLButtonElement>(null)
  const modelMenuId = useId()
  const [openMenu, setOpenMenu] = useState<'project' | 'model' | 'autonomy' | null>(null)
  const [activeIndex, setActiveIndex] = useState(0)
  const [listening, setListening] = useState(false)
  const [memoryReferences, setMemoryReferences] = useState<readonly ContextItemInput[]>([])
  const [skills, setSkills] = useState<readonly AgentCustomizationItem[]>([])
  const [experiments, setExperiments] = useState<readonly { id: string; title: string; summary: string }[]>([])

  useEffect(() => {
    let alive = true
    void Promise.all([
      agentOsApi.listCustomizations('skill').catch(() => []),
      agentOsApi.experiments().catch(() => []),
    ]).then(([sks, exps]) => {
      if (!alive) return
      setSkills(sks.filter(s => s.enabled))
      setExperiments(exps)
    })
    return () => { alive = false }
  }, [])

  useEffect(() => {
    const el = textareaRef.current
    if (!el || globalThis.CSS?.supports?.('field-sizing', 'content')) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [draft])

  // Close dropdown menus on outside click
  useEffect(() => {
    if (!openMenu) return
    const onDocClick = () => setOpenMenu(null)
    window.addEventListener('click', onDocClick)
    return () => window.removeEventListener('click', onDocClick)
  }, [openMenu])

  // Detect active `@mention` or `/command` trigger at the end of draft
  const triggerState = useMemo(() => {
    const slashMatch = /(?:^|\s)(\/[a-zA-Z0-9_-]*)$/.exec(draft)
    if (slashMatch && slashMatch[1] !== undefined) {
      return { kind: 'slash' as const, query: slashMatch[1].toLowerCase(), raw: slashMatch[1] }
    }
    const atMatch = /(?:^|\s)@([^\s@]*)$/.exec(draft)
    if (atMatch && atMatch[1] !== undefined) {
      return { kind: 'mention' as const, query: atMatch[1].toLowerCase(), raw: `@${atMatch[1]}` }
    }
    return null
  }, [draft])

  const canMentionMemory = triggerState?.kind === 'mention' && memoryMode !== 'off'
  useEffect(() => {
    setMemoryReferences([])
    if (!canMentionMemory) return
    const controller = new AbortController()
    void agentOsApi.listMemories({ projectId: selectedProjectId }, controller.signal).then(items => {
      if (controller.signal.aborted) return
      setMemoryReferences(items.filter(m => !m.projectId || m.projectId === selectedProjectId).map(m => ({ kind: 'memory', id: m.id, title: m.title,
        ...(m.version === undefined ? {} : { memoryVersion: m.version }),
      })))
    }).catch(() => {})
    return () => controller.abort()
  }, [canMentionMemory, selectedProjectId])

  const slashMatches = useMemo(() => {
    if (triggerState?.kind !== 'slash') return []
    return SLASH_COMMANDS.filter(
      c => (canVisualize || c.command !== '/visualize') && (canVisualize && canVisualizeCode || c.command !== '/visualize-code')
        && (c.command.includes(triggerState.query) || c.label.includes(triggerState.query.slice(1))),
    )
  }, [triggerState, canVisualize, canVisualizeCode])

  const mentionMatches = useMemo<readonly MentionCandidate[]>(() => {
    if (triggerState?.kind !== 'mention') return []
    const q = triggerState.query
    const all: MentionCandidate[] = [
      ...experiments.map(exp => ({
        item: { kind: 'experiment' as const, id: exp.id, title: exp.title, summary: exp.summary },
        badge: '3D 实验',
      })),
      ...skills.map(sk => ({
        item: { kind: 'skill' as const, id: sk.slug, title: sk.name, summary: sk.description },
        badge: '技能 Skill',
      })),
      ...(canMentionMemory ? memoryReferences : []).map(item => ({
        item,
        badge: '长期记忆',
      })),
      ...BUILTIN_TOPIC_CONTEXTS.map(tp => ({
        item: { kind: 'topic' as const, id: tp.id, title: tp.title, summary: tp.summary },
        badge: '物理专题',
      })),
      ...projects.map(p => ({
        item: { kind: 'project' as const, id: p.id, title: p.title },
        badge: '项目',
      })),
    ]
    if (!q) return all.slice(0, 10)
    return all
      .filter(
        c =>
          c.item.title.toLowerCase().includes(q) ||
          c.item.id.toLowerCase().includes(q) ||
          (c.item.summary?.toLowerCase().includes(q) ?? false),
      )
      .slice(0, 10)
  }, [triggerState, experiments, skills, canMentionMemory, memoryReferences, projects])

  useEffect(() => {
    setActiveIndex(0)
  }, [triggerState?.kind, triggerState?.query, mentionMatches.length])

  const activeProject = projects.find(p => p.id === selectedProjectId)
  const activeModel = models.find(m => m.id === activeModelId)
  const windowChoices = contextWindowChoices(activeModel?.contextWindowTokens, contextWindowTokens)

  const pickSlash = (spec: SlashCommandSpec): void => {
    const cleaned = draft.replace(/(?:^|\s)\/[a-zA-Z0-9_-]*$/, '').trimStart()
    onDraftChange(cleaned)
    if (spec.command === '/eval') {
      runtime.openSurface('customizations')
      return
    }
    onSlashCommandChange(spec.command === '/visualize' || spec.command === '/visualize-code' ? spec.command.slice(1) : spec.command)
    textareaRef.current?.focus()
  }

  const pickMention = (cand: MentionCandidate): void => {
    if (cand.item.kind === 'memory' && memoryMode === 'off') return
    const cleaned = draft.replace(/(?:^|\s)@[^\s@]*$/, '').trimEnd()
    onDraftChange(cleaned ? `${cleaned} ` : '')
    if (!contextItems.some(i => i.kind === cand.item.kind && i.id === cand.item.id)) {
      onToggleContextItem(cand.item)
    }
    textareaRef.current?.focus()
  }

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    const listLen = triggerState?.kind === 'slash' ? slashMatches.length : triggerState?.kind === 'mention' ? mentionMatches.length : 0
    if (listLen > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setActiveIndex(i => (i + 1) % listLen)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setActiveIndex(i => (i - 1 + listLen) % listLen)
        return
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault()
        if (triggerState?.kind === 'slash' && slashMatches[activeIndex]) {
          pickSlash(slashMatches[activeIndex])
        } else if (triggerState?.kind === 'mention' && mentionMatches[activeIndex]) {
          pickMention(mentionMatches[activeIndex])
        }
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        onDraftChange(draft.replace(/(?:^|\s)(?:\/[a-zA-Z0-9_-]*|@[^\s@]*)$/, ''))
        return
      }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      if ((draft.trim() || attachments.length > 0) && !disabled && !uploading) onSubmit()
    }
  }

  const toggleVoice = (): void => {
    const w = window as unknown as { SpeechRecognition?: new () => unknown; webkitSpeechRecognition?: new () => unknown }
    const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition
    if (!Ctor) {
      runtime.notify('当前浏览器暂不支持语音转写，请直接输入文字。', true)
      return
    }
    if (listening) {
      setListening(false)
      return
    }
    try {
      const rec = new Ctor() as {
        lang: string
        interimResults: boolean
        onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null
        onerror: (() => void) | null
        onend: (() => void) | null
        start: () => void
      }
      rec.lang = 'zh-CN'
      rec.interimResults = false
      rec.onresult = ev => {
        const transcript = ev.results[0]?.[0]?.transcript?.trim()
        if (transcript) onDraftChange(draft ? `${draft} ${transcript}` : transcript)
      }
      rec.onerror = () => setListening(false)
      rec.onend = () => setListening(false)
      setListening(true)
      rec.start()
    } catch {
      setListening(false)
    }
  }

  return (
    <div className={css.composerShell}>
      {/* Live / Slash Command or @ Mention Popover */}
      {triggerState?.kind === 'slash' && slashMatches.length > 0 && (
        <div className={css.popover} role="listbox" aria-label="快捷指令">
          <div className={css.popoverHeader}>Agent 快捷指令（↑↓ 选择，Enter 确认）</div>
          {slashMatches.map((spec, idx) => (
            <button
              key={spec.command}
              type="button"
              className={`${css.popoverItem} ${idx === activeIndex ? css.popoverItemActive : ''}`}
              onMouseDown={e => { e.preventDefault(); pickSlash(spec) }}
            >
              <div className={css.popoverMain}>
                <span className={css.popoverTitle}>{spec.command} · {spec.label}</span>
                <span className={css.popoverDesc}>{spec.description}</span>
              </div>
              <span className={css.popoverKind}>指令</span>
            </button>
          ))}
        </div>
      )}

      {triggerState?.kind === 'mention' && mentionMatches.length > 0 && (
        <div className={css.popover} role="listbox" aria-label="引用上下文">
          <div className={css.popoverHeader}>{memoryMode === 'off' ? '引用实验、技能或项目（@）' : '引用实验、技能、长期记忆或项目（@）'}</div>
          {mentionMatches.map((cand, idx) => (
            <button
              key={`${cand.item.kind}:${cand.item.id}`}
              type="button"
              className={`${css.popoverItem} ${idx === activeIndex ? css.popoverItemActive : ''}`}
              onMouseDown={e => { e.preventDefault(); pickMention(cand) }}
            >
              <div className={css.popoverMain}>
                <span className={css.popoverTitle}>{cand.item.title}</span>
                {cand.item.summary && <span className={css.popoverDesc}>{cand.item.summary}</span>}
              </div>
              <span className={css.popoverKind}>{cand.badge}</span>
            </button>
          ))}
        </div>
      )}

      <form className={css.frame} onSubmit={onSubmit} data-agent-composer>
        <div className={css.topBar}>
          <div className={css.topLeft}>
            <div className={css.menuWrap} onClick={e => e.stopPropagation()}>
              <button
                type="button"
                className={css.topBtn}
                aria-expanded={openMenu === 'project'}
                onClick={() => setOpenMenu(m => (m === 'project' ? null : 'project'))}
              >
                <IconFolderOpenOutlineMedium size={14} />
                <span className={css.topBtnLabel}>{activeProject?.title ?? 'PhysicsOS'}</span>
                <IconChevronDownOutlineMedium size={11} />
              </button>
              {openMenu === 'project' && (
                <div className={css.dropdown}>
                  <div className={css.dropdownGroup}>切换项目工作区</div>
                  <button
                    type="button"
                    className={`${css.dropdownItem} ${!selectedProjectId ? css.dropdownItemSelected : ''}`}
                    onClick={() => { runtime.startConversation(); setOpenMenu(null) }}
                  >
                    <span>PhysicsOS（默认）</span>
                    <span className={css.dropdownSub}>通用物理探究空间</span>
                  </button>
                  {projects.map(p => (
                    <button
                      key={p.id}
                      type="button"
                      className={`${css.dropdownItem} ${selectedProjectId === p.id ? css.dropdownItemSelected : ''}`}
                      onClick={() => { void runtime.selectWorkspace(p.id); setOpenMenu(null) }}
                    >
                      <span>{p.title}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
            {problemPicker}
          </div>
          <div className={css.topRight}>
            <ChatContextMeter
              stats={contextEstimate}
              scope={contextScope}
              memoryMode={memoryMode}
              memoryModeDisabled={disabled}
              selectedItems={contextItems}
              availableSessions={agentState.sessions
                .filter(s => s.id !== agentState.selected && !s.archived)
                .slice(0, 12)
                .map(s => ({ kind: 'session' as const, id: s.id, title: s.title }))}
              availableProjects={projects.map(p => ({ kind: 'project' as const, id: p.id, title: p.title }))}
              modelName={activeModel?.name ?? activeModelId}
              onChangeScope={onContextScopeChange}
              onChangeMemoryMode={onMemoryModeChange}
              onToggleItem={onToggleContextItem}
              onClearItems={onClearContextItems}
            />
            {canVisualize && <button type="button" className={`${css.topBtn} ${slashCommand === 'visualize' ? css.ctrlBtnOn : ''}`}
              aria-label="生成演示" aria-pressed={slashCommand === 'visualize'} title="生成演示" disabled={disabled}
              onClick={() => onSlashCommandChange(slashCommand === 'visualize' ? null : 'visualize')}>
              <IconPhysicsLab size={15} /><span className={css.optionalLabel}>演示</span>
            </button>}
            {canVisualize && canVisualizeCode && <button type="button" className={`${css.topBtn} ${slashCommand === 'visualize-code' ? css.ctrlBtnOn : ''}`}
              aria-label="Three.js 作品" aria-pressed={slashCommand === 'visualize-code'} title="Three.js 作品" disabled={disabled}
              onClick={() => onSlashCommandChange(slashCommand === 'visualize-code' ? null : 'visualize-code')}>
              <IconCodeOutlineMedium size={15} /><span className={css.optionalLabel}>Three.js 作品</span>
            </button>}
            <button
              type="button"
              className={`${css.paneToggleBtn} ${splitPaneOpen ? css.paneToggleBtnActive : ''}`}
              aria-label="切换右侧分屏工作台"
              aria-pressed={splitPaneOpen}
              title="分屏工作台"
              onClick={onToggleSplitPane}
              data-toggle-split-pane
            >
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                <rect x="1.8" y="2.5" width="12.4" height="11" rx="2" />
                <line x1="10.2" y1="2.5" x2="10.2" y2="13.5" />
              </svg>
              {splitPaneBadge && !splitPaneOpen && <span className={css.paneDot} />}
            </button>
          </div>
        </div>

        {/* Mounted slash command / @ context / attachment chips */}
        {(slashCommand || contextItems.length > 0 || attachments.length > 0) && (
          <div className={css.chipsRow}>
            {slashCommand && (
              <span className={`${css.chip} ${css.slashChip}`}>
                <span>{slashCommand === 'visualize' ? '生成演示' : slashCommand === 'visualize-code' ? 'Three.js 作品' : slashCommand}</span>
                <button type="button" className={css.chipRemove} aria-label="移除快捷指令" onClick={() => onSlashCommandChange(null)}>×</button>
              </span>
            )}
            {contextItems.map(item => (
              <span key={`${item.kind}:${item.id}`} className={css.chip}>
                <span>@{item.title}</span>
                <button type="button" className={css.chipRemove} onClick={() => onToggleContextItem(item)}>×</button>
              </span>
            ))}
            {attachments.map(att => (
              <span key={att.id} className={css.chip}>
                <span>📎 {att.name}</span>
                <button type="button" className={css.chipRemove} onClick={() => onRemoveAttachment(att.id)}>×</button>
              </span>
            ))}
          </div>
        )}

        {/* Middle Text Input */}
        <div className={css.inputWrap}>
          <textarea
            ref={textareaRef}
            className={css.textarea}
            value={draft}
            onChange={e => onDraftChange(e.target.value)}
            onKeyDown={onKeyDown}
            aria-label="对话草稿"
            placeholder={slashCommand === 'visualize-code' ? '描述 Three.js 场景或粘贴要修改的作品链接…' : slashCommand === 'visualize' ? '描述想演示的现象或实验…' : '问一个物理问题…'}
            rows={1}
            disabled={disabled}
            data-composer-input
          />
        </div>

        {/* Bottom Action Tier (exact Image 2 & Image 3 layout) */}
        <div className={css.bottomBar}>
          <div className={css.bottomLeft}>
            <input
              ref={fileInputRef}
              type="file"
              hidden
              multiple
              accept="image/*,.pdf,.txt,.md,.csv,.json"
              onChange={e => {
                if (e.target.files?.length) onUploadFiles(e.target.files)
                e.target.value = ''
              }}
            />
            <button
              type="button"
              className={css.iconAction}
              aria-label="上传题目图片或文件"
              title="上传题目图片、PDF 或实验数据"
              disabled={uploading || disabled}
              onClick={() => fileInputRef.current?.click()}
            >
              <IconPlusOutlineMedium size={16} />
            </button>

            <div className={css.menuWrap} onClick={e => e.stopPropagation()} onKeyDown={event => {
              if (event.key !== 'Escape' || openMenu !== 'model') return
              event.stopPropagation()
              setOpenMenu(null)
              modelTriggerRef.current?.focus()
            }}>
              <button
                ref={modelTriggerRef}
                type="button"
                className={`${css.ctrlBtn} ${css.modelBtn}`}
                aria-expanded={openMenu === 'model'}
                aria-controls={openMenu === 'model' ? modelMenuId : undefined}
                aria-label={`模型：${activeModel?.name ?? activeModelId ?? 'PhysicsOS Agent'}，思考程度：${EFFORT_LABELS[reasoningEffort]}`}
                title={activeModel?.name ?? activeModelId ?? '选择模型'}
                onClick={() => {
                  if (openMenu === 'model') setOpenMenu(null)
                  else {
                    setOpenMenu('model')
                    void runtime.agent.refreshModels()
                  }
                }}
              >
                <span className={css.modelName}>{activeModel?.name ?? activeModelId ?? 'PhysicsOS Agent'}</span>
                <span className={css.effortTag}>{EFFORT_LABELS[reasoningEffort]}</span>
                <IconChevronDownOutlineMedium size={11} />
              </button>
              {openMenu === 'model' && (
                <div id={modelMenuId} className={`${css.dropdown} ${css.modelDropdown}`} role="group" aria-label="模型设置">
                  <div className={css.dropdownGroup}>模型</div>
                  {models.map(m => (
                    <button key={m.id} type="button" aria-pressed={m.id === activeModel?.id} disabled={disabled}
                      className={`${css.dropdownItem} ${m.id === activeModel?.id ? css.dropdownItemSelected : ''}`}
                      onClick={() => onSelectModel(m.id)}>
                      <span>{m.name}</span>
                      {m.provider && <span className={css.dropdownSub}>{m.provider}</span>}
                    </button>
                  ))}
                  <ReasoningSlider value={reasoningEffort} disabled={disabled} onChange={onReasoningEffortChange} />
                  {windowChoices.length > 0 && <label className={css.windowControl}>
                    请求窗口上限
                    <select value={contextWindowTokens ?? ''} disabled={disabled} onChange={event => {
                      const value = event.currentTarget.value
                      onContextWindowChange(value === '' ? undefined : Number(value))
                    }}>
                      <option value="">自动（服务端预算）</option>
                      {windowChoices.map(tokens => <option key={tokens} value={tokens}>{tokens.toLocaleString('zh-CN')} tokens</option>)}
                    </select>
                  </label>}
                </div>
              )}
            </div>

            <button
              type="button"
              className={`${css.ctrlBtn} ${searchEnabled ? css.ctrlBtnOn : ''}`}
              aria-label="联网"
              aria-pressed={searchEnabled}
              onClick={onToggleSearch}
              title="允许 Agent 按需联网检索"
            >
              <IconGlobeOutlineMedium size={14} />
              <span className={css.optionalLabel}>联网</span>
            </button>
          </div>

          <div className={css.bottomRight}>
            <div className={css.menuWrap} onClick={e => e.stopPropagation()}>
              <button
                type="button"
                className={css.ctrlBtn}
                aria-expanded={openMenu === 'autonomy'}
                aria-label={`执行模式：${AUTONOMY_META[autonomyMode].label}`}
                title={`执行模式：${AUTONOMY_META[autonomyMode].label}`}
                onClick={() => setOpenMenu(m => (m === 'autonomy' ? null : 'autonomy'))}
                data-autonomy-trigger
              >
                <IconGaugeOutlineMedium size={14} />
                <span className={css.optionalLabel}>{AUTONOMY_META[autonomyMode].label}</span>
                <IconChevronDownOutlineMedium size={11} />
              </button>
              {openMenu === 'autonomy' && (
                <div className={`${css.dropdown} ${css.dropdownRight}`}>
                  <div className={css.dropdownGroup}>Agent 自治执行模式</div>
                  {(Object.keys(AUTONOMY_META) as AutonomyMode[]).map(mode => (
                    <button
                      key={mode}
                      type="button"
                      className={`${css.dropdownItem} ${mode === autonomyMode ? css.dropdownItemSelected : ''}`}
                      onClick={() => { onAutonomyModeChange(mode); setOpenMenu(null) }}
                    >
                      <span>{AUTONOMY_META[mode].label}</span>
                      <span className={css.dropdownSub}>{AUTONOMY_META[mode].desc}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <button
              type="button"
              className={`${css.iconAction} ${listening ? css.iconActionListening : ''}`}
              aria-label="语音输入"
              title="语音输入物理问题"
              onClick={toggleVoice}
            >
              <IconMicrophoneOutlineMedium size={15} />
            </button>

            {running ? (
              <button
                type="button"
                className={`${css.sendBtn} ${css.stopBtn}`}
                aria-label="停止运行"
                title="中断当前 Agent 任务"
                onClick={onStop}
              >
                <IconStopFillMedium size={14} />
              </button>
            ) : (
              <button
                type="submit"
                className={css.sendBtn}
                aria-label="发送"
                disabled={disabled || uploading || (!draft.trim() && attachments.length === 0)}
                data-composer-send
              >
                <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="8" y1="12.5" x2="8" y2="3.5" />
                  <polyline points="4.2 7.2 8 3.4 11.8 7.2" />
                </svg>
              </button>
            )}
          </div>
        </div>
      </form>
    </div>
  )
}
