import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { agentOsApi, type AgentAutomationItem, type AutonomyMode } from '../api/agent-os.ts'
import { useSource } from '../kernel/observable.ts'
import type { ProductRuntime } from '../product-runtime.ts'
import css from './AgentConsole.module.css'

const FEATURED_TEMPLATES = [
  {
    name: '每晚共点力动态平衡微练',
    cronExpr: '0 20 * * *',
    scheduleLabel: '每天 20:00',
    autonomyMode: 'turbo' as AutonomyMode,
    description: '围绕图解法、晾衣绳活结与恒角辅助圆自动推送 2 道分层训练题，并附 3D 实验入口。',
    prompt: '/quiz 结合我的学习记忆，出 2 道共点力动态平衡变式题（分别用图解法与外接辅助圆法），并推荐对应 3D 实验。',
    tags: ['动态平衡', '每日微练', 'Turbo 审校'],
  },
  {
    name: '每周一薄弱专题复盘周报',
    cronExpr: '0 9 * * 1',
    scheduleLabel: '每周一 09:00',
    autonomyMode: 'plan' as AutonomyMode,
    description: '自动汇总跨会话长期记忆中的薄弱知识点与错因，生成本周强化计划与必做实验清单。',
    prompt: '/review 汇总我近期记忆中的薄弱知识点与高频错因，生成本周物理强化计划与必做 3D 实验清单。',
    tags: ['记忆复盘', '周期计划', 'Plan 模式'],
  },
  {
    name: '周五高考物理压轴模型精讲',
    cronExpr: '0 19 * * 5',
    scheduleLabel: '每周五 19:00',
    autonomyMode: 'turbo' as AutonomyMode,
    description: '每周精选 1 个力学/电磁场高频综合模型，给出规范采分点步骤与物理沙箱独立验算。',
    prompt: '/plan 精选一道新高考力学与电磁场高频综合模型，按阅卷采分点分步推导并调用物理沙箱校验关键数值与量纲。',
    tags: ['高考压轴', '规范采分点', '沙箱验算'],
  },
]

const CRON_PRESETS = [
  { label: '每天 20:00', value: '0 20 * * *' },
  { label: '每天 07:30', value: '30 7 * * *' },
  { label: '每周一 09:00', value: '0 9 * * 1' },
  { label: '每周五 19:00', value: '0 19 * * 5' },
  { label: '每 6 小时', value: '0 */6 * * *' },
]

function IconClock() {
  return (
    <svg width="17" height="17" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="9" cy="9" r="6.5" />
      <polyline points="9 5.2 9 9 11.8 10.6" />
    </svg>
  )
}

