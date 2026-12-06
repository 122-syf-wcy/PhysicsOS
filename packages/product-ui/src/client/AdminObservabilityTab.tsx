import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { AdminCard, AdminCardHead, AdminCardMeta, AdminCardTitle, AdminEmpty, AdminStats } from './AdminPrimitives.tsx'
import { AdminSectionTabs } from './AdminSectionTabs.tsx'
import type {
  KnowledgeIndexHealth,
  ObservabilityApi,
  ObservabilityMetric,
  ObservabilityRun,
  ObservabilityRunDetail,
  ObservabilitySpan,
} from './observability-api.ts'
import css from './AdminObservabilityTab.module.css'

type Section = 'agent' | 'knowledge'

const statusLabel = (status: string): string => ({
  queued: '排队中', running: '运行中', waiting: '等待继续', completed: '完成',
  failed: '失败', cancelled: '已取消', interrupted: '中断', retrying: '重试/接管',
  degraded: '降级', skipped: '跳过', partial: '部分采集', available: '可用', none: '未采集',
} as Record<string, string>)[status] ?? status

const stageLabel = (stage: string): string => ({
  agent_execution: 'Agent 执行', tool_call: '工具调用', pi_turn: 'Pi 教学编排',
  condition_assessment: '题目条件评估', verification: '结论核验', compute_verification: 'Physics Compute',
  publication: '安全发布', retrieval_embedding: '查询向量化', retrieval_lexical: '关键词检索',
  retrieval_vector: '向量检索', retrieval_fusion: '候选融合', retrieval_rerank: '重排',
  retrieval_complete: '检索结果',
} as Record<string, string>)[stage] ?? stage

const formatDuration = (ms: number | null | undefined): string => {
  if (ms === null || ms === undefined) return '未采集'
  return ms < 1_000 ? `${ms} ms` : `${(ms / 1_000).toFixed(2)} s`
}

const formatTime = (value: string | null | undefined): string => {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isNaN(date.valueOf()) ? '—' : date.toLocaleString('zh-CN', { hour12: false })
}

const graphLabel = (graphName: string): string => {
  if (graphName.includes('visualization')) return '可视化生成 Agent'
  if (graphName.includes('pi')) return 'Pi 教学 Agent'
  if (graphName.includes('tutor')) return '教学辅导 Agent'
  if (graphName.includes('retrieval')) return '知识检索'
  return graphName
}

const shortId = (value: string): string =>
  value.length <= 18 ? value : `${value.slice(0, 8)}…${value.slice(-6)}`

const integerText = new Intl.NumberFormat('zh-CN')
const compactTokenCount = (value: number): string => {
  if (value < 1_000) return integerText.format(value)
  const compact = value / 1_000
  return `${compact >= 100 ? Math.round(compact) : compact.toFixed(1).replace(/\\.0$/, '')}k`
}

const sumNumbers = (values: readonly (number | null | undefined)[]): number | null => {
  const present = values.filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
  return present.length ? present.reduce((total, value) => total + value, 0) : null
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : '请求失败，请重试。'
}

export function AdminObservabilityTab({ api }: { readonly api: ObservabilityApi }) {
  const [section, setSection] = useState<Section>('agent')
  return <AdminSectionTabs label="运行观测" value={section} onChange={setSection} items={[
    { id: 'agent', label: 'Agent 运行' },
    { id: 'knowledge', label: '知识检索与索引' },
  ]}>
    {section === 'agent' ? <AgentRuns api={api} /> : <KnowledgeDiagnostics api={api} />}
  </AdminSectionTabs>
}

