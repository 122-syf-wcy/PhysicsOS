// @vitest-environment jsdom
import { act, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { fireEvent, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProductRuntime } from '../src/product-runtime.ts'
import { AgentSplitPane } from '../src/views/AgentSplitPane.tsx'

const sample = (runId = 'solve-1') => ({
  schemaVersion: 1, runId, sessionId: 's1', taskWallMs: 2500,
  attempts: [{
    attemptId: 'a1', runId, parentRunId: null, visualJobId: null, role: 'solver', attemptIndex: 0,
    provider: 'pool-a', routeId: 'route-a', requestedModel: 'solve-auto', sentModel: 'model-s', responseModel: null,
    requestedEffort: 'extra_high', effectiveEffort: null, status: 'failed', errorCode: 'UPSTREAM_TIMEOUT',
    startedAt: null, elapsedMs: 600, usage: { inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null, totalTokens: null }, cost: null,
  }, {
    attemptId: 'a2', runId, parentRunId: null, visualJobId: null, role: 'solver', attemptIndex: 1,
    provider: 'pool-b', routeId: 'route-b', requestedModel: 'solve-auto', sentModel: 'model-b', responseModel: 'model-b-0710',
    requestedEffort: 'extra_high', effectiveEffort: 'xhigh', status: 'succeeded', errorCode: null,
    startedAt: null, elapsedMs: 335, usage: { inputTokens: 120, outputTokens: 0, cacheReadTokens: 40, cacheWriteTokens: null, reasoningTokens: null, totalTokens: null },
    cost: { amount: '0.000120', currency: 'USD', source: 'provider', rateVersion: null },
  }],
})
const historical = (runId: string, sessionId = 's1') => ({
  runId, sessionId, status: 'completed', userQuery: 'PRIVATE ORIGINAL PROMPT',
  spans: [{ id: 'sp', kind: 'llm', label: '主推理轮次', status: 'done', outputSummary: 'PRIVATE PROVIDER CONTENT' }],
  metrics: { tokensIn: 888, tokensOut: 999, totalDurationMs: 4000, verificationStatus: 'verified', verifiedPassed: true },
})
let root: Root
const props: ComponentProps<typeof AgentSplitPane> = {
  runtime: {} as ProductRuntime, sessionId: 's1', runId: 'solve-1', activeTab: 'trace', messages: [],
  onClose() {}, onTabChange() {}, onSelectRun() {}, onSelectExperiment() {},
}
const mount = (overrides: Partial<typeof props> = {}) => act(async () => { root.render(<AgentSplitPane {...props} {...overrides} />) })
const metering = () => within(document.body).getByRole('region', { name: '模型调用计量' })
const stub = (meter: (rid: string) => Response | Promise<Response>, traces: object[] = []) => {
  const fn = vi.fn(async (path: string) => {
    const match = /^\/physicsos\/v1\/runs\/([^/]+)\/metering$/.exec(path)
    if (match) return meter(decodeURIComponent(match[1]!))
    if (path.startsWith('/physicsos/v1/agent/')) return Response.json({ items: path.includes('/traces?') ? traces : [] })
    throw Error('Unexpected non-fixture request')
  })
  vi.stubGlobal('fetch', fn)
  return fn
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  root = createRoot(document.body.appendChild(document.createElement('div')))
})
afterEach(async () => {
  await act(async () => root.unmount()); document.body.replaceChildren(); vi.unstubAllGlobals()
})

describe('P2 run-scoped provider metering', () => {
  it('keeps failed retries, separates requested/sent/reported fields and distinguishes null from zero', async () => {
    const dto = sample()
    stub(() => Response.json({ ...dto, attempts: dto.attempts.map(a => ({ ...a, prompt: 'PRIVATE REQUEST BODY', headers: { authorization: 'PRIVATE CREDENTIAL' } })) }), [historical('solve-1')])
    await mount()
    const region = metering(), rows = within(region).getAllByRole('listitem')
    expect(rows).toHaveLength(2)
    expect(rows[0]!.textContent).toContain('调用失败'); expect(rows[0]!.textContent).toContain('未下发')
    expect(rows[0]!.textContent).toContain('UPSTREAM_TIMEOUT'); expect(rows[0]!.textContent).toContain('未返回')
    expect(rows[1]!.textContent).toContain('route-b'); expect(rows[1]!.textContent).toContain('solve-auto')
    expect(rows[1]!.textContent).toContain('model-b-0710'); expect(rows[1]!.textContent).toContain('xhigh')
    expect(rows[1]!.textContent).toContain('输入120'); expect(rows[1]!.textContent).toContain('输出0')
    expect(rows[1]!.textContent).toContain('合计未返回'); expect(rows[1]!.textContent).toContain('缓存读取40')
    expect(rows[1]!.textContent).toContain('0.000120 USD'); expect(rows[1]!.textContent).toContain('335 ms')
    expect(region.textContent).toContain('2,500 ms'); expect(region.textContent).toContain('未评阅')
    expect(region.textContent).not.toMatch(/已确认|888|999/); expect(document.body.textContent).not.toContain('PRIVATE')
  })

  it('labels historical estimates, missing wall time and unevaluated unit cost without inventing calls or zeros', async () => {
    stub(() => Response.json({ ...sample(), taskWallMs: null, attempts: [] }), [historical('solve-1')])
    await mount()
    expect(metering().textContent).toContain('暂无调用回执'); expect(metering().textContent).toContain('未记录')
    expect(metering().textContent).toContain('未评阅'); expect(metering().textContent).not.toMatch(/4,000|0 ms|888|999/)
    expect(document.body.textContent).toContain('旧版估算'); expect(document.body.textContent).toContain('888')
  })

  it('does not fetch on another tab, discard errors as empty success or reuse a late result from another run', async () => {
    let oldReply!: (value: Response) => void
    const old = new Promise<Response>(resolve => { oldReply = resolve })
    let count = 0
    const fetcher = stub(rid => rid === 'solve-1' ? old : ++count === 1
      ? Response.json({ message: 'PRIVATE SERVER DIAGNOSTIC' }, { status: 503 })
      : Response.json({ ...sample(rid), taskWallMs: 9981 }))
    await mount({ activeTab: 'artifacts' })
    expect(fetcher.mock.calls.filter(([path]) => path.includes('/metering'))).toHaveLength(0)
    await mount(); await mount({ runId: 'solve-2' })
    expect(within(metering()).getByRole('status').textContent).toContain('无法读取')
    expect(document.body.textContent).not.toContain('PRIVATE SERVER DIAGNOSTIC')
    await act(async () => { fireEvent.click(within(metering()).getByRole('button', { name: '刷新计量' })) })
    await act(async () => oldReply(Response.json(sample())))
    expect(metering().textContent).toContain('9,981 ms'); expect(metering().textContent).not.toContain('2,500 ms')
  })

  it.each([{ sessionId: 'other-session' }, { runId: 'other-run' }])('rejects a response for another scope: %o', async mismatch => {
    stub(() => Response.json({ ...sample(), ...mismatch })); await mount()
    expect(metering().textContent).toContain('无法读取'); expect(metering().textContent).not.toContain('route-b')
  })
})
