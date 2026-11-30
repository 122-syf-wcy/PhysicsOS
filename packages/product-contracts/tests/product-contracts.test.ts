import { describe, expect, it } from 'vitest'
import { PRODUCT_PROTOCOL_VERSION, type ProductAccountErasureReceipt, type ProductAgentFrame, type ProductAttachment, type ProductCoursewareCapabilities, type ProductCreateSession, type ProductHistoryPage, type ProductProjectState, type ProductPrompt, type ProductPromptReceipt, type ProductPromptStatus, type ProductSession, type ProductSessionEvent, type ProductSessionProjectAssignment, type ProductSessionSummary } from '../src/index.ts'

type Assert<T extends true> = T
type BrowserPromptHasNoIdentity = Assert<Extract<keyof ProductPrompt, 'owner' | 'ownerId' | 'tenantId' | 'schoolId'> extends never ? true : false>
const browserPromptHasNoIdentity: BrowserPromptHasNoIdentity = true

const attachment = { id: 'upload-1', name: 'problem.pdf', mimeType: 'application/pdf', size: 128 } satisfies ProductAttachment
const summary = {
  id: 'session-1', title: '学习会话', createdAt: '2026-11-20T00:00:00.000Z', updatedAt: '2026-11-20T00:00:01.000Z',
  workspaceId: 'project-1', mode: 'physics-student', model: 'model-1', status: 'idle', archived: false,
} satisfies ProductSessionSummary
const event = {
  sessionId: summary.id, seq: 1, type: 'physics/scene', at: summary.updatedAt,
  data: { sceneId: 'scene-1', revision: 2, scene: { id: 'scene-1', revision: 2 } },
} satisfies ProductSessionEvent
const session = {
  ...summary, messages: [], seq: 1, events: [event],
} satisfies ProductSession
const prompt = { requestId: 'request-1', content: '分析这道题', attachments: [attachment] } satisfies ProductPrompt
const receipt = { sessionId: summary.id, requestId: prompt.requestId, runId: 'run-1', queued: true } satisfies ProductPromptReceipt
const fork = { parentSessionId: summary.id, forkAtSeq: event.seq, model: summary.model, mode: summary.mode } satisfies ProductCreateSession
const history = { events: [event], hasMore: false } satisfies ProductHistoryPage
const frames = [
  { type: 'snapshot', session },
  { type: 'event', event },
  { type: 'delta', sessionId: summary.id, runId: receipt.runId, revision: 1, content: '结论' },
  { type: 'error', code: 'BUSY', message: '稍后重试' },
] satisfies readonly ProductAgentFrame[]

describe('product contract baseline', () => {
  it('keeps durable event sequence, backward-history page, and live frames distinct', () => {
    expect(session.seq).toBe(event.seq)
    expect(history).toEqual({ events: [event], hasMore: false })
    expect(frames.map(frame => frame.type)).toEqual(['snapshot', 'event', 'delta', 'error'])
  })

  it('keeps prompt idempotency identity separate from authenticated account identity', () => {
    expect(browserPromptHasNoIdentity).toBe(true)
    expect(prompt).not.toHaveProperty('owner')
    expect(receipt.requestId).toBe(prompt.requestId)
    expect(receipt.queued).toBe(true)
  })

  it('can express a completed-boundary fork while retaining its chosen mode and model on creation', () => {
    expect(fork).toEqual({ parentSessionId: summary.id, forkAtSeq: event.seq, model: summary.model, mode: summary.mode })
  })

  it('publishes one protocol version and a durable run status vocabulary', () => {
    expect(PRODUCT_PROTOCOL_VERSION).toBe(1)
    const status: ProductPromptStatus['status'] = 'interrupted'
    expect(['queued', 'running', 'completed', 'cancelled', 'failed', 'interrupted']).toContain(status)
  })
  it('keeps session-project assignment separate from native workspace grouping and lifecycle state', () => {
    const native = { sessionId: summary.id, assigned: false, projectId: summary.workspaceId!, version: 0, updatedAt: summary.updatedAt } satisfies ProductSessionProjectAssignment
    const override = { sessionId: summary.id, assigned: true, projectId: null, version: 1, updatedAt: summary.updatedAt } satisfies ProductSessionProjectAssignment
    const archived = { projectId: 'project-1', generation: 2, version: 2, state: 'archived', updatedAt: summary.updatedAt } satisfies ProductProjectState
    expect(native).not.toHaveProperty('workspaceId')
    expect(native.projectId).toBe(summary.workspaceId)
    expect(override).toMatchObject({ assigned: true, projectId: null, version: 1 })
    expect(archived).toMatchObject({ state: 'archived', generation: 2, version: 2 })
  })
  it('returns request identity with a durable terminal run state', () => {
    const status: ProductPromptStatus = { ...receipt, status: 'completed' }
    expect(status.requestId).toBe(prompt.requestId)
    expect(status.runId).toBe(receipt.runId)
    expect(status.status).toBe('completed')
  })
  it.todo('projects generation candidate/preview separately from independently accepted and published ready artifacts')
  it('keeps courseware capability gates and account-erasure terminal receipts explicit', () => {
    const courseware = { capability: 'courseware-v1', schemaVersion: 1, enabled: true, writesEnabled: true, canImport: true, canTeach: true,
      limits: { maxFileBytes: 16 * 1024 * 1024, maxAnnotationBytes: 4 * 1024 * 1024, maxVersionsPerDeck: 20 } } satisfies ProductCoursewareCapabilities
    const pending = { status: 'deletion_pending', requestId: 'delete-1' } satisfies ProductAccountErasureReceipt
    const deleted = { status: 'deleted', requestId: pending.requestId } satisfies ProductAccountErasureReceipt
    expect(courseware.capability).toBe('courseware-v1')
    expect(courseware.limits.maxVersionsPerDeck).toBe(20)
    expect(pending.requestId).toBe(deleted.requestId)
    expect([pending.status, deleted.status]).toEqual(['deletion_pending', 'deleted'])
  })
})