function AgentRuns({ api }: { readonly api: ObservabilityApi }) {
  const [runIdInput, setRunIdInput] = useState('')
  const [modelIdInput, setModelIdInput] = useState('')
  const [statusInput, setStatusInput] = useState('')
  const [rangeDays, setRangeDays] = useState(14)
  const [query, setQuery] = useState<{ runId?: string; modelId?: string; status?: string; rangeDays: number }>({ rangeDays: 14 })
  const [page, setPage] = useState(1)
  const [runs, setRuns] = useState<readonly ObservabilityRun[]>([])
  const [total, setTotal] = useState(0)
  const [retention, setRetention] = useState(14)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [selectedId, setSelectedId] = useState('')
  const [detail, setDetail] = useState<ObservabilityRunDetail>()
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState('')
  const [refresh, setRefresh] = useState(0)

  const applyQuery = (nextRangeDays = rangeDays) => {
    setPage(1)
    setSelectedId('')
    setDetail(undefined)
    setQuery({
      ...(runIdInput.trim() ? { runId: runIdInput.trim() } : {}),
      ...(modelIdInput.trim() ? { modelId: modelIdInput.trim() } : {}),
      ...(statusInput ? { status: statusInput } : {}),
      rangeDays: nextRangeDays,
    })
  }
  const submit = (event: FormEvent): void => {
    event.preventDefault()
    applyQuery()
  }
  const reset = (): void => {
    setRunIdInput('')
    setModelIdInput('')
    setStatusInput('')
    setRangeDays(14)
    setPage(1)
    setSelectedId('')
    setDetail(undefined)
    setQuery({ rangeDays: 14 })
  }

  useEffect(() => {
    let current = true
    const to = new Date(), from = new Date(to.valueOf() - query.rangeDays * 86_400_000)
    setLoading(true); setError('')
    api.listRuns({
      page,
      limit: 25,
      ...(query.runId ? { runId: query.runId } : {}),
      ...(query.modelId ? { modelId: query.modelId } : {}),
      ...(query.status ? { status: query.status } : {}),
      fromAt: from.toISOString(), toAt: to.toISOString(),
    }).then(result => {
      if (!current) return
      setRuns(result.items); setTotal(result.total); setRetention(result.detailRetentionDays)
      setSelectedId(currentId => result.items.some(item => item.runId === currentId)
        ? currentId : result.items[0]?.runId ?? '')
    }).catch(reason => { if (current) setError(errorText(reason)) })
      .finally(() => { if (current) setLoading(false) })
    return () => { current = false }
  }, [api, page, query, refresh])

  useEffect(() => {
    if (!selectedId) { setDetail(undefined); return }
    let current = true
    setDetailLoading(true); setDetailError(''); setDetail(undefined)
    api.getRun(selectedId).then(value => {
      if (current) {
        setDetail(value)
        setRetention(value.detailRetentionDays)
      }
    })
      .catch(reason => { if (current) setDetailError(errorText(reason)) })
      .finally(() => { if (current) setDetailLoading(false) })
    return () => { current = false }
  }, [api, selectedId, refresh])

  const visibleStats = useMemo(() => {
    const active = runs.filter(run => ['queued', 'running', 'waiting'].includes(run.status)).length
    const failed = runs.filter(run => ['failed', 'interrupted'].includes(run.status)).length
    const durations = runs.map(run => run.totalDurationMs).filter(value => Number.isFinite(value))
    const average = durations.length ? Math.round(durations.reduce((sum, value) => sum + value, 0) / durations.length) : null
    return { active, failed, average }
  }, [runs])
  const maxPage = Math.max(1, Math.ceil(total / 25))

  return <div className={css.layout}>
    <AdminCard className={css.browserCard}>
      <AdminCardHead className={css.pageHead}>
        <div>
          <span className={css.eyebrow}>运行观测</span>
          <AdminCardTitle>Agent 运行记录</AdminCardTitle>
          <AdminCardMeta>只看结构化执行遥测；原始对话、提示词和模型思维不会展示。详情保留 {retention} 天。</AdminCardMeta>
        </div>
        <button type="button" className={css.refresh} onClick={() => setRefresh(value => value + 1)}>刷新</button>
      </AdminCardHead>

      <AdminStats className={css.overviewStats} items={[
        { key: 'total', label: '条筛选运行', value: integerText.format(total) },
        { key: 'active', label: '本页进行中', value: visibleStats.active },
        { key: 'failed', label: '本页失败/中断', value: visibleStats.failed, warn: visibleStats.failed > 0 },
        { key: 'average', label: '本页平均耗时', value: formatDuration(visibleStats.average) },
      ]} />

      <form className={css.filters} onSubmit={submit} aria-label="运行筛选">
        <label><span>时间范围</span><select value={rangeDays} onChange={event => setRangeDays(Number(event.currentTarget.value))}>
          <option value={1}>最近 24 小时</option><option value={7}>最近 7 天</option><option value={14}>最近 14 天</option>
        </select></label>
        <label><span>状态</span><select value={statusInput} onChange={event => setStatusInput(event.currentTarget.value)}>
          <option value="">全部状态</option><option value="completed">完成</option><option value="failed">失败</option>
          <option value="running">运行中</option><option value="queued">排队中</option><option value="cancelled">已取消</option>
          <option value="interrupted">中断</option>
        </select></label>
        <label><span>模型 ID</span><input value={modelIdInput} placeholder="例如模型别名" onChange={event => setModelIdInput(event.currentTarget.value)} maxLength={200} /></label>
        <label><span>Run ID</span><input value={runIdInput} placeholder="输入完整或部分 ID" onChange={event => setRunIdInput(event.currentTarget.value)} maxLength={200} /></label>
        <div className={css.filterActions}>
          <button type="submit" className={css.primaryButton}>查询</button>
          <button type="button" className={css.refresh} onClick={reset}>重置</button>
        </div>
      </form>
      {error && <p className={css.error} role="alert">{error}</p>}

      <div className={css.runSplit}>
        <section className={css.runListPanel} aria-label="Agent 运行列表" aria-busy={loading}>
          <div className={css.panelTitle}><strong>运行列表</strong><span>{loading ? '更新中' : `本页 ${runs.length} 条`}</span></div>
          <div className={css.runList}>
            {runs.map(run => <button type="button" key={run.runId} className={`${css.runItem} ${selectedId === run.runId ? css.runSelected : ''}`}
              onClick={() => setSelectedId(run.runId)} aria-pressed={selectedId === run.runId}
              aria-label={`查看运行 ${run.runId}，状态${statusLabel(run.status)}`}>
              <span className={css.runItemTop}><Status value={run.status} /><time>{formatTime(run.createdAt)}</time></span>
              <strong className={css.runTitle}>{graphLabel(run.graphName)}</strong>
              <span className={css.runIdLine} title={run.runId}>ID {shortId(run.runId)}</span>
              <span className={css.runFooter}>
                <span>{formatDuration(run.totalDurationMs)}</span>
                <span>遥测 {statusLabel(run.telemetryStatus)}</span>
              </span>
              {run.errorCode && <span className={css.inlineError}>{run.errorCode}</span>}
            </button>)}
          </div>
          {!loading && runs.length === 0 && <AdminEmpty>{error ? '记录暂不可用。' : '此时间范围内没有运行记录。'}</AdminEmpty>}
          {loading && <p className={css.muted}>正在加载运行记录…</p>}
          <div className={css.pagination}>
            <button type="button" disabled={page <= 1 || loading} onClick={() => setPage(value => value - 1)}>上一页</button>
            <span>{page} / {maxPage} · 共 {integerText.format(total)}</span>
            <button type="button" disabled={page >= maxPage || loading} onClick={() => setPage(value => value + 1)}>下一页</button>
          </div>
        </section>
        <section className={css.runDetail} aria-label="运行详情" aria-live="polite" aria-busy={detailLoading}>
          {detailLoading && <p className={css.muted}>正在读取阶段时间线…</p>}
          {detailError && <p className={css.error} role="alert">{detailError}</p>}
          {!detailLoading && !detailError && !detail && <AdminEmpty>选择左侧运行记录查看执行路径。</AdminEmpty>}
          {detail && <RunDetailView detail={detail} />}
        </section>
      </div>
    </AdminCard>
  </div>
}

