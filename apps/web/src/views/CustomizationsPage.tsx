import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Modal } from '@physicsos/ui-kit'
import {
  agentOsApi,
  type AgentCustomizationItem,
  type AgentEvalRunItem,
  type AgentMcpServerItem,
  type AgentMemoryItem,
  type AgentOverview,
  type CustomizationKind,
  type MemoryCategory,
} from '../api/agent-os.ts'
import { ProductHttpError } from '../api/http.ts'
import { randomUUID } from '../kernel/crypto.ts'
import type { ProductRuntime } from '../product-runtime.ts'
import css from './AgentConsole.module.css'

type ConsoleTab = 'skill' | 'rule' | 'memory' | 'mcp' | 'subagent' | 'eval'
type MemoryFields = Pick<AgentMemoryItem, 'title' | 'content' | 'category'>
type MemoryDraft = MemoryFields & Pick<AgentMemoryItem, 'pinned'>
type MemoryDialog = { kind: 'create' } | { kind: 'edit' | 'forget'; item: AgentMemoryItem }
type MemoryAction = { kind: 'create'; fields: MemoryDraft } | { kind: 'edit'; item: AgentMemoryItem; fields: MemoryFields }
  | { kind: 'pin' | 'forget'; item: AgentMemoryItem }

const EMPTY_MEMORY: MemoryDraft = { title: '', content: '', category: 'weak_point', pinned: true }

const MEMORY_CATEGORIES: { id: MemoryCategory; label: string }[] = [
  { id: 'weak_point', label: '薄弱知识点' },
  { id: 'mastery', label: '已掌握模型' },
  { id: 'error_pattern', label: '高频错因' },
  { id: 'profile', label: '学情与教材' },
  { id: 'preference', label: '教学偏好' },
  { id: 'note', label: '学习笔记' },
]

function IconSpark() {
  return (
    <svg width="17" height="17" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9 2.2 10.6 6.8 15.2 8.4 10.6 10 9 14.6 7.4 10 2.8 8.4 7.4 6.8 9 2.2Z" />
    </svg>
  )
}

function IconShield() {
  return (
    <svg width="17" height="17" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9 2.2 14.5 4.4v4.3c0 3.5-2.3 6.1-5.5 7.1-3.2-1-5.5-3.6-5.5-7.1V4.4L9 2.2Z" />
      <polyline points="6.6 9.1 8.2 10.7 11.4 7.3" />
    </svg>
  )
}

function IconBrain() {
  return (
    <svg width="17" height="17" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M6.8 3.2A2.6 2.6 0 0 0 4.2 5.8c0 .5.1.9.3 1.2a2.5 2.5 0 0 0-1 2 2.5 2.5 0 0 0 1.4 2.3 2.4 2.4 0 0 0 2.4 2.7H9V3.2H6.8Z" />
      <path d="M11.2 3.2a2.6 2.6 0 0 1 2.6 2.6c0 .5-.1.9-.3 1.2a2.5 2.5 0 0 1 1 2 2.5 2.5 0 0 1-1.4 2.3 2.4 2.4 0 0 1-2.4 2.7H9V3.2h2.2Z" />
    </svg>
  )
}

function IconPlug() {
  return (
    <svg width="17" height="17" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M7 2.5v3.2M11 2.5v3.2M5.2 5.7h7.6v2.6a3.8 3.8 0 0 1-7.6 0V5.7Z" />
      <path d="M9 12.1v3.4" />
    </svg>
  )
}

function IconNodes() {
  return (
    <svg width="17" height="17" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="9" cy="4.2" r="2.1" />
      <circle cx="4.2" cy="13.4" r="2.1" />
      <circle cx="13.8" cy="13.4" r="2.1" />
      <path d="M7.9 6 5.2 11.5M10.1 6l2.7 5.5" />
    </svg>
  )
}

function IconCheckPulse() {
  return (
    <svg width="17" height="17" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M2.5 9.5h3.2l1.8-4.5 3 8 1.8-3.5h3.2" />
    </svg>
  )
}

