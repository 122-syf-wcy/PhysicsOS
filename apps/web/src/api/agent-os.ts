import { z } from 'zod'
import { ProductHttpError, request } from './http.ts'
import type { AnswerVerification, DeltaSubagentEvent, RecalledMemory, VerificationStatus } from './python-learning.ts'

const base = '/physicsos/v1/agent'

const memoryCategory = z.enum(['profile', 'weak_point', 'mastery', 'preference', 'error_pattern', 'note'])
export type MemoryCategory = z.infer<typeof memoryCategory>
export type CustomizationKind = 'skill' | 'rule' | 'prompt' | 'subagent'
export type AutonomyMode = 'auto' | 'plan' | 'turbo' | 'fast'
export type ReasoningEffort = 'low' | 'medium' | 'high' | 'extra_high'

const memoryItem = z.object({
  id: z.string().min(1), projectId: z.string().nullish(), category: memoryCategory,
  title: z.string(), content: z.string(), confidence: z.number(), source: z.string(),
  pinned: z.boolean(), usageCount: z.number().int().nonnegative(),
  lastUsedAt: z.string().nullish(), createdAt: z.string().nullish(), updatedAt: z.string().nullish(),
  version: z.number().int().positive().optional(),
})
const memoryList = z.object({ items: z.array(memoryItem) })
const memoryResult = z.object({ item: memoryItem })
const memorySettings = z.object({ enabled: z.boolean() })
export type AgentMemoryItem = Readonly<z.infer<typeof memoryItem>>
type MemoryWrite = { operationId?: string; expectedVersion?: number }

const invalidMemoryResponse = () => new ProductHttpError(502, 'INVALID_RESPONSE', '记忆服务未返回有效回执。')
const readMemory = async <S extends z.ZodType>(schema: S, path: string, init?: RequestInit): Promise<z.infer<S>> => {
  const result = schema.safeParse(await request<unknown>(`${base}${path}`, { ...init, redirect: 'error' }))
  if (!result.success) throw invalidMemoryResponse()
  return result.data
}

export interface AgentCustomizationItem {
  readonly id: string
  readonly projectId?: string | null
  readonly kind: CustomizationKind
  readonly slug: string
  readonly name: string
  readonly description: string
  readonly content: string
  readonly triggers: readonly string[]
  readonly enabled: boolean
  readonly builtin?: boolean
  readonly overridesBuiltin?: boolean
  readonly updatedAt?: string | null
}

export interface McpToolDescriptor {
  readonly name: string
  readonly description: string
  readonly inputSchema?: Record<string, unknown>
}

export interface AgentMcpServerItem {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly transport: string
  readonly endpointUrl: string
  readonly headerKeys?: readonly string[]
  readonly enabled: boolean
  readonly status: string
  readonly builtin?: boolean
  readonly tools: readonly McpToolDescriptor[]
  readonly lastSyncedAt?: string | null
  readonly lastError?: string | null
}

export interface AgentAutomationItem {
  readonly id: string
  readonly projectId?: string | null
  readonly name: string
  readonly description: string
  readonly cronExpr: string
  readonly scheduleLabel: string
  readonly prompt: string
  readonly autonomyMode: AutonomyMode
  readonly modelId?: string | null
  readonly enabled: boolean
  readonly nextRunAt?: string | null
  readonly lastRunAt?: string | null
  readonly lastStatus?: string | null
  readonly lastSessionId?: string | null
  readonly lastSummary?: string | null
  readonly runCount: number
}

export interface AgentPlanStep {
  readonly id: string
  readonly title: string
  readonly status: 'pending' | 'in_progress' | 'done' | 'failed'
}

export type AgentSubagentRun = DeltaSubagentEvent

export interface AgentArtifact {
  readonly id: string
  readonly kind: 'lab_launch' | 'memory_saved' | 'plan_doc' | 'verification_report'
  readonly title: string
  readonly experimentId?: string
  readonly domain?: string
  readonly formula?: string
  readonly reason?: string
  readonly href?: string
  readonly category?: string
  readonly summary?: string
}

export interface AgentTraceSpan {
  readonly id: string
  readonly kind: string
  readonly name?: string
  readonly label: string
  readonly status: string
  readonly durationMs?: number
  readonly tokensIn?: number
  readonly tokensOut?: number
  readonly inputSummary?: string
  readonly outputSummary?: string
}

export interface AgentVerificationResult extends AnswerVerification {
  readonly id?: string
  readonly durationMs?: number
}

// Meter fields are public identifiers and counters, never arbitrary provider payloads.
const meterId = z.string().max(200).regex(/^[\p{L}\p{N}._:@/+\-]+$/u)
  .refine(value => !value.includes('://') && !/^(?:sk-|Bearer:|Bearer\/|eyJ[^.]+\.)/i.test(value))