function Status({ value }: { readonly value: string }) {
  const tone = value === 'completed' ? 'good' : ['failed', 'interrupted'].includes(value) ? 'critical'
    : ['running', 'queued', 'waiting'].includes(value) ? 'info' : 'neutral'
  return <span className={`${css.status} ${css[`status_${tone}`]}`}>{statusLabel(value)}</span>
}

function RunDetailView({ detail }: { readonly detail: ObservabilityRunDetail }) {
  const combined = useMemo(() => [
    ...detail.spans.map(span => ({ kind: 'span' as const, at: span.startedAt, span })),
    ...detail.modelAttempts.filter(item => item.startedAt).map(attempt => ({ kind: 'model' as const, at: attempt.startedAt!, attempt })),
  ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)), [detail])
  const inputTokens = sumNumbers(detail.modelAttempts.map(item => item.inputTokens))
  const outputTokens = sumNumbers(detail.modelAttempts.map(item => item.outputTokens))
  const failedStages = detail.spans.filter(span => ['failed', 'interrupted'].includes(span.status)).length
    + detail.modelAttempts.filter(item => ['failed', 'unknown', 'rejected'].includes(item.status)).length
  return <>
    <div className={css.detailHeader}>
      <div className={css.detailTitleBlock}>
        <span className={css.eyebrow}>运行详情</span>
        <h3>{graphLabel(detail.graphName)}</h3>
        <p><code title="完整 Run ID">{detail.runId}</code></p>
      </div>
      <Status value={detail.status} />
    </div>
    <AdminStats className={css.detailStats} items={[
      { key: 'duration', label: '总耗时', value: formatDuration(detail.totalDurationMs) },
      { key: 'stages', label: '采集阶段', value: detail.spans.length },
      { key: 'models', label: '模型调用', value: detail.modelAttempts.length },
      { key: 'tokens', label: 'Token 入/出', value: inputTokens === null && outputTokens === null
        ? '—' : `${compactTokenCount(inputTokens ?? 0)}/${compactTokenCount(outputTokens ?? 0)}` },
      { key: 'telemetry', label: '遥测完整度', value: statusLabel(detail.telemetryStatus), warn: detail.telemetryStatus !== 'available' },
    ]} />
    {detail.errorCode && <p className={css.errorCode}>失败码：{detail.errorCode}</p>}
    {detail.telemetryStatus !== 'available' && <p className={css.notice}>阶段数据不完整；未采集不代表成功，也不会用推测值补齐。</p>}
    <div className={css.sectionHeader}>
      <div><h3 className={css.sectionHeading}>执行路径</h3>
        <p>按开始时间排序，区分平台阶段与模型调用；失败项会用错误码标出。</p></div>
      <span className={failedStages ? css.inlineError : css.successText}>{failedStages ? `${failedStages} 个异常节点` : '未见异常节点'}</span>
    </div>
    {combined.length === 0 ? <AdminEmpty>没有可展示的阶段或模型调用记录。</AdminEmpty> : <ol className={css.timeline}>
      {combined.map((item, index) => item.kind === 'span'
        ? <li key={`s-${item.span.stage}-${item.span.attempt}-${index}`} className={css.timelineItem}>
          <div className={css.timelineRail}><span>阶段</span><time>{formatTime(item.span.startedAt)}</time></div>
          <div className={css.timelineCard}>
            <div className={css.timelineTitle}><strong>{stageLabel(item.span.stage)}</strong><Status value={item.span.status} /></div>
            <div className={css.timelineMeta}><span>耗时 {formatDuration(item.span.durationMs)}</span><span>尝试 {item.span.attempt}</span></div>
            <SpanAttributes span={item.span} />
            {item.span.errorCode && <code className={css.timelineError}>{item.span.errorCode}</code>}
          </div>
        </li>
        : <li key={`m-${item.attempt.attemptId}`} className={css.timelineItem}>
          <div className={css.timelineRail}><span>模型</span><time>{formatTime(item.attempt.startedAt)}</time></div>
          <div className={css.timelineCard}>
            <div className={css.timelineTitle}><strong>模型调用 · {item.attempt.role || 'Agent'}</strong><Status value={item.attempt.status} /></div>
            <div className={css.timelineMeta}><span>{formatDuration(item.attempt.elapsedMs)}</span><span>{item.attempt.modelId || '模型未识别'}</span></div>
            <p className={css.attributeLine}>{item.attempt.provider ? `提供方：${item.attempt.provider} · ` : ''}{item.attempt.routeId ? `路由：${item.attempt.routeId} · ` : ''}
              Token：输入 {item.attempt.inputTokens ?? '—'} / 输出 {item.attempt.outputTokens ?? '—'}
              {item.attempt.costAmount ? ` · 成本 ${item.attempt.costAmount} ${item.attempt.costCurrency ?? ''}` : ''}</p>
            {item.attempt.errorCode && <code className={css.timelineError}>{item.attempt.errorCode}</code>}
          </div>
        </li>)}
    </ol>}
    <p className={css.privacyNote}>仅显示阶段、耗时、状态和脱敏错误码；不会展示原题、查询文本、工具参数/结果或模型回复。</p>
  </>
}