export default function AutomationsPage({ runtime }: { runtime: ProductRuntime }) {
  const projects = useSource(runtime.projects)
  const [items, setItems] = useState<readonly AgentAutomationItem[]>([])
  const [modalOpen, setModalOpen] = useState(false)
  const [name, setName] = useState('')
  const [cronExpr, setCronExpr] = useState('0 20 * * *')
  const [description, setDescription] = useState('')
  const [prompt, setPrompt] = useState('')
  const [projectId, setProjectId] = useState('')
  const [autonomyMode, setAutonomyMode] = useState<AutonomyMode>('turbo')
  const [busy, setBusy] = useState(false)

  const refresh = useCallback(async () => {
    try {
      setItems(await agentOsApi.listAutomations())
    } catch (err) {
      runtime.report(err)
    }
  }, [runtime])

  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => {
    if (!modalOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setModalOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [modalOpen])

  const openModal = (preset?: typeof FEATURED_TEMPLATES[number]) => {
    setName(preset?.name ?? '')
    setCronExpr(preset?.cronExpr ?? '0 20 * * *')
    setDescription(preset?.description ?? '')
    setPrompt(preset?.prompt ?? '')
    setAutonomyMode(preset?.autonomyMode ?? 'turbo')
    setProjectId('')
    setModalOpen(true)
  }

  const quickInstallTemplate = async (tpl: typeof FEATURED_TEMPLATES[number]) => {
    setBusy(true)
    try {
      await agentOsApi.createAutomation({
        name: tpl.name,
        cronExpr: tpl.cronExpr,
        description: tpl.description,
        prompt: tpl.prompt,
        autonomyMode: tpl.autonomyMode,
        enabled: true,
      })
      runtime.notify(`已一键启用自动化任务《${tpl.name}》`)
      await refresh()
    } catch (err) {
      runtime.report(err)
    } finally {
      setBusy(false)
    }
  }

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault()
    if (!name.trim() || !prompt.trim()) {
      runtime.notify('请填写任务名称与执行指令', true)
      return
    }
    setBusy(true)
    try {
      await agentOsApi.createAutomation({
        name: name.trim(),
        cronExpr: cronExpr.trim(),
        description: description.trim(),
        prompt: prompt.trim(),
        projectId: projectId || null,
        autonomyMode,
        enabled: true,
      })
      setModalOpen(false)
      runtime.notify('定时自动化任务已创建并纳入后台调度器')
      await refresh()
    } catch (err) {
      runtime.report(err)
    } finally {
      setBusy(false)
    }
  }

  const runNow = async (item: AgentAutomationItem) => {
    setBusy(true)
    try {
      const res = await agentOsApi.runAutomationNow(item.id)
      runtime.notify(`已启动《${item.name}》，正在打开生成会话…`)
      await refresh()
      await runtime.openSession(res.sessionId)
    } catch (err) {
      runtime.report(err)
    } finally {
      setBusy(false)
    }
  }

  const enabledCount = items.filter(i => i.enabled).length
  const totalRuns = items.reduce((acc, i) => acc + i.runCount, 0)

  return (
    <div className={css.page} data-automations-page>
      <div className={css.header}>
        <div className={css.headerLeft}>
          <span className={css.eyebrow}>
            <span className={css.eyebrowDot} />
            Scheduled Autonomous Agents
          </span>
          <h1 className={css.title}>自动化定时 Agent</h1>
          <p className={css.subtitle}>
            让 PhysicsOS Agent 按计划在后台自主执行（每日错题微练、每周薄弱专题复盘、课前实验备课单），成果自动沉淀到你的项目对话中。
          </p>
        </div>
        <div className={css.headerActions}>
          <button type="button" className={css.ghostBtn} onClick={() => runtime.startConversation()}>
            ← 返回对话
          </button>
          <button type="button" className={css.primaryBtn} onClick={() => openModal()} data-open-create-automation>
            + 新建定时任务
          </button>
        </div>
      </div>

      {/* Compact 3-Metric Summary Strip */}
      <div className={css.telemetryBar} style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
        <div className={css.telemetryCell}>
          <span className={`${css.statNum} ${enabledCount > 0 ? css.statNumAccent : ''}`}>{enabledCount}</span>
          <span className={css.statLbl}>正在后台调度</span>
        </div>
        <div className={css.telemetryCell}>
          <span className={css.statNum}>{items.length}</span>
          <span className={css.statLbl}>已配置任务总数</span>
        </div>
        <div className={css.telemetryCell}>
          <span className={css.statNum}>{totalRuns}</span>
          <span className={css.statLbl}>累计自动执行次数</span>
        </div>
      </div>

      {/* Active / Configured Automations */}
      {items.length > 0 && (
        <>
          <div className={css.sectionHeading}>
            <h2 className={css.sectionTitle}>我的自动化任务</h2>
            <span className={css.sectionHint}>点击开关可随时暂停或恢复调度</span>
          </div>
          <div className={css.grid} style={{ marginBottom: 28 }}>
            {items.map(item => (
              <article key={item.id} className={`${css.card} ${!item.enabled ? css.cardDisabled : ''}`}>
                <div className={css.cardTop}>
                  <div className={css.iconTile}>
                    <IconClock />
                  </div>
                  <div className={css.cardMeta}>
                    <h3 className={css.cardTitle}>{item.name}</h3>
                    <p className={css.cardDesc}>{item.description || item.scheduleLabel}</p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={item.enabled}
                    aria-label={item.enabled ? `暂停 ${item.name}` : `启用 ${item.name}`}
                    className={`${css.switch} ${item.enabled ? css.switchOn : ''}`}
                    onClick={() => { void agentOsApi.updateAutomation(item.id, { enabled: !item.enabled }).then(refresh) }}
                  >
                    <span className={css.switchThumb} />
                  </button>
                </div>

                <div className={css.tagRow}>
                  <span className={`${css.tag} ${css.tagBlue}`}>{item.scheduleLabel}</span>
                  <span className={css.tag}>{item.autonomyMode.toUpperCase()}</span>
                  <span className={css.tag}>已执行 {item.runCount} 次</span>
                </div>

                <details className={css.promptDetails}>
                  <summary className={css.promptSummary}>
                    <span>查看触发指令</span>
                    <svg className={css.promptChevron} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M4.5 6.2 8 9.8l3.5-3.6" />
                    </svg>
                  </summary>
                  <div className={css.promptBody}>{item.prompt}</div>
                </details>

                {item.lastSummary && (
                  <p className={css.cardDesc} style={{ fontSize: 12 }}>最近运行：{item.lastSummary}</p>
                )}

                <div className={css.cardFooter}>
                  <div className={css.btnRow}>
                    <button type="button" className={css.primaryBtn} style={{ height: 30, padding: '0 12px', fontSize: 12 }} disabled={busy} onClick={() => { void runNow(item) }}>
                      ▶ 立即运行
                    </button>
                    {item.lastSessionId && (
                      <button type="button" className={css.subtleBtn} onClick={() => { void runtime.openSession(item.lastSessionId!) }}>
                        查看结果
                      </button>
                    )}
                  </div>
                  <button
                    type="button"
                    className={css.dangerGhostBtn}
                    onClick={() => { void agentOsApi.deleteAutomation(item.id).then(refresh) }}
                  >
                    删除
                  </button>
                </div>
              </article>
            ))}
          </div>
        </>
      )}

      {/* Curated One-Click Physics Automation Templates */}
      <div className={css.sectionHeading}>
        <h2 className={css.sectionTitle}>精选物理自动化模板</h2>
        <span className={css.sectionHint}>一键启用，或自定义时间与指令</span>
      </div>
      <div className={css.gridThree}>
        {FEATURED_TEMPLATES.map(tpl => (
          <article key={tpl.name} className={css.card}>
            <div className={css.cardTop}>
              <div className={`${css.iconTile} ${css.iconTileBlue}`}>
                <IconClock />
              </div>
              <div className={css.cardMeta}>
                <h3 className={css.cardTitle}>{tpl.name}</h3>
                <p className={css.cardDesc}>{tpl.description}</p>
              </div>
            </div>
            <div className={css.tagRow}>
              <span className={`${css.tag} ${css.tagGreen}`}>{tpl.scheduleLabel}</span>
              {tpl.tags.map(t => <span key={t} className={css.tag}>{t}</span>)}
            </div>
            <div className={css.cardFooter}>
              <button type="button" className={css.subtleBtn} onClick={() => openModal(tpl)}>
                自定义编辑
              </button>
              <button type="button" className={css.primaryBtn} style={{ height: 30, padding: '0 13px', fontSize: 12 }} disabled={busy} onClick={() => { void quickInstallTemplate(tpl) }}>
                一键启用
              </button>
            </div>
          </article>
        ))}
      </div>

      {/* Clean Glassmorphic Create Modal */}
      {modalOpen && (
        <div className={css.modalBackdrop} onClick={() => setModalOpen(false)}>
          <div className={css.modalSheet} onClick={e => e.stopPropagation()} role="dialog" aria-modal="true">
            <div className={css.modalHeader}>
              <h2 className={css.modalTitle}>新建自动化定时 Agent</h2>
              <button type="button" className={css.modalClose} aria-label="关闭" onClick={() => setModalOpen(false)}>✕</button>
            </div>

            <form style={{ display: 'flex', flexDirection: 'column', gap: 14 }} noValidate onSubmit={e => { void handleCreate(e) }}>
              <label className={css.field}>
                <span className={css.label}>任务名称</span>
                <input className={css.input} value={name} onChange={e => setName(e.target.value)} placeholder="如：每晚共点力动态平衡微练" autoFocus />
              </label>

              <div className={css.field}>
                <span className={css.label}>触发周期（Cron 计划）</span>
                <div className={css.presetChips}>
                  {CRON_PRESETS.map(p => (
                    <button
                      key={p.value}
                      type="button"
                      className={`${css.presetChip} ${cronExpr === p.value ? css.presetChipActive : ''}`}
                      onClick={() => setCronExpr(p.value)}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
                <input className={css.input} value={cronExpr} onChange={e => setCronExpr(e.target.value)} placeholder="5 段 Cron 表达式（如 0 20 * * *）" />
              </div>

              <div className={css.fieldRow}>
                <label className={css.field}>
                  <span className={css.label}>归属项目</span>
                  <select className={css.select} value={projectId} onChange={e => setProjectId(e.target.value)}>
                    <option value="">PhysicsOS（默认工作区）</option>
                    {projects.map(p => <option key={p.id} value={p.id}>{p.title}</option>)}
                  </select>
                </label>
                <label className={css.field}>
                  <span className={css.label}>执行自治模式</span>
                  <select className={css.select} value={autonomyMode} onChange={e => setAutonomyMode(e.target.value as AutonomyMode)}>
                    <option value="turbo">Turbo（含 Critic 审校）</option>
                    <option value="plan">Plan（规划后分步执行）</option>
                    <option value="auto">Auto（按需自动调工具）</option>
                  </select>
                </label>
              </div>

              <label className={css.field}>
                <span className={css.label}>简短说明（可选）</span>
                <input className={css.input} value={description} onChange={e => setDescription(e.target.value)} placeholder="展示在任务卡片上的用途说明" />
              </label>

              <label className={css.field}>
                <span className={css.label}>触发时发给 Agent 的指令</span>
                <textarea className={css.textarea} value={prompt} onChange={e => setPrompt(e.target.value)} placeholder="支持 /plan、/quiz、/review、/lab、/verify 指令…" />
              </label>

              <div className={css.modalFooter}>
                <button type="button" className={css.ghostBtn} onClick={() => setModalOpen(false)}>取消</button>
                <button type="submit" className={css.primaryBtn} disabled={busy}>创建并启用</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
