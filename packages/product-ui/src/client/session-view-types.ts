import type { ProductSession, ProductSessionEvent, ProductSessionSummary } from '@physicsos/product-contracts'
export type SessionId = string & { readonly __sessionId?: unique symbol }
export type WorkspaceId = string & { readonly __workspaceId?: unique symbol }
export interface SessionSummary {
  id: SessionId; title?: string; displayTitle: string; running: boolean; blank: boolean; origin?: 'subagent'; updatedAt: number
  retainedBy: { readonly mainView?: number; readonly [key: string]: number | undefined }
  projectionValues?: Readonly<Record<string, unknown>>
}
export interface ProductSessionListState {
  ids: SessionId[]
  byId: Record<SessionId, SessionSummary>
  phase: 'loading' | 'ready' | 'error'
  projectionsBySession: Readonly<Record<string, unknown>>
}
export interface ProductSessionView {
  readonly session: ProductSession
  readonly events: readonly ProductSessionEvent[]
}
export interface ProductWorkspaceRow {
  readonly workspaceId: WorkspaceId; readonly title: string; readonly path: string; readonly sessionIds: SessionId[]
}
export interface ProductWorkspaceSnapshot {
  readonly items: readonly ProductWorkspaceRow[]; readonly archivedSessionIds: readonly SessionId[]; readonly pinnedSessionIds: readonly SessionId[]
  readonly state: 'idle' | 'loading' | 'error'; readonly phase: 'loading' | 'ready' | 'error'
  readonly error: { readonly code: string; readonly message: string; readonly details: Record<string, unknown> } | null
}
export type { ProductSessionSummary }