function SpanAttributes({ span }: { readonly span: ObservabilitySpan }) {
  const attributes = span.attributes
  const rows: string[] = []
  const mode = attributes.retrievalMode
  if (typeof mode === 'string') rows.push(`检索模式：${mode}`)
  if (typeof attributes.scoreKind === 'string') rows.push(`分数类型：${attributes.scoreKind}`)
  if (typeof attributes.rerankBackend === 'string') rows.push(`重排后端：${attributes.rerankBackend}`)
  if (typeof attributes.executor === 'string') rows.push(`执行器：${attributes.executor}`)
  if (typeof attributes.runtime === 'string') rows.push(`运行框架：${attributes.runtime}`)
  if (typeof attributes.toolCategory === 'string') rows.push(`工具类别：${attributes.toolCategory}`)
  if (typeof attributes.toolName === 'string') rows.push(`工具：${attributes.toolName}`)
  if (typeof attributes.queueWaitMs === 'number') rows.push(`排队：${formatDuration(attributes.queueWaitMs)}`)
  const counts = [
    ['lexicalCandidates', '关键词候选'], ['vectorCandidates', '向量候选'],
    ['fusionCandidates', '融合候选'], ['rerankCandidates', '重排候选'], ['resultCount', '最终结果'],
  ] as const
  const countText = counts.flatMap(([key, label]) => typeof attributes[key] === 'number' ? [`${label} ${attributes[key]}`] : [])
  rows.push(...countText)
  const degraded = attributes.degradedChannels
  if (Array.isArray(degraded) && degraded.length) rows.push(`降级通道：${degraded.join('、')}`)
  const rankings = attributes.rankings
  if (Array.isArray(rankings) && rankings.length) {
    const text = rankings.slice(0, 5).map((row, index) => {
      if (typeof row !== 'object' || row === null) return ''
      const item = row as Record<string, unknown>
      return `候选${index + 1}：融合 ${item.fusionRank ?? '—'} (${item.fusionScore ?? '—'}) / 关键词 ${item.lexicalRank ?? '—'} / 向量 ${item.vectorRank ?? '—'} / 最终 ${item.finalRank ?? '—'} (${item.finalScore ?? '—'})`
    }).filter(Boolean).join('；')
    if (text) rows.push(text)
  }
  return rows.length ? <p className={css.attributeLine}>{rows.join(' · ')}</p> : null
}