const optionalId = meterId.nullish().catch(null)
const meterCount = z.number().int().nonnegative().nullish().catch(null)
const meterUsage = z.object({
  inputTokens: meterCount, outputTokens: meterCount, cacheReadTokens: meterCount,
  cacheWriteTokens: meterCount, reasoningTokens: meterCount, totalTokens: meterCount,
})
const meterCost = z.object({
  amount: z.string().regex(/^\d+(?:\.\d+)?(?:[Ee][+-]?\d+)?$/), currency: z.string().regex(/^[A-Z]{3}$/),
  source: z.literal('provider'), rateVersion: optionalId,
})
const meterAttempt = z.object({
  attemptId: meterId, runId: meterId, parentRunId: optionalId, visualJobId: optionalId, role: optionalId, attemptIndex: meterCount,
  provider: optionalId, routeId: optionalId, tariffVersion: optionalId, requestedModel: optionalId, sentModel: optionalId, responseModel: optionalId,
  requestedEffort: optionalId, effectiveEffort: optionalId, effortStatus: optionalId, status: optionalId, errorCode: optionalId,
  startedAt: z.string().nullish(), elapsedMs: meterCount, usage: meterUsage.nullish(), cost: meterCost.nullish().catch(null),
})
const runMetering = z.object({
  schemaVersion: z.literal(1), runId: z.string(), sessionId: z.string(), taskWallMs: meterCount, attempts: z.array(meterAttempt),
})
export type ModelAttemptReceipt = z.infer<typeof meterAttempt>
export type RunMetering = z.infer<typeof runMetering>

export interface AgentRunTraceItem {
  readonly id: string
  readonly runId: string
  readonly sessionId: string
  readonly modelId?: string | null
  readonly autonomyMode: AutonomyMode
  readonly reasoningEffort: ReasoningEffort
  readonly status: string
  readonly userQuery: string
  readonly plan: readonly AgentPlanStep[]
  readonly spans: readonly AgentTraceSpan[]
  readonly subagents: readonly AgentSubagentRun[]
  readonly artifacts: readonly AgentArtifact[]
  readonly recalledMemories?: readonly RecalledMemory[]
  readonly metrics: {
    readonly totalDurationMs?: number
    readonly llmCalls?: number
    readonly toolCalls?: number
    readonly subagentCalls?: number
    readonly tokensIn?: number
    readonly tokensOut?: number
    readonly verifiedPassed?: boolean
    readonly verificationStatus?: VerificationStatus
    readonly skillsMatched?: number
    readonly memoryHits?: number
    readonly recalledMemories?: readonly RecalledMemory[]
  }
  readonly createdAt?: string | null
}

export interface AgentEvalCase {
  readonly id: string
  readonly title: string
  readonly category: string
  readonly passed: boolean
  readonly score: number
  readonly latencyMs: number
  readonly detail: string
}

export interface AgentEvalRunItem {
  readonly id: string
  readonly suiteName: string
  readonly modelId?: string | null
  readonly status: string
  readonly totalCases: number
  readonly passedCases: number
  readonly avgScore: number
  readonly avgLatencyMs: number
  readonly cases: readonly AgentEvalCase[]
  readonly createdAt?: string | null
  readonly completedAt?: string | null
}

export interface AgentOverview {
  readonly skillsEnabled: number
  readonly rulesEnabled: number
  readonly subagentsEnabled: number
  readonly memoriesCount: number
  readonly mcpServersEnabled: number
  readonly mcpToolsCount: number
  readonly automationsEnabled: number
  readonly tracesCount: number
  readonly lastEval?: AgentEvalRunItem | null
}

export interface CuratedExperimentItem {
  readonly id: string
  readonly title: string
  readonly domain: string
  readonly keywords: readonly string[]
  readonly formula: string
  readonly summary: string
}

