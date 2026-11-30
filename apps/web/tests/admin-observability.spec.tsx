// @vitest-environment jsdom
import { act, fireEvent, screen } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { AdminWorkspace } from '@product/AdminWorkspace.tsx'
import type { AdminApi } from '@product/auth-api.ts'
import type { AuthState } from '@product/auth-store.ts'
import { createObservabilityApi, type ObservabilityApi } from '@product/observability-api.ts'

let root: Root | undefined
const at = '2026-11-30T12:00:00Z'
const observationApi = (): ObservabilityApi => ({
  listRuns: vi.fn(async () => ({ items: [], total: 0, page: 1, limit: 25, detailRetentionDays: 14 })),
  getRun: vi.fn(async (runId: string) => ({
    runId, graphName: 'physicsos.tutor.pi.v5', status: 'completed', createdAt: at, completedAt: at,
    totalDurationMs: 12, telemetryStatus: 'none' as const, detailRetentionDays: 14, spans: [], modelAttempts: [],
  })),
  metrics: vi.fn(async () => ({ days: 30, items: [] })),
  indexHealth: vi.fn(async () => ({
    documentsTotal: 0, documentsPublished: 0, activeChunks: 0, embeddedChunks: 0,
    embeddingCoveragePercent: 0, embeddingModelCount: 0, vectorDimensions: 1024,
    embeddingConfigured: false, vectorIndexEnabled: false, vectorHnswIndexPresent: null, rerankEnabled: false,
  })),
})

async function mount(role: 'SUPER_ADMIN' | 'SCHOOL_ADMIN', diagnostics: ObservabilityApi) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  root = createRoot(document.body.appendChild(document.createElement('div')))
  const user = { id: 'admin-1', schoolId: 'school-1', username: 'admin', role }
  const useAuth = ((selector: (state: AuthState) => unknown) => selector({ user } as unknown as AuthState)) as
    ComponentProps<typeof AdminWorkspace>['useAuth']
  await act(async () => root!.render(
    <AdminWorkspace
      api={{} as AdminApi}
      observabilityApi={diagnostics}
      useAuth={useAuth}
      t={key => key}
    />,
  ))
}

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = undefined
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

it('uses the cookie session and no-store for bounded admin reads', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({
    items: [], total: 0, page: 1, limit: 25, detailRetentionDays: 14,
  }))
  const api = createObservabilityApi(fetch)
  await api.listRuns({ page: 2, limit: 25, status: 'failed', modelId: 'model-x', runId: 'run-x' })
  expect(fetch).toHaveBeenCalledWith(
    '/physicsos/admin/observability/runs?page=2&limit=25&runId=run-x&status=failed&modelId=model-x',
    { credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' } },
  )
})

it('hides observability and makes no diagnostics requests for school admins', async () => {
  const api = observationApi()
  await mount('SCHOOL_ADMIN', api)
  expect(screen.queryByRole('tab', { name: '运行观测' })).toBeNull()
  expect(api.listRuns).not.toHaveBeenCalled()
  expect(api.metrics).not.toHaveBeenCalled()
  expect(api.indexHealth).not.toHaveBeenCalled()
})

it('renders measured execution stages and scoped retrieval ranks without content', async () => {
  const api = observationApi()
  vi.mocked(api.listRuns).mockResolvedValue({
    items: [{
      runId: 'run-observed', graphName: 'physicsos.tutor.pi.v5', status: 'completed',
      createdAt: at, completedAt: at, totalDurationMs: 800, telemetryStatus: 'available',
      detailRetentionDays: 14,
    }], total: 1, page: 1, limit: 25, detailRetentionDays: 14,
  })
  vi.mocked(api.getRun).mockResolvedValue({
    runId: 'run-observed', graphName: 'physicsos.tutor.pi.v5', status: 'completed',
    createdAt: at, completedAt: at, totalDurationMs: 800, telemetryStatus: 'available',
    detailRetentionDays: 14,
    spans: [
      { stage: 'agent_execution', status: 'completed', attempt: 1, startedAt: at, durationMs: 800,
        attributes: { executor: 'worker', runtime: 'pi_v5' } },
      { stage: 'pi_turn', status: 'completed', attempt: 0, startedAt: at, durationMs: 350,
        attributes: { runtime: 'pi_v5' } },
      { stage: 'tool_call', status: 'completed', attempt: 0, startedAt: at, durationMs: 350,
        attributes: { toolCategory: 'knowledge', toolName: 'knowledge_retrieve' } },
      { stage: 'retrieval_complete', status: 'completed', attempt: 0, startedAt: at, durationMs: 300,
        attributes: { retrievalMode: 'hybrid', scoreKind: 'reranker', rerankBackend: 'local',
          rankings: [{ finalRank: 1, fusionRank: 2, lexicalRank: 3, vectorRank: 1,
            fusionScore: 0.032, finalScore: 0.91 }] } },
    ],
    modelAttempts: [],
  })
  await mount('SUPER_ADMIN', api)
  await act(async () => {
    fireEvent.click(screen.getByRole('tab', { name: '运行观测' }))
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  expect(screen.getByText('Pi 教学编排')).toBeTruthy()
  expect(screen.getByText(/工具类别：knowledge/)).toBeTruthy()
  expect(screen.getByText(/融合 2 \(0.032\)/)).toBeTruthy()
  expect(screen.getByText(/重排后端：local/)).toBeTruthy()
  expect(screen.queryByText(/PRIVATE/)).toBeNull()
})

it('opens the runtime and retrieval panels for a platform super admin', async () => {
  const api = observationApi()
  await mount('SUPER_ADMIN', api)
  await act(async () => { fireEvent.click(screen.getByRole('tab', { name: '运行观测' })) })
  expect(screen.getByRole('tab', { name: 'Agent 运行' })).toBeTruthy()
  expect(screen.getByRole('tab', { name: '知识检索与索引' })).toBeTruthy()
  expect(api.listRuns).toHaveBeenCalledTimes(1)
  await act(async () => { fireEvent.click(screen.getByRole('tab', { name: '知识检索与索引' })) })
  expect(api.indexHealth).toHaveBeenCalledTimes(1)
  expect(api.metrics).toHaveBeenCalledTimes(1)
})