function KnowledgeDiagnostics({ api }: { readonly api: ObservabilityApi }) {
  const [index, setIndex] = useState<KnowledgeIndexHealth>()
  const [metrics, setMetrics] = useState<readonly ObservabilityMetric[]>([])
  const [days, setDays] = useState(30)
  const [selectedStage, setSelectedStage] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [refresh, setRefresh] = useState(0)
  useEffect(() => {
    let current = true
    setLoading(true); setError('')
    Promise.all([api.indexHealth(), api.metrics(days)]).then(([health, report]) => {
      if (!current) return
      setIndex(health); setMetrics(report.items)
      const stageNames = [...new Set(
        report.items.filter(item => item.stage.startsWith('retrieval_')).map(item => item.stage),
      )].sort()
      setSelectedStage(previous => stageNames.includes(previous) ? previous : stageNames[0] ?? '')
    }).catch(reason => { if (current) setError(errorText(reason)) })
      .finally(() => { if (current) setLoading(false) })
    return () => { current = false }
  }, [api, days, refresh])

  const retrievalMetrics = useMemo(
    () => metrics.filter(item => item.stage.startsWith('retrieval_')),
    [metrics],
  )
  const stageOptions = useMemo(() => [...new Set(retrievalMetrics.map(item => item.stage))].sort(), [retrievalMetrics])
  const stageRows = useMemo(
    () => selectedStage ? retrievalMetrics.filter(item => item.stage === selectedStage) : [],
    [retrievalMetrics, selectedStage],
  )
  const trend = useMemo(() => {
    const byDay = new Map<string, { count: number; duration: number; unknown: number }>()
    for (const row of stageRows) {
      const current = byDay.get(row.day) ?? { count: 0, duration: 0, unknown: 0 }
      current.count += row.count
      current.duration += row.durationTotalMs
      current.unknown += row.latencyBuckets.unknown ?? 0
      byDay.set(row.day, current)
    }
    const today = new Date()
    const todayUtc = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate())
    return Array.from({ length: days }, (_, index) => {
      const day = new Date(todayUtc - (days - index - 1) * 86_400_000).toISOString().slice(0, 10)
      const value = byDay.get(day)
      const knownCount = value ? value.count - value.unknown : 0
      return {
        day,
        count: value?.count ?? 0,
        average: value && knownCount > 0 ? value.duration / knownCount : null,
      }
    })
  }, [days, stageRows])

  return <div className={css.knowledgeLayout} aria-busy={loading}>
    <AdminCard>
      <AdminCardHead><div><AdminCardTitle>知识索引状态</AdminCardTitle>
        <AdminCardMeta>PostgreSQL + pgvector · 仅聚合计数，不扫描或展示向量内容</AdminCardMeta></div>
        <button type="button" className={css.refresh} onClick={() => setRefresh(value => value + 1)}>刷新</button>
      </AdminCardHead>
      {error && <p className={css.error} role="alert">{error}</p>}
      {index && <>
        <AdminStats items={[
          { key: 'docs', label: '文档总量', value: index.documentsTotal },
          { key: 'published', label: '已发布', value: index.documentsPublished },
          { key: 'chunks', label: '当前分块', value: index.activeChunks },
          { key: 'coverage', label: '向量覆盖', value: `${index.embeddingCoveragePercent}%` },
        ]} />
        <div className={css.healthGrid}>
          <HealthItem label="Embedding 服务配置" value={index.embeddingConfigured ? '已配置' : '未配置'} />
          <HealthItem label="向量索引开关" value={index.vectorIndexEnabled ? '开启' : '关闭'} />
          <HealthItem label="HNSW 索引" value={index.vectorHnswIndexPresent === null || index.vectorHnswIndexPresent === undefined
            ? '当前数据库类型不可检测' : index.vectorHnswIndexPresent ? '已发现' : '未发现'} />
          <HealthItem label="重排" value={index.rerankEnabled ? '开启' : '关闭'} />
          <HealthItem label="向量维度" value={String(index.vectorDimensions)} />
          <HealthItem label="已索引模型数" value={String(index.embeddingModelCount)} />
        </div>
        <p className={css.notice}>HNSW 状态只代表索引存在，不证明某次查询使用了它；Embedding 模型数也不代表已确认当前查询服务与索引模型匹配，此项目前为未知。</p>
      </>}
      {loading && !index && <p className={css.muted}>正在读取索引元数据…</p>}
    </AdminCard>

    <AdminCard>
      <AdminCardHead><div><AdminCardTitle>检索阶段与趋势</AdminCardTitle>
        <AdminCardMeta>记录真实执行的 lexical、vector、融合与重排；历史检索不会重跑</AdminCardMeta></div></AdminCardHead>
      <div className={css.flow} aria-label="典型知识检索流程">
        {['查询', '向量化', '关键词 / 向量', 'RRF 融合', '可选重排', '返回结果'].map((item, index) => <span key={item}>
          <strong>{item}</strong>{index < 5 && <i aria-hidden="true">→</i>}
        </span>)}
      </div>
      <div className={css.filters}>
        <label>统计范围<select value={days} onChange={event => setDays(Number(event.currentTarget.value))}>
          <option value={7}>最近 7 天</option><option value={30}>最近 30 天</option><option value={90}>最近 90 天</option>
        </select></label>
        <label>阶段<select value={selectedStage} onChange={event => setSelectedStage(event.currentTarget.value)}>
          <option value="">选择阶段</option>{stageOptions.map(stage => <option key={stage} value={stage}>{stageLabel(stage)}</option>)}
        </select></label>
      </div>
      {loading && metrics.length === 0 && <p className={css.muted}>正在读取检索遥测…</p>}
      {!loading && stageRows.length === 0 && <AdminEmpty>暂无检索阶段数据。新的检索运行完成后会逐步显示。</AdminEmpty>}
      {trend.length > 1 && selectedStage && <ObservationTrend rows={trend} stage={stageLabel(selectedStage)} />}
      {stageRows.length > 0 && <div className={css.tableWrap}>
        <table className={css.table}>
          <caption>按日期、阶段和状态统计的检索遥测；图表展示所选阶段的平均耗时，以下表格提供完整数据。</caption>
          <thead><tr><th>日期</th><th>阶段</th><th>状态 / 错误</th><th>次数</th><th>平均耗时</th><th>总耗时</th></tr></thead>
          <tbody>{stageRows.map((row, index) => <tr key={`${row.day}/${row.stage}/${row.status}/${row.errorCode ?? ''}/${index}`}>
            <td>{row.day}</td><td>{stageLabel(row.stage)}</td><td>{statusLabel(row.status)}{row.errorCode ? ` · ${row.errorCode}` : ''}</td>
            <td>{row.count}</td><td>{formatDuration(row.count ? Math.round(row.durationTotalMs / row.count) : null)}</td>
            <td>{formatDuration(row.durationTotalMs)}</td>
          </tr>)}</tbody>
        </table>
      </div>}
      <p className={css.privacyNote}>排名仅显示匿名候选序号和 channel rank；不保存查询文本、文档标题、片段、chunk ID 或原始向量。RRF / reranker 分数不是相似度或置信度。</p>
    </AdminCard>
  </div>
}