export const agentOsApi = {
  overview: () => request<AgentOverview>(`${base}/overview`),
  experiments: async () => (await request<{ items: CuratedExperimentItem[] }>(`${base}/experiments`)).items,

  // Memories
  getMemorySettings: (signal?: AbortSignal) => readMemory(memorySettings, '/memory-settings', { signal }),
  updateMemorySettings: async (enabled: boolean, signal?: AbortSignal) => {
    const saved = await readMemory(memorySettings, '/memory-settings', { method: 'PATCH', body: JSON.stringify({ enabled }), signal })
    if (saved.enabled !== enabled) throw invalidMemoryResponse()
    return saved
  },
  listMemories: async (params?: { projectId?: string; q?: string }, signal?: AbortSignal) => {
    const qs = new URLSearchParams()
    if (params?.projectId) qs.set('projectId', params.projectId)
    if (params?.q) qs.set('q', params.q)
    const suffix = qs.toString() ? `?${qs.toString()}` : ''
    return (await readMemory(memoryList, `/memories${suffix}`, { signal })).items
  },
  createMemory: async (body: { title: string; content: string; category?: MemoryCategory; projectId?: string | null; pinned?: boolean; operationId?: string }, signal?: AbortSignal) =>
    (await readMemory(memoryResult, '/memories', { method: 'POST', body: JSON.stringify(body), signal })).item,
  updateMemory: async (id: string, body: MemoryWrite & Partial<{ title: string; content: string; category: MemoryCategory; pinned: boolean }>, signal?: AbortSignal) => {
    const { item } = await readMemory(memoryResult, `/memories/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body), signal })
    if (item.id !== id || (body.expectedVersion !== undefined && (item.version ?? 0) <= body.expectedVersion)) throw invalidMemoryResponse()
    return item
  },
  deleteMemory: async (id: string, options?: MemoryWrite, signal?: AbortSignal) => {
    const qs = new URLSearchParams()
    if (options?.operationId) qs.set('operationId', options.operationId)
    if (options?.expectedVersion !== undefined) qs.set('expectedVersion', String(options.expectedVersion))
    const query = qs.toString()
    const suffix = query ? `?${query}` : ''
    const result = await request<unknown>(`${base}/memories/${encodeURIComponent(id)}${suffix}`, { method: 'DELETE', signal, redirect: 'error' })
    if (result !== undefined) throw invalidMemoryResponse()
  },

  // Customizations
  listCustomizations: async (kind?: CustomizationKind) => {
    const suffix = kind ? `?kind=${encodeURIComponent(kind)}` : ''
    return (await request<{ items: AgentCustomizationItem[] }>(`${base}/customizations${suffix}`)).items
  },
  upsertCustomization: async (body: {
    kind: CustomizationKind
    slug: string
    name: string
    description: string
    content: string
    triggers?: readonly string[]
    enabled?: boolean
    projectId?: string | null
  }) => (await request<{ item: AgentCustomizationItem }>(`${base}/customizations`, { method: 'PUT', body: JSON.stringify(body) })).item,
  deleteCustomization: async (id: string) => {
    await request<void>(`${base}/customizations/${encodeURIComponent(id)}`, { method: 'DELETE' })
  },

  // MCP
  listMcpServers: async () => (await request<{ items: AgentMcpServerItem[] }>(`${base}/mcp-servers`)).items,
  createMcpServer: async (body: { name: string; endpointUrl: string; description?: string; headers?: Record<string, string>; enabled?: boolean }) =>
    (await request<{ item: AgentMcpServerItem }>(`${base}/mcp-servers`, { method: 'POST', body: JSON.stringify(body) })).item,
  updateMcpServer: async (id: string, body: Partial<{ name: string; endpointUrl: string; description: string; enabled: boolean }>) =>
    (await request<{ item: AgentMcpServerItem }>(`${base}/mcp-servers/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body) })).item,
  deleteMcpServer: async (id: string) => {
    await request<void>(`${base}/mcp-servers/${encodeURIComponent(id)}`, { method: 'DELETE' })
  },
  syncMcpServer: async (id: string) =>
    (await request<{ item: AgentMcpServerItem }>(`${base}/mcp-servers/${encodeURIComponent(id)}/sync`, { method: 'POST' })).item,
  callMcpTool: (body: { serverName: string; toolName: string; arguments: Record<string, unknown> }) =>
    request<Record<string, unknown>>(`${base}/mcp-tools/call`, { method: 'POST', body: JSON.stringify(body) }),

  // Automations
  listAutomations: async () => (await request<{ items: AgentAutomationItem[] }>(`${base}/automations`)).items,
  createAutomation: async (body: {
    name: string
    prompt: string
    cronExpr: string
    description?: string
    projectId?: string | null
    autonomyMode?: AutonomyMode
    modelId?: string | null
    enabled?: boolean
  }) => (await request<{ item: AgentAutomationItem }>(`${base}/automations`, { method: 'POST', body: JSON.stringify(body) })).item,
  updateAutomation: async (
    id: string,
    body: Partial<{ name: string; prompt: string; cronExpr: string; description: string; autonomyMode: AutonomyMode; enabled: boolean }>,
  ) => (await request<{ item: AgentAutomationItem }>(`${base}/automations/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body) })).item,
  deleteAutomation: async (id: string) => {
    await request<void>(`${base}/automations/${encodeURIComponent(id)}`, { method: 'DELETE' })
  },
  runAutomationNow: (id: string) =>
    request<{ automation: AgentAutomationItem; sessionId: string; runId: string }>(`${base}/automations/${encodeURIComponent(id)}/run`, { method: 'POST' }),

  // Traces (Observability)
  listTraces: async (sessionId?: string) => {
    const qs = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : ''
    return (await request<{ items: AgentRunTraceItem[] }>(`${base}/traces${qs}`)).items
  },
  getTrace: async (runId: string) =>
    (await request<{ item: AgentRunTraceItem }>(`${base}/traces/${encodeURIComponent(runId)}`)).item,
  getRunMetering: async (runId: string, sessionId: string, signal?: AbortSignal): Promise<RunMetering> => {
    const data = runMetering.parse(await request<unknown>(`/physicsos/v1/runs/${encodeURIComponent(runId)}/metering`, { signal }))
    if (data.runId !== runId || data.sessionId !== sessionId) throw new Error('Metering scope mismatch')
    return data
  },

  // Evals
  listEvals: async () => (await request<{ items: AgentEvalRunItem[] }>(`${base}/evals`)).items,
  runEval: async (body?: { suiteName?: string; modelId?: string | null }) =>
    (await request<{ item: AgentEvalRunItem }>(`${base}/evals/run`, { method: 'POST', body: JSON.stringify(body ?? {}) })).item,
}
