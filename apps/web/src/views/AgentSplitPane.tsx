import { useEffect, useState } from 'react'
import { IconCloseOutlineRegular } from '@physicsos/ui-kit'
import {
  agentOsApi,
  type AgentCustomizationItem,
  type AgentMcpServerItem,
  type AgentRunTraceItem,
  type CuratedExperimentItem,
  type ModelAttemptReceipt,
  type RunMetering,
} from '../api/agent-os.ts'
import { readRecalledMemories } from '../api/python-learning.ts'
import type { ChatMessage, LiveReply } from '../agent/python-model.ts'
import type { ProductRuntime } from '../product-runtime.ts'
import { PhysicsVerification } from './AnswerVerification.tsx'
import { executionLabel } from './ChatAgentStatus.tsx'
import { VisualizationWorkView } from './VisualizationWorkView.tsx'
import css from './AgentSplitPane.module.css'

export type SplitPaneTab = 'trace' | 'artifacts' | 'lab' | 'context'

/** Independent of the catalog/trace inspector: a private lesson loads only its authorized version. */
export function VisualizationSplitPane({ runtime, versionId, jobId }: { runtime: ProductRuntime; versionId: string; jobId?: string }) {
  return <aside className={css.visualPane} aria-label="演示分屏" data-visualization-split>
    {jobId ? <VisualizationWorkView api={runtime.agent.api} versionId={versionId} jobId={jobId} onClose={runtime.closeVisualization} />
      : <div className={css.missingWork}><p role="status">当前对话暂无可打开的此版本。</p><button type="button" className={css.secondaryBtn} onClick={runtime.closeVisualization}>返回对话</button></div>}
  </aside>
}

export interface AgentSplitPaneProps {
  readonly runtime: ProductRuntime
  readonly sessionId?: string
  readonly runId?: string
  readonly onSelectRun: (id: string) => void
  readonly live?: LiveReply
  readonly messages: readonly ChatMessage[]
  readonly activeTab: SplitPaneTab
  readonly onTabChange: (tab: SplitPaneTab) => void
  readonly focusedExperimentId?: string | null
  readonly onSelectExperiment: (id: string) => void
  readonly onClose: () => void
}