function HealthItem({ label, value }: { readonly label: string; readonly value: string }) {
  return <div className={css.healthItem}><span>{label}</span><strong>{value}</strong></div>
}

function ObservationTrend({ rows, stage }: { readonly rows: readonly { day: string; count: number; average: number | null }[]; readonly stage: string }) {
  const width = 720, height = 230
  const margin = { top: 18, right: 22, bottom: 34, left: 56 }
  const plotWidth = width - margin.left - margin.right, plotHeight = height - margin.top - margin.bottom
  const max = Math.max(1, ...rows.map(row => row.average ?? 0))
  const magnitude = 10 ** Math.floor(Math.log10(max))
  const ratio = max / magnitude
  const step = ratio <= 1 ? 1 : ratio <= 2 ? 2 : ratio <= 5 ? 5 : 10
  const ceiling = step * magnitude
  const points = rows.map((row, index) => ({
    ...row,
    x: margin.left + (rows.length <= 1 ? plotWidth / 2 : index * plotWidth / (rows.length - 1)),
    y: row.average === null ? null : margin.top + plotHeight - row.average / ceiling * plotHeight,
  }))
  const segments: string[] = []
  let currentPath = ''
  for (const point of points) {
    if (point.y === null) {
      if (currentPath) segments.push(currentPath)
      currentPath = ''
      continue
    }
    currentPath += `${currentPath ? ' L' : 'M'}${point.x.toFixed(1)},${point.y.toFixed(1)}`
  }
  if (currentPath) segments.push(currentPath)
  const ticks = [0, ceiling / 2, ceiling]
  const formatAxisValue = (value: number): string => new Intl.NumberFormat('zh-CN', {
    maximumFractionDigits: ceiling < 10 ? 1 : 0,
  }).format(value)
  const xLabels = points.filter((_point, index) => index === 0 || index === points.length - 1 || index % Math.ceil(points.length / 4) === 0)
  const measured = points.filter(point => point.y !== null && point.average !== null)
  return <section className={css.trend} aria-label={`${stage}每日平均耗时趋势`}>
    <h3 className={css.sectionHeading}>{stage} · 每日平均耗时</h3>
    <svg className={css.trendSvg} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${stage}每日平均耗时折线图，单位毫秒；下方表格提供全部数据`}>
      {ticks.map(value => {
        const y = margin.top + plotHeight - value / ceiling * plotHeight
        return <g key={value}><line x1={margin.left} x2={width - margin.right} y1={y} y2={y} className={css.gridLine} />
          <text x={margin.left - 9} y={y + 4} textAnchor="end" className={css.axisText}>{formatAxisValue(value)}</text></g>
      })}
      <line x1={margin.left} x2={width - margin.right} y1={margin.top + plotHeight} y2={margin.top + plotHeight} className={css.axisLine} />
      {segments.map((path, index) => <path key={index} d={path} className={css.trendLine} />)}
      {measured.map(point => <g key={point.day}>
        <circle cx={point.x} cy={point.y!} r="12" className={css.pointHit} tabIndex={0} role="img"
          aria-label={`${point.day}，平均 ${Math.round(point.average!)} 毫秒，${point.count} 次`}>
          <title>{`${point.day} · ${Math.round(point.average!)} ms · ${point.count} 次`}</title>
        </circle>
        <circle cx={point.x} cy={point.y!} r="4" className={css.trendPoint} aria-hidden="true" />
      </g>)}
      {xLabels.map(point => <text key={point.day} x={point.x} y={height - 8} textAnchor="middle" className={css.axisText}>{point.day.slice(5)}</text>)}
    </svg>
    <p className={css.muted}>单一序列按日期显示；无运行或时长未知的日期留空，不补零。悬停或键盘聚焦节点可读详情。</p>
  </section>
}
