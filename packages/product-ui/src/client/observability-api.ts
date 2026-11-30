export type ObservabilityStatus = 'queued' | 'running' | 'waiting' | 'completed' | 'failed' | 'cancelled' | 'interrupted'
export type TelemetryState = 'available' | 'partial' | 'none'

export interface ObservabilityRun {
  readonly runId: string
  readonly graphName: string
  readonly status: string
  readonly errorCode?: string | null
  readonly modelId?: string | null
  readonly createdAt: string
  readonly completedAt?: string | null
  readonly totalDurationMs: number
  readonly queueWaitMs?: number | null
  readonly telemetryStatus: TelemetryState
  readonly detailRetentionDays: number
}

export interface ObservabilitySpan {
  readonly stage: string
  readonly status: string
  readonly attempt: number
  readonly startedAt: string
  readonly durationMs?: number | null
  readonly errorCode?: string | null
  readonly attributes: Readonly<Record<string, unknown>>
}

export interface ObservabilityModelAttempt {
  readonly attemptId: string
  readonly role?: string | null
  readonly status: string
  readonly errorCode?: string | null
  readonly startedAt?: string | null
  readonly elapsedMs?: number | null
  readonly modelId?: string | null
  readonly provider?: string | null
  readonly routeId?: string | null
  readonly inputTokens?: number | null
  readonly outputTokens?: number | null
  readonly cacheReadTokens?: number | null
  readonly cacheWriteTokens?: number | null
  readonly costAmount?: string | null
  readonly costCurrency?: string | null
}

export interface ObservabilityRunDetail extends Omit<ObservabilityRun, 'modelId' | 'queueWaitMs'> {
  readonly spans: readonly ObservabilitySpan[]
  readonly modelAttempts: readonly ObservabilityModelAttempt[]
}

export interface ObservabilityRunPage {
  readonly items: readonly ObservabilityRun[]
  readonly total: number
  readonly page: number
  readonly limit: number
  readonly detailRetentionDays: number
}

export interface ObservabilityMetric {
  readonly day: string
  readonly stage: string
  readonly status: string
  readonly errorCode?: string | null
  readonly count: number
  readonly durationTotalMs: number
  readonly latencyBuckets: Readonly<Record<string, number>>
}

export interface ObservabilityMetrics {
  readonly days: number
  readonly items: readonly ObservabilityMetric[]
}

export interface KnowledgeIndexHealth {
  readonly documentsTotal: number
  readonly documentsPublished: number
  readonly activeChunks: number
  readonly embeddedChunks: number
  readonly embeddingCoveragePercent: number
  readonly embeddingModelCount: number
  readonly vectorDimensions: number
  readonly embeddingConfigured: boolean
  readonly vectorIndexEnabled: boolean
  readonly vectorHnswIndexPresent?: boolean | null
  readonly rerankEnabled: boolean
}

export interface ListObservabilityRunsInput {
  readonly page?: number
  readonly limit?: number
  readonly runId?: string
  readonly status?: string
  readonly modelId?: string
  readonly fromAt?: string
  readonly toAt?: string
}

export interface ObservabilityApi {
  listRuns(input?: ListObservabilityRunsInput): Promise<ObservabilityRunPage>
  getRun(runId: string): Promise<ObservabilityRunDetail>
  metrics(days?: number): Promise<ObservabilityMetrics>
  indexHealth(): Promise<KnowledgeIndexHealth>
}

const BASE = '/physicsos/admin/observability'

async function get<T>(path: string, fetcher: typeof fetch): Promise<T> {
  const response = await fetcher(`${BASE}${path}`, {
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { accept: 'application/json' },
  })
  const body = await response.json().catch(() => ({})) as {
    error?: { code?: string; message?: string }
    detail?: string
  }
  if (!response.ok) throw new Error(body.error?.message ?? body.detail ?? `HTTP ${response.status}`)
  return body as T
}

export function createObservabilityApi(fetcher: typeof fetch = fetch): ObservabilityApi {
  return {
    listRuns(input = {}) {
      const params = new URLSearchParams()
      if (input.page !== undefined) params.set('page', String(input.page))
      if (input.limit !== undefined) params.set('limit', String(input.limit))
      if (input.runId) params.set('runId', input.runId)
      if (input.status) params.set('status', input.status)
      if (input.modelId) params.set('modelId', input.modelId)
      if (input.fromAt) params.set('fromAt', input.fromAt)
      if (input.toAt) params.set('toAt', input.toAt)
      return get<ObservabilityRunPage>(`/runs?${params.toString()}`, fetcher)
    },
    getRun(runId) {
      return get<ObservabilityRunDetail>(`/runs/${encodeURIComponent(runId)}`, fetcher)
    },
    metrics(days = 30) {
      return get<ObservabilityMetrics>(`/metrics?days=${encodeURIComponent(String(days))}`, fetcher)
    },
    indexHealth() {
      return get<KnowledgeIndexHealth>('/index', fetcher)
    },
  }
}