export function AgentSplitPane({
  runtime,
  sessionId,
  runId,
  onSelectRun,
  live,
  messages,
  activeTab,
  onTabChange,
  focusedExperimentId,
  onSelectExperiment,
  onClose,
}: AgentSplitPaneProps) {
  const [traces, setTraces] = useState<readonly AgentRunTraceItem[]>([])
  const [customs, setCustoms] = useState<readonly AgentCustomizationItem[]>([])
  const [mcpServers, setMcpServers] = useState<readonly AgentMcpServerItem[]>([])
  const [experiments, setExperiments] = useState<readonly CuratedExperimentItem[]>([])
  const [metering, setMetering] = useState<RunMetering>()
  const [meteringError, setMeteringError] = useState('')
  const [meteringRevision, setMeteringRevision] = useState(0)

  useEffect(() => {
    if (!sessionId) return
    let alive = true
    void agentOsApi.listTraces(sessionId).then(items => {
      if (!alive) return
      setTraces(items.filter(item => item.sessionId === sessionId))
    }).catch(() => {})
    return () => { alive = false }
  }, [sessionId, messages.length])

  const lastRun = messages.findLast(m => m.runId && !m.visualizationJobId)?.runId
  const selectedRunId = runId ?? live?.runId ?? lastRun ?? traces.find(t => t.sessionId === sessionId)?.runId
  useEffect(() => {
    if (activeTab !== 'trace' || !sessionId || !selectedRunId) { setMetering(undefined); setMeteringError(''); return }
    const controller = new AbortController()
    setMetering(undefined); setMeteringError('')
    void agentOsApi.getRunMetering(selectedRunId, sessionId, controller.signal).then(result => {
      if (!controller.signal.aborted) setMetering(result)
    }).catch(() => { if (!controller.signal.aborted) setMeteringError('无法读取调用计量（权限不足或服务不可用）') })
    return () => controller.abort()
  }, [activeTab, meteringRevision, selectedRunId, sessionId])

  useEffect(() => {
    let alive = true
    void Promise.all([
      agentOsApi.listCustomizations().catch(() => []),
      agentOsApi.listMcpServers().catch(() => []),
      agentOsApi.experiments().catch(() => []),
    ]).then(([c, s, e]) => {
      if (!alive) return
      setCustoms(c)
      setMcpServers(s)
      setExperiments(e)
    })
    return () => { alive = false }
  }, [activeTab])

  const selectedTrace = traces.find(t => t.sessionId === sessionId && t.runId === selectedRunId)
  const reply = selectedRunId ? messages.findLast(m => m.role === 'assistant' && m.runId === selectedRunId) : undefined
  const active = live?.runId === selectedRunId ? live : undefined
  const currentPlan = active?.plan ?? reply?.plan ?? selectedTrace?.plan ?? []
  const currentSubagents = active?.subagents ?? reply?.subagents ?? selectedTrace?.subagents ?? []
  const currentArtifacts = active?.artifacts ?? reply?.artifacts ?? selectedTrace?.artifacts ?? []
  const displaySpans = active?.traceSpans ?? selectedTrace?.spans ?? []
  const metrics = selectedTrace?.metrics
  const recalledMemories = reply?.recalledMemories ?? readRecalledMemories(selectedTrace?.recalledMemories ?? metrics?.recalledMemories)
  const memoryEvidence = (
    <section className={css.card} aria-label="本轮召回的记忆">
      <div className={css.cardHead}><span className={css.cardTitle}>本轮召回的记忆</span></div>
      {recalledMemories?.length ? recalledMemories.map(memory => (
        <div key={memory.id} className={css.spanRow}>
          <div className={css.spanTop}>
            <strong style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{memory.title}</strong>
            {memory.version !== undefined && <span className={css.muted}>v{memory.version}</span>}
          </div>
        </div>
      )) : <p className={css.muted}>{recalledMemories ? '本轮未召回长期记忆。' : '暂无本轮的召回明细。'}</p>}
    </section>
  )
  const traceStatus = metrics?.verificationStatus === 'conflict' ? 'conflict'
    : metrics?.verificationStatus === 'verified' && (metrics.verifiedPassed === undefined || metrics.verifiedPassed === true) ? 'verified' : 'unverified'
  const maxSpanMs = Math.max(10, ...displaySpans.map(s => s.durationMs ?? 10))

  const activeLab = experiments.find(e => e.id === focusedExperimentId)
    ?? experiments.find(e => currentArtifacts.some(a => a.kind === 'lab_launch' && a.experimentId === e.id))
    ?? experiments[0]

  const kindClass = (kind: string): string => {
    if (kind === 'tool' || kind === 'mcp') return `${css.kindTag ?? ''} ${css.kindTagTool ?? ''}`
    if (kind === 'subagent') return `${css.kindTag ?? ''} ${css.kindTagSub ?? ''}`
    if (kind === 'verify') return `${css.kindTag ?? ''} ${css.kindTagVerify ?? ''}`
    return css.kindTag ?? ''
  }

  const metricValue = (value: number | null | undefined): string =>
    value === null || value === undefined ? '未返回/未上报' : value.toLocaleString('zh-CN')
  const attemptStatus = (status: string | null | undefined): string => ({
    succeeded: '已完成', rejected: '上游拒绝', not_sent: '未发送', failed: '调用失败',
    unknown: '结果未知，不重发', cancelled: '已取消', pending: '状态待确认',
  }[status ?? ''] ?? '状态未知')
  const renderAttempt = (attempt: ModelAttemptReceipt) => <li key={attempt.attemptId} data-attempt-status={attempt.status}>
    <details><summary>{attempt.role ?? '模型调用'} · {attemptStatus(attempt.status)} · {attempt.elapsedMs == null ? '耗时未记录' : `${attempt.elapsedMs.toLocaleString('zh-CN')} ms`}</summary>
      <dl className={css.meterFacts}>
        <dt>请求模型</dt><dd>{attempt.requestedModel ?? '自动选择'}</dd>
        <dt>下发模型</dt><dd>{attempt.sentModel ?? '未下发/未知'}</dd>
        <dt>响应模型</dt><dd>{attempt.responseModel ?? '上游未报告'}</dd>
        <dt>渠道</dt><dd>{attempt.provider ?? '未报告'} · {attempt.routeId ?? '路由未知'}</dd>
        <dt>推理档</dt><dd>{attempt.requestedEffort ?? '未请求'} → {attempt.effectiveEffort ?? '未下发'}（{attempt.effortStatus ?? '状态未知'}）</dd>
        <dt>输入</dt><dd>{metricValue(attempt.usage?.inputTokens)} tokens</dd>
        <dt>输出</dt><dd>{metricValue(attempt.usage?.outputTokens)} tokens</dd>
        <dt>缓存读取</dt><dd>{metricValue(attempt.usage?.cacheReadTokens)} tokens</dd>
        <dt>缓存写入</dt><dd>{metricValue(attempt.usage?.cacheWriteTokens)} tokens</dd>
        <dt>推理</dt><dd>{metricValue(attempt.usage?.reasoningTokens)} tokens</dd>
        <dt>合计</dt><dd>{attempt.usage?.totalTokens == null ? '合计未返回' : `${attempt.usage.totalTokens.toLocaleString('zh-CN')} tokens`}</dd>
        <dt>供应商费用</dt><dd>{attempt.cost ? `${attempt.cost.amount} ${attempt.cost.currency}（供应商报告）` : '未上报，不按零计'}</dd>
        {attempt.errorCode && <><dt>错误码</dt><dd>{attempt.errorCode}</dd></>}
      </dl>
    </details>
  </li>

  return (
    <aside className={css.pane} data-agent-split-pane>
      <div className={css.header}>
        <div className={css.tabs}>
          <button type="button" className={`${css.tab} ${activeTab === 'trace' ? css.tabActive : ''}`} onClick={() => onTabChange('trace')}>
            Trace 追踪
          </button>
          <button type="button" className={`${css.tab} ${activeTab === 'artifacts' ? css.tabActive : ''}`} onClick={() => onTabChange('artifacts')}>
            规划与产物
          </button>
          <button type="button" className={`${css.tab} ${activeTab === 'lab' ? css.tabActive : ''}`} onClick={() => onTabChange('lab')}>
            3D 实验联动
          </button>
          <button type="button" className={`${css.tab} ${activeTab === 'context' ? css.tabActive : ''}`} onClick={() => onTabChange('context')}>
            上下文工程
          </button>
        </div>
        <button type="button" className={css.closeBtn} aria-label="关闭分屏" title="关闭分屏" onClick={onClose}>
          <IconCloseOutlineRegular size={18} />
        </button>
      </div>

      <div className={css.body}>
        {activeTab === 'trace' && (
          <>
            {traces.length > 0 && (
              <select
                className={css.select}
                aria-label="选择追踪的运行"
                value={selectedRunId ?? ''}
                onChange={e => onSelectRun(e.target.value)}
              >
                {!selectedTrace && <option value={selectedRunId ?? ''}>{active ? '当前运行' : '此回复暂无追踪记录'}</option>}
                {traces.map((tr, index) => (
                  <option key={tr.runId} value={tr.runId}>
                    运行 {index + 1} · {executionLabel(tr.status)} · {tr.metrics?.totalDurationMs == null ? '耗时未记录' : `${tr.metrics.totalDurationMs}ms`}
                  </option>
                ))}
              </select>
            )}

            <div className={css.card}>
              <div className={css.cardHead}>
                <span className={css.cardTitle}>Observability 运行遥测</span>
                <span className={css.muted}>{active ? '运行中' : selectedTrace?.status === 'completed' ? '执行完成' : selectedTrace ? executionLabel(selectedTrace.status) : '暂无运行记录'}</span>
              </div>
              <PhysicsVerification verification={reply?.verification} traceStatus={traceStatus} problemStatus={reply?.problemStatus} />
              <div className={css.metricsGrid}>
                <div className={css.metric}>
                  <span className={css.metricVal}>{metrics?.totalDurationMs ?? (active ? Date.now() - active.startedAt : 0)}ms</span>
                  <span className={css.metricLbl}>总耗时</span>
                </div>
                <div className={css.metric}>
                  <span className={css.metricVal}>{metrics?.toolCalls ?? active?.tools.length ?? 0}</span>
                  <span className={css.metricLbl}>工具调用</span>
                </div>
                <div className={css.metric}>
                  <span className={css.metricVal}>{metrics?.subagentCalls ?? currentSubagents.length}</span>
                  <span className={css.metricLbl}>子 Agent</span>
                </div>
                <div className={css.metric}>
                  <span className={css.metricVal}>{metrics?.tokensIn == null ? '未记录' : metrics.tokensIn}</span>
                  <span className={css.metricLbl}>旧版估算输入</span>
                </div>
                <div className={css.metric}>
                  <span className={css.metricVal}>{metrics?.tokensOut == null ? '未记录' : metrics.tokensOut}</span>
                  <span className={css.metricLbl}>旧版估算输出</span>
                </div>
                <div className={css.metric}>
                  <span className={css.metricVal}>{recalledMemories?.length ?? metrics?.memoryHits ?? '未记录'}</span>
                  <span className={css.metricLbl}>记忆召回</span>
                </div>
              </div>
              <section className={css.metering} aria-label="模型调用计量">
                <h3>供应商请求记录 · 不等于物理正确率</h3>
                <p>运行墙钟时间：{metering?.taskWallMs == null ? '未记录' : `${metering.taskWallMs.toLocaleString('zh-CN')} ms`}；费用按成功答题计：未评阅。</p>
                {meteringError ? <><p role="status">{meteringError}</p><button type="button" onClick={() => { setMeteringError(''); setMeteringRevision(n => n + 1) }}>刷新计量</button></>
                  : !metering ? <p role="status">正在读取调用回执…</p>
                    : metering.attempts.length === 0 ? <p>暂无调用回执。旧版字符估算不能作为实测 tokens 或费用。</p>
                      : <ol>{metering.attempts.map(renderAttempt)}</ol>}
              </section>
            </div>

            {selectedRunId && memoryEvidence}

            <div className={css.card}>
              <div className={css.cardHead}>
                <span className={css.cardTitle}>执行步骤瀑布流 ({displaySpans.length})</span>
                <span className={css.muted}>{selectedTrace?.autonomyMode?.toUpperCase() ?? 'AUTO'}</span>
              </div>
              {displaySpans.length === 0 ? (
                <p className={css.muted}>发送一条物理问题后，此处将实时记录 Plan、LLM 推理、物理沙箱、MCP、Subagent 与 Critic 审校的全链路耗时与输入输出。</p>
              ) : (
                <div className={css.spanList}>
                  {displaySpans.map(sp => {
                    const dur = sp.durationMs ?? 10
                    const pct = Math.max(6, Math.min(100, Math.round((dur / maxSpanMs) * 100)))
                    return (
                      <div key={sp.id} className={css.spanRow} data-execution-status={sp.status}>
                        <div className={css.spanTop}>
                          <span className={kindClass(sp.kind)}>{sp.kind}</span>
                          <span style={{ flex: 1, fontWeight: 500 }}>{sp.label}</span>
                          <span className={css.muted}>{executionLabel(sp.status)}{sp.durationMs !== undefined && ` · ${sp.durationMs}ms`}</span>
                        </div>
                        <div className={css.barTrack}>
                          <div className={css.barFill} style={{ width: `${pct}%` }} />
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          </>
        )}

        {activeTab === 'artifacts' && (
          <>
            <div className={css.card}>
              <div className={css.cardHead}>
                <span className={css.cardTitle}>Live Planning 任务规划</span>
                <span className={css.muted}>{currentPlan.filter(s => s.status === 'done').length}/{currentPlan.length}</span>
              </div>
              {currentPlan.length === 0 ? (
                <p className={css.muted}>切换到 Plan / Turbo 模式或输入 /plan 指令，Agent 会自动拆解并实时同步步骤清单。</p>
              ) : (
                <div className={css.planList}>
                  {currentPlan.map(step => (
                    <div key={step.id} className={css.planRow}>
                      <span>{step.status === 'done' ? '✅' : step.status === 'in_progress' ? '⏳' : step.status === 'failed' ? '❌' : '○'}</span>
                      <span>{step.title}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className={css.card}>
              <div className={css.cardHead}>
                <span className={css.cardTitle}>Subagent 多智能体协作 ({currentSubagents.length})</span>
              </div>
              {currentSubagents.length === 0 ? (
                <p className={css.muted}>当主 Agent 派发物理验算、3D 实验架构或审校 Critic 子智能体时，会在此列出各自独立上下文的执行结果。</p>
              ) : (
                currentSubagents.map((sub, i) => (
                  <div key={sub.id ?? i} className={css.spanRow} data-execution-status={sub.status}>
                    <div className={css.spanTop}>
                      <span className={`${css.kindTag} ${css.kindTagSub}`}>{sub.label ?? sub.role}</span>
                      <span className={css.muted}>{executionLabel(sub.status)}{sub.durationMs !== undefined && ` · ${sub.durationMs}ms`}</span>
                    </div>
                    <div className={css.muted}>{sub.summary ?? sub.task}</div>
                  </div>
                ))
              )}
            </div>

            <div className={css.card}>
              <div className={css.cardHead}>
                <span className={css.cardTitle}>产物 Artifacts ({currentArtifacts.length})</span>
              </div>
              {currentArtifacts.length === 0 ? (
                <p className={css.muted}>暂无产物。输入 /lab 可让 Agent 生成可一键启动的 3D 实验卡片。</p>
              ) : (
                currentArtifacts.map(art => (
                  <div key={art.id} className={css.spanRow}>
                    <div className={css.spanTop}>
                      <strong>{art.title}</strong>
                      <span className={css.kindTag}>{art.kind === 'lab_launch' ? '3D 实验' : '记忆'}</span>
                    </div>
                    {art.formula && <div className={css.formulaBox}>{art.formula}</div>}
                    {(art.reason || art.summary) && <div className={css.muted}>{art.reason ?? art.summary}</div>}
                    {art.kind === 'lab_launch' && art.experimentId && (
                      <button
                        type="button"
                        className={css.actionBtn}
                        onClick={() => { void runtime.openExperimentById(art.experimentId!) }}
                      >
                        启动 3D 交互实验 →
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          </>
        )}

        {activeTab === 'lab' && (
          <>
            <div className={css.card}>
              <div className={css.cardHead}>
                <span className={css.cardTitle}>快速切换物理 3D 模型</span>
              </div>
              <select
                className={css.select}
                value={activeLab?.id ?? ''}
                onChange={e => onSelectExperiment(e.target.value)}
              >
                {experiments.map(exp => (
                  <option key={exp.id} value={exp.id}>{exp.title}</option>
                ))}
              </select>
              {activeLab && (
                <>
                  <div className={css.formulaBox}>{activeLab.formula}</div>
                  <p className={css.muted}>{activeLab.summary}</p>
                  <button
                    type="button"
                    className={css.actionBtn}
                    onClick={() => { void runtime.openExperimentById(activeLab.id) }}
                  >
                    在 Gemini 3D 实验室中打开《{activeLab.title}》
                  </button>
                </>
              )}
            </div>

            <div className={css.card}>
              <span className={css.cardTitle}>共点力动态平衡五法速查</span>
              {experiments.filter(e => e.id.startsWith('dynamic-eq-')).map(exp => (
                <div key={exp.id} className={css.spanRow}>
                  <div className={css.spanTop}>
                    <strong>{exp.title}</strong>
                    <button
                      type="button"
                      className={css.secondaryBtn}
                      onClick={() => { void runtime.openExperimentById(exp.id) }}
                    >
                      打开 3D
                    </button>
                  </div>
                  <div className={css.muted}>{exp.formula}</div>
                </div>
              ))}
            </div>
          </>
        )}

        {activeTab === 'context' && (
          <>
            <div className={css.card}>
              <div className={css.cardHead}>
                <span className={css.cardTitle}>已启用 Skills & Rules ({customs.filter(c => c.enabled && (c.kind === 'skill' || c.kind === 'rule')).length})</span>
                <button type="button" className={css.secondaryBtn} onClick={() => runtime.openSurface('customizations')}>管理</button>
              </div>
              {customs.filter(c => c.enabled && (c.kind === 'skill' || c.kind === 'rule')).slice(0, 8).map(c => (
                <div key={c.id} className={css.spanRow}>
                  <div className={css.spanTop}>
                    <span className={css.kindTag}>{c.kind === 'skill' ? 'Skill' : 'Rule'}</span>
                    <span style={{ flex: 1, fontWeight: 500 }}>{c.name}</span>
                  </div>
                  <div className={css.muted}>{c.description}</div>
                </div>
              ))}
            </div>

            {selectedRunId && memoryEvidence}

            <div className={css.card}>
              <div className={css.cardHead}>
                <span className={css.cardTitle}>已挂载 MCP 工具协议 ({mcpServers.filter(s => s.enabled).length})</span>
              </div>
              {mcpServers.filter(s => s.enabled).map(srv => (
                <div key={srv.id} className={css.spanRow}>
                  <div className={css.spanTop}>
                    <strong>{srv.name}</strong>
                    <span className={css.badgeOk}>{srv.tools.length} 工具</span>
                  </div>
                  <div className={css.muted}>{srv.description}</div>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </aside>
  )
}