export default function CustomizationsPage({ runtime, onOpenSettings }: { runtime: ProductRuntime; onOpenSettings?: () => void }) {
  const [tab, setTab] = useState<ConsoleTab>('skill')
  const [overview, setOverview] = useState<AgentOverview | null>(null)
  const [customs, setCustoms] = useState<readonly AgentCustomizationItem[]>([])
  const [memories, setMemories] = useState<readonly AgentMemoryItem[]>([])
  const [mcpServers, setMcpServers] = useState<readonly AgentMcpServerItem[]>([])
  const [evals, setEvals] = useState<readonly AgentEvalRunItem[]>([])
  const [busy, setBusy] = useState(false)
  const [modalOpen, setModalOpen] = useState(false)

  // Modal form states (kept cleanly out of main canvas!)
  const [cSlug, setCSlug] = useState('')
  const [cName, setCName] = useState('')
  const [cDesc, setCDesc] = useState('')
  const [cTriggers, setCTriggers] = useState('')
  const [cContent, setCContent] = useState('')

  const [memoryDialog, setMemoryDialog] = useState<MemoryDialog>()
  const [memoryDraft, setMemoryDraft] = useState<MemoryDraft>(EMPTY_MEMORY)
  const [memoryIssue, setMemoryIssue] = useState<{ message: string; conflict?: boolean }>()
  const [memoryReadError, setMemoryReadError] = useState(false)
  const [memoryLoading, setMemoryLoading] = useState(true)
  const [memorySaving, setMemorySaving] = useState(false)
  const memoryLifetime = useRef<AbortController>()
  const memoryPending = useRef(false)
  const memoryAttempt = useRef<{ key: string; id: string }>()

  const [mcpName, setMcpName] = useState('')
  const [mcpUrl, setMcpUrl] = useState('')
  const [mcpDesc, setMcpDesc] = useState('')
  const [mcpTestOutput, setMcpTestOutput] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    try {
      const [ov, c, s, ev] = await Promise.all([
        agentOsApi.overview(),
        agentOsApi.listCustomizations(),
        agentOsApi.listMcpServers(),
        agentOsApi.listEvals(),
      ])
      setOverview(ov)
      setCustoms(c)
      setMcpServers(s)
      setEvals(ev)
    } catch (err) {
      runtime.report(err)
    }
  }, [runtime])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const refreshMemories = useCallback(async (signal = memoryLifetime.current?.signal) => {
    if (!signal || signal.aborted) return
    setMemoryLoading(true); setMemoryReadError(false)
    try {
      const items = await agentOsApi.listMemories(undefined, signal)
      if (!signal.aborted) { setMemories(items); return items }
    } catch {
      if (!signal.aborted) setMemoryReadError(true)
    } finally { if (!signal.aborted) setMemoryLoading(false) }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    memoryLifetime.current = controller
    void refreshMemories(controller.signal)
    return () => controller.abort()
  }, [refreshMemories])

  useEffect(() => {
    if (!modalOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setModalOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [modalOpen])

  const openCreateModal = () => {
    if (tab === 'memory') { openMemoryDialog({ kind: 'create' }); return }
    setCSlug(''); setCName(''); setCDesc(''); setCTriggers(''); setCContent('')
    setMcpName(''); setMcpUrl(''); setMcpDesc('')
    setModalOpen(true)
  }

  const openEditCustomization = (item: AgentCustomizationItem) => {
    setCSlug(item.slug)
    setCName(item.name)
    setCDesc(item.description)
    setCTriggers(item.triggers.join(', '))
    setCContent(item.content)
    setModalOpen(true)
  }

  const saveCustomization = async (e: FormEvent, kind: CustomizationKind) => {
    e.preventDefault()
    if (!cName.trim() || !cContent.trim()) {
      runtime.notify('请填写名称与指令内容', true)
      return
    }
    const slug = (cSlug.trim() || cName.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-') || `custom-${Date.now()}`).replace(/^[^a-zA-Z0-9_]/, 'c')
    setBusy(true)
    try {
      await agentOsApi.upsertCustomization({
        kind,
        slug,
        name: cName.trim(),
        description: cDesc.trim(),
        content: cContent.trim(),
        triggers: cTriggers.split(/[,，\s]+/).map(s => s.trim()).filter(Boolean),
        enabled: true,
      })
      setModalOpen(false)
      runtime.notify('配置已保存并立即生效')
      await refresh()
    } catch (err) {
      runtime.report(err)
    } finally {
      setBusy(false)
    }
  }

  const toggleCustomization = async (item: AgentCustomizationItem) => {
    try {
      await agentOsApi.upsertCustomization({
        kind: item.kind,
        slug: item.slug,
        name: item.name,
        description: item.description,
        content: item.content,
        triggers: item.triggers,
        enabled: !item.enabled,
      })
      await refresh()
    } catch (err) {
      runtime.report(err)
    }
  }

  const openMemoryDialog = (next: MemoryDialog) => {
    setMemoryDialog(next)
    setMemoryIssue(undefined)
    memoryAttempt.current = undefined
    setMemoryDraft(next.kind === 'create' ? EMPTY_MEMORY : next.item)
  }

  const closeMemoryDialog = () => {
    if (memoryPending.current || memoryLoading) return
    setMemoryDialog(undefined); setMemoryIssue(undefined)
    memoryAttempt.current = undefined
    setMemoryDraft(EMPTY_MEMORY)
  }

  const mutateMemory = async (action: MemoryAction) => {
    const signal = memoryLifetime.current?.signal
    if (!signal || signal.aborted || memoryPending.current || memoryLoading) return
    const target = 'item' in action ? action.item : undefined
    const expectedVersion = target?.version
    if ((action.kind === 'edit' || action.kind === 'forget') && expectedVersion === undefined) return
    const fields = 'fields' in action ? action.fields : action.kind === 'pin' ? { pinned: !action.item.pinned } : undefined
    const key = JSON.stringify([action.kind, target?.id, expectedVersion, fields])
    // An uncertain response can be retried with the same operation ID, but never against a new revision.
    const previous = memoryAttempt.current
    const attempt = previous?.key === key ? previous : { key, id: randomUUID() }
    memoryAttempt.current = attempt
    const operationId = attempt.id
    const fence = { operationId, ...(expectedVersion === undefined ? {} : { expectedVersion }) }

    memoryPending.current = true
    setMemorySaving(true); setMemoryIssue(undefined)
    try {
      let saved: AgentMemoryItem | undefined
      if (action.kind === 'create') saved = await agentOsApi.createMemory({ ...action.fields, operationId }, signal)
      else if (action.kind === 'forget') await agentOsApi.deleteMemory(action.item.id, fence, signal)
      else saved = await agentOsApi.updateMemory(action.item.id, { ...fields, ...fence }, signal)
      if (signal.aborted) return
      const id = saved?.id ?? target?.id
      setMemories(items => saved
        ? [saved, ...items.filter(item => item.id !== id)].sort((a, b) => Number(b.pinned) - Number(a.pinned))
        : items.filter(item => item.id !== id))
      if (action.kind === 'create' || action.kind === 'forget') {
        void agentOsApi.overview().then(value => { if (!signal.aborted) setOverview(value) }).catch(() => {})
      }
      setMemoryDialog(undefined); setMemoryDraft(EMPTY_MEMORY)
      memoryAttempt.current = undefined
      runtime.notify({ create: '记忆已添加', edit: '记忆已更新', pin: saved?.pinned ? '记忆已置顶' : '已取消置顶', forget: '记忆已遗忘' }[action.kind])
    } catch (error) {
      if (signal.aborted) return
      const conflict = Boolean(target && error instanceof ProductHttpError && [404, 409].includes(error.status))
      setMemoryIssue({ conflict, message: conflict ? '这条记忆已更改或不可用，请查看最新版本。' : '服务未确认操作成功，请重试。' })
      if (conflict && action.kind === 'pin') {
        memoryAttempt.current = undefined
        await refreshMemories(signal)
      }
    } finally {
      memoryPending.current = false
      if (!signal.aborted) setMemorySaving(false)
    }
  }

  const saveMemory = (e: FormEvent) => {
    e.preventDefault()
    if (!memoryDialog || memoryDialog.kind === 'forget' || memoryIssue?.conflict) return
    const { category, pinned } = memoryDraft
    const fields = { title: memoryDraft.title.trim(), content: memoryDraft.content.trim(), category }
    if (!fields.title || !fields.content) { setMemoryIssue({ message: '请填写记忆标题与内容。' }); return }
    void mutateMemory(memoryDialog.kind === 'create' ? { kind: 'create', fields: { ...fields, pinned } }
      : { kind: 'edit', item: memoryDialog.item, fields })
  }

  const reloadMemoryDialog = async () => {
    const signal = memoryLifetime.current?.signal
    if (!signal || signal.aborted || !memoryDialog || memoryDialog.kind === 'create' || memoryLoading || memoryPending.current) return
    const latest = await refreshMemories(signal)
    if (signal.aborted) return
    const item = latest?.find(candidate => candidate.id === memoryDialog.item.id)
    if (item?.version !== undefined) openMemoryDialog({ kind: memoryDialog.kind, item })
    else setMemoryIssue({ conflict: true, message: latest ? '这条记忆已不存在，或服务未提供最新版本。' : '无法读取最新版本，请重试。' })
  }

  const saveMcp = async (e: FormEvent) => {
    e.preventDefault()
    if (!mcpName.trim() || !mcpUrl.trim()) {
      runtime.notify('请填写服务名称与端点地址', true)
      return
    }
    setBusy(true)
    try {
      const created = await agentOsApi.createMcpServer({
        name: mcpName.trim(),
        endpointUrl: mcpUrl.trim(),
        description: mcpDesc.trim(),
      })
      setModalOpen(false)
      runtime.notify(`已添加 MCP 服务 ${created.name}，点击「同步工具」即可拉取 tools/list`)
      await refresh()
    } catch (err) {
      runtime.report(err)
    } finally {
      setBusy(false)
    }
  }

  const runEvalSuite = async () => {
    setBusy(true)
    try {
      const run = await agentOsApi.runEval({ suiteName: 'physicsos-core-v1' })
      runtime.notify(`评测完成：${run.passedCases}/${run.totalCases} 通过（均分 ${(run.avgScore * 100).toFixed(0)}%）`)
      await refresh()
    } catch (err) {
      runtime.report(err)
    } finally {
      setBusy(false)
    }
  }

  const filteredCustoms = customs.filter(c => c.kind === tab)
  const memoryBusy = memoryLoading || memorySaving
  const memoryDialogTitle = memoryDialog?.kind === 'edit' ? '编辑记忆' : memoryDialog?.kind === 'forget' ? '遗忘记忆' : '添加记忆'
  const createLabel =
    tab === 'skill' ? '新建技能'
      : tab === 'rule' ? '新建规则'
        : tab === 'memory' ? '添加记忆'
          : tab === 'mcp' ? '挂载 MCP'
            : tab === 'subagent' ? '定义子 Agent'
              : null

  return (
    <div className={css.page} data-customizations-page>
      <div className={css.header}>
        <div className={css.headerLeft}>
          <span className={css.eyebrow}>
            <span className={css.eyebrowDot} />
            Agent OS Control Center
          </span>
          <h1 className={css.title}>自定义与能力编排</h1>
          <p className={css.subtitle}>
            统一配置 PhysicsOS Agent 的学科技能、求解规则、跨会话长期记忆、MCP 工具协议、多智能体分工与黄金评测基准。
          </p>
        </div>
        <div className={css.headerActions}>
          <button type="button" className={css.ghostBtn} onClick={() => runtime.startConversation()}>
            ← 返回对话
          </button>
          {tab === 'memory' && onOpenSettings && <button type="button" className={css.ghostBtn} onClick={onOpenSettings}>账号记忆设置</button>}
          {tab === 'eval' ? (
            <button type="button" className={css.primaryBtn} disabled={busy} onClick={() => { void runEvalSuite() }}>
              {busy ? '评测运行中…' : '▶ 运行黄金评测集'}
            </button>
          ) : createLabel ? (
            <button type="button" className={css.primaryBtn} disabled={tab === 'memory' && memoryBusy} onClick={openCreateModal} data-open-create-modal>
              + {createLabel}
            </button>
          ) : null}
        </div>
      </div>

      {/* Unified Glass Telemetry Bar */}
      {overview && (
        <div className={css.telemetryBar}>
          <div className={css.telemetryCell}>
            <span className={css.statNum}>{overview.skillsEnabled}</span>
            <span className={css.statLbl}>活跃技能 Skills</span>
          </div>
          <div className={css.telemetryCell}>
            <span className={css.statNum}>{overview.rulesEnabled}</span>
            <span className={css.statLbl}>生效规则 Rules</span>
          </div>
          <div className={css.telemetryCell}>
            <span className={css.statNum}>{overview.memoriesCount}</span>
            <span className={css.statLbl}>长期记忆 Memory</span>
          </div>
          <div className={css.telemetryCell}>
            <span className={css.statNum}>{overview.mcpToolsCount}</span>
            <span className={css.statLbl}>MCP 可用工具</span>
          </div>
          <div className={css.telemetryCell}>
            <span className={css.statNum}>{overview.subagentsEnabled}</span>
            <span className={css.statLbl}>专业子智能体</span>
          </div>
          <div className={css.telemetryCell}>
            <span className={`${css.statNum} ${overview.lastEval ? css.statNumAccent : ''}`}>
              {overview.lastEval ? `${Math.round(overview.lastEval.avgScore * 100)}%` : '待评测'}
            </span>
            <span className={css.statLbl}>物理评测通过率</span>
          </div>
        </div>
      )}

      {/* Segmented Frosted Tab Pill Bar */}
      <div className={css.tabStripWrap}>
        <div className={css.tabBar} role="tablist">
          <button type="button" className={`${css.tabBtn} ${tab === 'skill' ? css.tabBtnActive : ''}`} onClick={() => setTab('skill')}>
            <IconSpark />
            <span><span className={css.tabLabelFull}>技能 Skills</span><span className={css.tabLabelShort}>技能</span></span>
            <span className={css.tabCount}>{customs.filter(c => c.kind === 'skill').length}</span>
          </button>
          <button type="button" className={`${css.tabBtn} ${tab === 'rule' ? css.tabBtnActive : ''}`} onClick={() => setTab('rule')}>
            <IconShield />
            <span><span className={css.tabLabelFull}>规则 Rules</span><span className={css.tabLabelShort}>规则</span></span>
            <span className={css.tabCount}>{customs.filter(c => c.kind === 'rule').length}</span>
          </button>
          <button type="button" className={`${css.tabBtn} ${tab === 'memory' ? css.tabBtnActive : ''}`} onClick={() => setTab('memory')}>
            <IconBrain />
            <span><span className={css.tabLabelFull}>记忆 Memory</span><span className={css.tabLabelShort}>记忆</span></span>
            <span className={css.tabCount}>{memories.length}</span>
          </button>
          <button type="button" className={`${css.tabBtn} ${tab === 'mcp' ? css.tabBtnActive : ''}`} onClick={() => setTab('mcp')}>
            <IconPlug />
            <span>MCP 协议</span>
            <span className={css.tabCount}>{mcpServers.length}</span>
          </button>
          <button type="button" className={`${css.tabBtn} ${tab === 'subagent' ? css.tabBtnActive : ''}`} onClick={() => setTab('subagent')}>
            <IconNodes />
            <span>多智能体</span>
            <span className={css.tabCount}>{customs.filter(c => c.kind === 'subagent').length}</span>
          </button>
          <button type="button" className={`${css.tabBtn} ${tab === 'eval' ? css.tabBtnActive : ''}`} onClick={() => setTab('eval')}>
            <IconCheckPulse />
            <span><span className={css.tabLabelFull}>评测 Eval</span><span className={css.tabLabelShort}>评测</span></span>
          </button>
        </div>
      </div>

      {/* ---- Skills / Rules / Subagents Gallery ---- */}
      {(tab === 'skill' || tab === 'rule' || tab === 'subagent') && (
        <div className={css.grid}>
          {filteredCustoms.map(item => {
            const tileClass =
              tab === 'rule' ? `${css.iconTile} ${css.iconTileBlue}`
                : tab === 'subagent' ? `${css.iconTile} ${css.iconTileViolet}`
                  : css.iconTile
            return (
              <article key={`${item.kind}:${item.slug}`} className={`${css.card} ${!item.enabled ? css.cardDisabled : ''}`}>
                <div className={css.cardTop}>
                  <div className={tileClass}>
                    {tab === 'rule' ? <IconShield /> : tab === 'subagent' ? <IconNodes /> : <IconSpark />}
                  </div>
                  <div className={css.cardMeta}>
                    <div className={css.cardTitleRow}>
                      <h3 className={css.cardTitle}>{item.name}</h3>
                    </div>
                    <p className={css.cardDesc}>{item.description}</p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={item.enabled}
                    aria-label={item.enabled ? `停用 ${item.name}` : `启用 ${item.name}`}
                    className={`${css.switch} ${item.enabled ? css.switchOn : ''}`}
                    onClick={() => { void toggleCustomization(item) }}
                  >
                    <span className={css.switchThumb} />
                  </button>
                </div>

                {item.triggers.length > 0 && (
                  <div className={css.tagRow}>
                    {item.triggers.slice(0, 6).map(t => (
                      <span key={t} className={css.tag}>#{t}</span>
                    ))}
                  </div>
                )}

                <details className={css.promptDetails}>
                  <summary className={css.promptSummary}>
                    <span>查看执行指令规范</span>
                    <svg className={css.promptChevron} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M4.5 6.2 8 9.8l3.5-3.6" />
                    </svg>
                  </summary>
                  <div className={css.promptBody}>{item.content}</div>
                </details>

                <div className={css.cardFooter}>
                  <span className={`${css.tag} ${item.builtin ? css.tagGreen : css.tagBlue}`}>
                    {item.builtin ? 'PhysicsOS 内置' : '个人自定义'}
                  </span>
                  <div className={css.btnRow}>
                    <button type="button" className={css.subtleBtn} onClick={() => openEditCustomization(item)}>
                      编辑
                    </button>
                    {!item.builtin && (
                      <button
                        type="button"
                        className={css.dangerGhostBtn}
                        onClick={() => { void agentOsApi.deleteCustomization(item.id).then(refresh) }}
                      >
                        删除
                      </button>
                    )}
                  </div>
                </div>
              </article>
            )
          })}
        </div>
      )}

      {/* ---- Long-Term Memory ---- */}
      {tab === 'memory' && (
        <>
          {!memoryDialog && memoryIssue && <p role="alert" className={css.cardDesc}>{memoryIssue.message}</p>}
          {memoryReadError && (
            <div className={css.btnRow}>
              <p role="alert" className={css.cardDesc}>无法读取记忆列表。</p>
              <button type="button" className={css.subtleBtn} disabled={memoryBusy} onClick={() => { void refreshMemories() }}>刷新记忆列表</button>
            </div>
          )}
          {memoryLoading && <p role="status" className={css.cardDesc}>正在读取记忆…</p>}
          {memories.some(memory => memory.version === undefined) && <p className={css.cardDesc}>当前服务未提供记忆版本，无法编辑或遗忘无版本的条目。</p>}
          {memories.length === 0 ? !memoryLoading && !memoryReadError && (
            <div className={css.featuredBanner}>
              <h3 className={css.cardTitle}>还没有长期记忆</h3>
              <button type="button" className={css.primaryBtn} disabled={memoryBusy} onClick={openCreateModal}>
                + 添加第一条记忆
              </button>
            </div>
          ) : (
            <div className={css.grid}>
              {memories.map(m => (
                <article key={m.id} className={css.card}>
                  <div className={css.cardTop}>
                    <div className={`${css.iconTile} ${css.iconTileAmber}`}>
                      <IconBrain />
                    </div>
                    <div className={css.cardMeta}>
                      <div className={css.cardTitleRow}>
                        <h3 className={css.cardTitle}>{m.pinned ? '📌 ' : ''}{m.title}</h3>
                      </div>
                      <p className={css.cardDesc}>{m.content}</p>
                    </div>
                  </div>
                  <div className={css.tagRow}>
                    <span className={`${css.tag} ${css.tagAmber}`}>
                      {MEMORY_CATEGORIES.find(c => c.id === m.category)?.label ?? m.category}
                    </span>
                    <span className={css.tag}>{m.source === 'agent' ? 'Agent 自动提炼' : '手动添加'}</span>
                    <span className={css.tag}>已召回 {m.usageCount} 次</span>
                  </div>
                  <div className={css.cardFooter}>
                    <div className={css.btnRow}>
                      <button type="button" className={css.subtleBtn} disabled={memoryBusy || m.version === undefined}
                        onClick={() => openMemoryDialog({ kind: 'edit', item: m })}>编辑</button>
                      <button type="button" className={css.subtleBtn} disabled={memoryBusy}
                        onClick={() => { void mutateMemory({ kind: 'pin', item: m }) }}>
                        {m.pinned ? '取消置顶' : '置顶'}
                      </button>
                    </div>
                    <button
                      type="button"
                      className={css.dangerGhostBtn}
                      disabled={memoryBusy || m.version === undefined}
                      onClick={() => openMemoryDialog({ kind: 'forget', item: m })}
                    >
                      遗忘
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </>
      )}

      {/* ---- MCP Servers ---- */}
      {tab === 'mcp' && (
        <>
          {mcpTestOutput && (
            <div className={css.testResultBox}>
              <div className={css.modalHeader}>
                <strong style={{ fontSize: 13.5 }}>MCP 工具实测返回</strong>
                <button type="button" className={css.modalClose} onClick={() => setMcpTestOutput(null)}>✕</button>
              </div>
              <div className={css.codeBox}>{mcpTestOutput}</div>
            </div>
          )}

          <div className={css.grid}>
            {mcpServers.map(srv => (
              <article key={srv.id} className={css.card}>
                <div className={css.cardTop}>
                  <div className={`${css.iconTile} ${css.iconTileBlue}`}>
                    <IconPlug />
                  </div>
                  <div className={css.cardMeta}>
                    <div className={css.cardTitleRow}>
                      <h3 className={css.cardTitle}>{srv.name}</h3>
                      <span className={`${css.tag} ${srv.status === 'connected' ? css.tagGreen : srv.status === 'error' ? css.tagRed : ''}`}>
                        {srv.status === 'connected' ? '已连接' : srv.status === 'error' ? '异常' : '待同步'}
                      </span>
                    </div>
                    <p className={css.cardDesc}>{srv.description}</p>
                  </div>
                </div>
                <div className={css.tagRow}>
                  <span className={css.tag}>{srv.transport}</span>
                  {srv.tools.map(t => (
                    <span key={t.name} className={`${css.tag} ${css.tagBlue}`}>{t.name}</span>
                  ))}
                </div>
                {srv.lastError && <p className={css.cardDesc} style={{ color: '#b91c1c' }}>{srv.lastError}</p>}
                <div className={css.cardFooter}>
                  <div className={css.btnRow}>
                    <button
                      type="button"
                      className={css.subtleBtn}
                      onClick={() => {
                        void agentOsApi.syncMcpServer(srv.id).then(res => {
                          runtime.notify(`${res.name} 已同步 ${res.tools.length} 个工具`)
                          return refresh()
                        }).catch(runtime.report)
                      }}
                    >
                      同步工具
                    </button>
                    {srv.builtin && srv.tools[0] && (() => {
                      const firstTool = srv.tools[0]
                      return (
                        <button
                          type="button"
                          className={css.subtleBtn}
                          onClick={() => {
                            const sampleArgs = firstTool.name === 'math_check_dimensions'
                              ? { lhs_unit: 'V/m', rhs_unit: 'N/C' }
                              : firstTool.name === 'math_solve_equation'
                                ? { equation: '0.5*10*t^2=45', unknown: 't', guess: 2 }
                                : { query: '动态平衡' }
                            void agentOsApi.callMcpTool({ serverName: srv.name, toolName: firstTool.name, arguments: sampleArgs })
                              .then(res => setMcpTestOutput(JSON.stringify(res, null, 2)))
                              .catch(runtime.report)
                          }}
                        >
                          测试调用
                        </button>
                      )
                    })()}
                  </div>
                  {!srv.builtin && (
                    <button
                      type="button"
                      className={css.dangerGhostBtn}
                      onClick={() => { void agentOsApi.deleteMcpServer(srv.id).then(refresh) }}
                    >
                      移除
                    </button>
                  )}
                </div>
              </article>
            ))}
          </div>
        </>
      )}

      {/* ---- Evaluation Suite ---- */}
      {tab === 'eval' && (
        <>
          <div className={css.featuredBanner}>
            <div>
              <h3 className={css.cardTitle}>PhysicsOS 物理 Agent 黄金评测集（physicsos-core-v1）</h3>
              <p className={css.cardDesc} style={{ marginTop: 4 }}>
                一键回归校验 8 项核心物理与 Agent 能力：斜面挡板最小弹力、晾衣绳活结张力、光滑半球相似三角形、恒角辅助圆、方程求根、受力线性方程组、MCP 量纲/3D 检索与 Critic 审校拦截。
              </p>
            </div>
            <button type="button" className={css.primaryBtn} disabled={busy} onClick={() => { void runEvalSuite() }}>
              {busy ? '评测运行中…' : '▶ 立即运行评测'}
            </button>
          </div>

          {evals.map(ev => (
            <div key={ev.id} className={css.evalWrap}>
              <div className={css.evalHead}>
                <div>
                  <h3 className={css.cardTitle}>{ev.suiteName} · {ev.passedCases}/{ev.totalCases} 通过</h3>
                  <p className={css.cardDesc}>综合得分 {(ev.avgScore * 100).toFixed(1)}% · 平均耗时 {ev.avgLatencyMs}ms</p>
                </div>
                <span className={`${css.tag} ${ev.passedCases === ev.totalCases ? css.tagGreen : css.tagRed}`}>
                  {ev.passedCases === ev.totalCases ? 'ALL PASSED' : '存在失败项'}
                </span>
              </div>
              <table className={css.evalTable}>
                <thead>
                  <tr>
                    <th>评测用例</th>
                    <th>类别</th>
                    <th>结果</th>
                    <th>耗时</th>
                    <th>验证详情</th>
                  </tr>
                </thead>
                <tbody>
                  {ev.cases.map(c => (
                    <tr key={c.id}>
                      <td><strong>{c.title}</strong></td>
                      <td><span className={css.tag}>{c.category}</span></td>
                      <td><span className={`${css.tag} ${c.passed ? css.tagGreen : css.tagRed}`}>{c.passed ? 'PASS' : 'FAIL'}</span></td>
                      <td>{c.latencyMs}ms</td>
                      <td>{c.detail}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
        </>
      )}

      {memoryDialog && (
        <Modal headless open title={memoryDialogTitle} onClose={closeMemoryDialog} className={css.modalSheet}>
          <div className={css.modalHeader}>
            <h2 className={css.modalTitle}>{memoryDialogTitle}</h2>
            <button type="button" className={css.modalClose} aria-label="关闭" disabled={memoryBusy} onClick={closeMemoryDialog}>✕</button>
          </div>
          {memoryIssue && <p role="alert" className={css.cardDesc}>{memoryIssue.message}</p>}
          {memoryDialog.kind === 'forget' ? (
            <>
              <p className={css.cardDesc} style={{ overflowWrap: 'anywhere' }}>确定遗忘「{memoryDialog.item.title}」？此操作无法撤销。</p>
              <div className={css.modalFooter}>
                <button type="button" data-modal-autofocus className={css.ghostBtn} disabled={memoryBusy} onClick={closeMemoryDialog}>取消</button>
                {memoryIssue?.conflict ? <button type="button" className={css.subtleBtn} disabled={memoryBusy}
                  onClick={() => { void reloadMemoryDialog() }}>载入最新版</button>
                  : <button type="button" className={css.dangerGhostBtn} disabled={memoryBusy}
                    onClick={() => { void mutateMemory({ kind: 'forget', item: memoryDialog.item }) }}>{memorySaving ? '正在遗忘…' : '确认遗忘'}</button>}
              </div>
            </>
          ) : (
            <form style={{ display: 'flex', flexDirection: 'column', gap: 14 }} aria-busy={memorySaving} noValidate onSubmit={saveMemory}>
              <div className={css.fieldRow}>
                <label className={css.field}>
                  <span className={css.label}>记忆标题</span>
                  <input className={css.input} value={memoryDraft.title} onChange={e => setMemoryDraft({ ...memoryDraft, title: e.target.value })}
                    maxLength={200} disabled={memoryBusy} data-modal-autofocus />
                </label>
                <label className={css.field}>
                  <span className={css.label}>分类</span>
                  <select className={css.select} value={memoryDraft.category} disabled={memoryBusy}
                    onChange={e => setMemoryDraft({ ...memoryDraft, category: e.target.value as MemoryCategory })}>
                    {MEMORY_CATEGORIES.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}
                  </select>
                </label>
              </div>
              <label className={css.field}>
                <span className={css.label}>记忆内容</span>
                <textarea className={css.textarea} value={memoryDraft.content} onChange={e => setMemoryDraft({ ...memoryDraft, content: e.target.value })}
                  maxLength={4000} disabled={memoryBusy} />
              </label>
              {memoryDialog.kind === 'create' && <label className={css.label}>
                <input type="checkbox" checked={memoryDraft.pinned} disabled={memoryBusy}
                  onChange={e => setMemoryDraft({ ...memoryDraft, pinned: e.target.checked })} /> 置顶记忆
              </label>}
              <div className={css.modalFooter}>
                <button type="button" className={css.ghostBtn} disabled={memoryBusy} onClick={closeMemoryDialog}>取消</button>
                {memoryIssue?.conflict ? <button type="button" className={css.subtleBtn} disabled={memoryBusy}
                  onClick={() => { void reloadMemoryDialog() }}>载入最新版并放弃草稿</button>
                  : <button type="submit" className={css.primaryBtn} disabled={memoryBusy}>{memorySaving ? '正在保存…' : memoryDialog.kind === 'edit' ? '保存修改' : '写入记忆'}</button>}
              </div>
            </form>
          )}
        </Modal>
      )}

      {/* ---- Glassmorphic Modal Sheet for Creating / Editing ---- */}
      {modalOpen && (
        <div className={css.modalBackdrop} onClick={() => setModalOpen(false)}>
          <div className={css.modalSheet} onClick={e => e.stopPropagation()} role="dialog" aria-modal="true">
            <div className={css.modalHeader}>
              <h2 className={css.modalTitle}>{createLabel}</h2>
              <button type="button" className={css.modalClose} aria-label="关闭" onClick={() => setModalOpen(false)}>✕</button>
            </div>

            {(tab === 'skill' || tab === 'rule' || tab === 'subagent') && (
              <form style={{ display: 'flex', flexDirection: 'column', gap: 14 }} noValidate onSubmit={e => { void saveCustomization(e, tab) }}>
                <div className={css.fieldRow}>
                  <label className={css.field}>
                    <span className={css.label}>名称</span>
                    <input className={css.input} value={cName} onChange={e => setCName(e.target.value)} placeholder="如：电磁感应压轴题技巧" autoFocus />
                  </label>
                  <label className={css.field}>
                    <span className={css.label}>唯一标识 (slug)</span>
                    <input className={css.input} value={cSlug} onChange={e => setCSlug(e.target.value)} placeholder="留空自动生成" />
                  </label>
                </div>
                <label className={css.field}>
                  <span className={css.label}>简介</span>
                  <input className={css.input} value={cDesc} onChange={e => setCDesc(e.target.value)} placeholder="一句话描述何时触发、起什么作用" />
                </label>
                <label className={css.field}>
                  <span className={css.label}>触发关键词（逗号分隔）</span>
                  <input className={css.input} value={cTriggers} onChange={e => setCTriggers(e.target.value)} placeholder="如：电磁感应, 双棒, 动量守恒" />
                </label>
                <label className={css.field}>
                  <span className={css.label}>指令规范（Markdown）</span>
                  <textarea className={css.textarea} value={cContent} onChange={e => setCContent(e.target.value)} placeholder="详细写明物理分析流程、公式检验要求或评分标准…" />
                </label>
                <div className={css.modalFooter}>
                  <button type="button" className={css.ghostBtn} onClick={() => setModalOpen(false)}>取消</button>
                  <button type="submit" className={css.primaryBtn} disabled={busy}>保存配置</button>
                </div>
              </form>
            )}

            {tab === 'mcp' && (
              <form style={{ display: 'flex', flexDirection: 'column', gap: 14 }} noValidate onSubmit={e => { void saveMcp(e) }}>
                <label className={css.field}>
                  <span className={css.label}>MCP 服务名称</span>
                  <input className={css.input} value={mcpName} onChange={e => setMcpName(e.target.value)} placeholder="如：geogebra-mcp" autoFocus />
                </label>
                <label className={css.field}>
                  <span className={css.label}>HTTP JSON-RPC 端点</span>
                  <input className={css.input} value={mcpUrl} onChange={e => setMcpUrl(e.target.value)} placeholder="https://example.com/mcp" />
                </label>
                <label className={css.field}>
                  <span className={css.label}>用途说明</span>
                  <input className={css.input} value={mcpDesc} onChange={e => setMcpDesc(e.target.value)} placeholder="简要描述该服务提供的物理/教研工具" />
                </label>
                <div className={css.modalFooter}>
                  <button type="button" className={css.ghostBtn} onClick={() => setModalOpen(false)}>取消</button>
                  <button type="submit" className={css.primaryBtn} disabled={busy}>注册服务</button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
