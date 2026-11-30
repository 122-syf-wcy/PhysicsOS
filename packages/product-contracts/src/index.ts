/** Product HTTP vocabulary shared by the standalone Web and API applications. */
export const PRODUCT_API_PREFIX = '/physicsos/agent' as const
export const PRODUCT_PROTOCOL_VERSION = 1 as const

export interface ProductAttachment {
  readonly id: string
  readonly name: string
  readonly mimeType: string
  readonly size: number
  readonly url?: string
}

export interface ProductToolCall {
  readonly id: string
  readonly name: string
  readonly arguments: string
}

export interface ProductMessage {
  readonly id: string
  readonly role: 'user' | 'assistant' | 'tool'
  readonly content: string
  readonly createdAt: string
  readonly reasoning?: string
  readonly attachments?: readonly ProductAttachment[]
  readonly toolCalls?: readonly ProductToolCall[]
  readonly toolCallId?: string
  readonly metadata?: Readonly<Record<string, unknown>>
}

export interface ProductSessionSummary {
  readonly id: string
  readonly title: string
  readonly createdAt: string
  readonly updatedAt: string
  readonly workspaceId?: string
  readonly parentSessionId?: string
  readonly forkedAtSeq?: number
  readonly status: 'idle' | 'running' | 'failed'
  readonly archived?: boolean
  readonly mode?: string
  readonly model?: string
}

export interface ProductLiveAssistant {
  readonly runId: string
  readonly revision: number
  readonly content: string
  readonly reasoning: string
}

export interface ProductSession extends ProductSessionSummary {
  readonly messages: readonly ProductMessage[]
  readonly seq: number
  readonly events?: readonly ProductSessionEvent[]
  readonly historyCursor?: number
  readonly live?: ProductLiveAssistant
}

export interface ProductSessionEvent {
  readonly sessionId: string
  readonly seq: number
  readonly type: string
  readonly at: string
  readonly data: Readonly<Record<string, unknown>>
}

export type ProductAgentFrame =
  | { readonly type: 'snapshot'; readonly session: ProductSession }
  | { readonly type: 'event'; readonly event: ProductSessionEvent }
  | { readonly type: 'delta'; readonly sessionId: string; readonly runId: string; readonly revision: number; readonly content?: string; readonly reasoning?: string }
  | { readonly type: 'error'; readonly code: string; readonly message: string }

export interface ProductCoursewareCapabilities {
  readonly capability: 'courseware-v1'
  readonly schemaVersion: 1
  readonly enabled: boolean
  readonly writesEnabled: boolean
  readonly canImport: boolean
  readonly canTeach: boolean
  readonly limits: { readonly maxFileBytes: number; readonly maxAnnotationBytes: number; readonly maxVersionsPerDeck: number }
}

export interface ProductAccountErasureReceipt {
  readonly status: 'deleted' | 'deletion_pending'
  readonly requestId: string
}

export interface ProductSessionProjectAssignment {
  readonly sessionId: string
  /** False means the native Workspace membership remains the only grouping. */
  readonly assigned: boolean
  /** null explicitly overrides native grouping to leave this session ungrouped. */
  readonly projectId: string | null
  readonly version: number
  readonly updatedAt: string
}

export type ProductProjectLifecycle = 'live' | 'archived' | 'deleted'
export interface ProductProjectState {
  readonly projectId: string
  readonly generation: number
  readonly version: number
  readonly state: ProductProjectLifecycle
  readonly restoreState?: Exclude<ProductProjectLifecycle, 'deleted'>
  readonly updatedAt: string
}

export interface ProductCreateSession {
  readonly title?: string
  readonly workspaceId?: string
  readonly mode?: string
  readonly model?: string
  readonly parentSessionId?: string
  readonly forkAtSeq?: number
}

export interface ProductHistoryPage {
  readonly events: readonly ProductSessionEvent[]
  readonly hasMore: boolean
  readonly nextBefore?: number
}

export interface ProductPrompt {
  readonly requestId: string
  readonly content: string
  readonly attachments?: readonly ProductAttachment[]
  readonly interrupt?: boolean
}

export interface ProductPromptReceipt {
  readonly sessionId: string
  readonly requestId: string
  readonly runId: string
  readonly queued: boolean
}

export type ProductRunStatus = 'queued' | 'running' | 'completed' | 'cancelled' | 'failed' | 'interrupted'
export interface ProductPromptStatus extends ProductPromptReceipt { readonly status: ProductRunStatus }

/** The API supplies the authenticated owner; no caller-supplied owner is trusted. */
export interface ProductAgentService {
  listSessions(owner: string): Promise<readonly ProductSessionSummary[]>
  createSession(owner: string, input: ProductCreateSession): Promise<ProductSession>
  getSession(owner: string, sessionId: string): Promise<ProductSession>
  readHistory(owner: string, sessionId: string, input?: { readonly before?: number; readonly limit?: number }): Promise<ProductHistoryPage>
  prompt(owner: string, sessionId: string, input: ProductPrompt): Promise<ProductPromptReceipt>
  getPromptReceipt(owner: string, sessionId: string, requestId: string): Promise<ProductPromptStatus>
  cancel(owner: string, sessionId: string): Promise<void>
  subscribe(owner: string, sessionId: string, after: number | undefined, listener: (frame: ProductAgentFrame) => void): Promise<() => void>
  updateSession(owner: string, sessionId: string, input: { readonly title?: string; readonly archived?: boolean; readonly workspaceId?: string | null; readonly model?: string; readonly mode?: string }): Promise<ProductSessionSummary>
  deleteSession(owner: string, sessionId: string): Promise<void>
  close(): Promise<void>
}
