// @vitest-environment jsdom
import { fireEvent, within } from '@testing-library/react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PythonSessionModel } from '../src/agent/python-model.ts'
import { createPythonLearningApi, type SessionEvent } from '../src/api/python-learning.ts'
import { Cell } from '../src/kernel/observable.ts'
import type { ProductRuntime } from '../src/product-runtime.ts'
import ChatPage from '../src/views/ChatPage.tsx'

const claim = { status: 'verified', key: 'acceleration', label: '加速度', symbol: 'a', claimedValue: '3', claimedUnit: 'm/s²',
  expectedValue: '3', expectedUnit: 'm/s^2', source: 'physics_solve_question', sceneId: 'q1', sceneRevision: 1,
  engineId: 'engine-mechanics', engineVersion: '1.0.0', verifierId: 'physics-verifier', verificationLevel: 'RULE_VERIFIED', checkIds: ['newton-second-law'] }
const verified = { status: 'verified', passed: true, claims: [claim], note: '数值与引擎回执相符', warnings: [] }
const source = { documentId: 'optics', documentRevision: 1, chunkId: 'lens', anchor: 'p1', contentSha256: 'a'.repeat(64), quote: '凸透镜使平行光会聚。' }
const trace = (runId: string, metrics: Record<string, unknown>, spans: object[] = []) => ({ runId, sessionId: 's1', status: 'completed', userQuery: runId, metrics, spans })
const event = (i: number, data: SessionEvent['data']): SessionEvent => ({ sessionId: 's1', seq: i, eventId: `e${i}`, runId: `r${i}`,
  eventType: 'assistant.message', at: '2026-11-26T00:00:00Z', data })
let root: Root | undefined, agent: PythonSessionModel | undefined

async function mount(answers: SessionEvent['data'][], traces: object[] = [], options: {
  role?: string; blank?: boolean; memories?: object[]; respond?: (url: string, init?: RequestInit) => Response | undefined
} = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (!url.startsWith('/physicsos/v1/agent/')) throw Error('Unexpected request')
    return Response.json({ items: url.includes('/traces?') ? traces : url.includes('/memories') ? options.memories ?? [] : [] })
  }))
  const api = createPythonLearningApi(async (url, init) => {
    const response = options.respond?.(String(url), init)
    if (response) return response
    if (String(url).includes('/events?')) return new Response(new ReadableStream(), { headers: { 'content-type': 'text/event-stream' } })
    if (String(url).includes('/models')) return Response.json({ models: [] })
    if (String(url).includes('/sessions?')) return Response.json([])
    if (String(url) === '/physicsos/v1/sessions') return Response.json({ id: 's1', title: '物理问题', seq: 0, status: 'active', updatedAt: '2026-11-26' })
    throw Error('Unexpected session request')
  })
  agent = new PythonSessionModel(api); await agent.setAccount(`school/user/${options.role ?? 'TEACHER'}`); if (!options.blank) await agent.create()
  answers.forEach((data, i) => agent!.acceptEvent(event(i + 1, data)))
  const runtime = { agent, accountKey: () => 'teacher', language: new Cell('zh'), auth: { store: new Cell({ user: { username: 'teacher', role: options.role } }) },
    createConversation: async () => (await agent!.create()).id, sendMessage: (...args: Parameters<PythonSessionModel['send']>) => agent!.send(...args),
    projects: new Cell([]), selectedProject: new Cell(undefined), visualization: new Cell(undefined), draftModel: new Cell(undefined), t: (key: string) => key } as unknown as ProductRuntime
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => { root!.render(<ChatPage runtime={runtime} />) })
}

afterEach(async () => {
  await act(async () => { root?.unmount() }); agent?.dispose(); root = undefined; agent = undefined
  document.body.replaceChildren(); sessionStorage.clear(); vi.unstubAllGlobals()
})

const row = (i: number) => document.querySelector<HTMLElement>(`[data-message-id="e${i}"]`)!
const pane = () => document.querySelector<HTMLElement>('[data-agent-split-pane]')!
const verdict = (element: HTMLElement) => within(element).getByRole('region', { name: '物理核验' })
const openTrace = (i: number) => act(async () => { fireEvent.click(within(row(i)).getByRole('button', { name: 'Trace 追踪' })) })

describe('P0 evidence as rendered to the reader', () => {
  it('renders the independent collision receipt without showing the model draft', async () => {
    const observed = { ...claim, key: 'common_velocity', label: '共同速度', symbol: 'v',
      claimedValue: undefined, claimedUnit: undefined, expectedValue: '0', expectedUnit: 'm/s',
      source: 'physics_collision_crosscheck', engineId: 'engine-collision', verifierId: 'physicsos-collision-verifier',
      verificationLevel: 'CONSERVATION_VERIFIED', checkIds: ['collision_event', 'engine_velocity_agreement'] }
    await mount([{ content: '碰撞后两球静止。', verification: { ...verified, claims: [observed] } },
      { content: '没有来自独立核验的证据。', verification: { ...verified, claims: [{ ...observed, verifierId: 'physics-verifier' }] } }])
    expect(verdict(row(1)).dataset.verificationStatus).toBe('verified')
    expect(verdict(row(1)).textContent).toContain('引擎：0 m/s')
    expect(verdict(row(1)).textContent).not.toContain('回答：')
    expect(verdict(row(2)).dataset.verificationStatus).toBe('unverified')
  })

  it('distinguishes an oversized context from an uncertain dispatch outcome', async () => {
    await mount([])
    await act(async () => {
      agent!.acceptEvent({ ...event(1, { code: 'CONTEXT_WINDOW_EXCEEDED' }), eventType: 'run.failed' })
      agent!.acceptEvent({ ...event(2, { code: 'MODEL_OUTCOME_UNKNOWN' }), eventType: 'run.failed' })
      agent!.acceptEvent({ ...event(3, { code: 'MODEL_ROUTE_UNAVAILABLE' }), eventType: 'run.failed' })
      agent!.acceptEvent({ ...event(4, { code: 'MODEL_CONNECTION_NOT_ESTABLISHED' }), eventType: 'run.failed' })
      agent!.acceptEvent({ ...event(5, { code: 'MODEL_LENGTH' }), eventType: 'run.failed' })
    })
    expect(document.body.textContent).toContain('请缩小上下文范围')
    expect(document.body.textContent).toContain('系统没有自动重发')
    expect(document.body.textContent).toContain('没有符合本轮要求的模型线路')
    expect(document.body.textContent).toContain('本步请求未发送')
    expect(document.body.textContent).toContain('模型达到输出上限')
  })

  it('B: a completed answer shows the actual conflict, failed tool detail, timed-out subagent and non-success spans', async () => {
    const statuses = ['failed', 'timeout', 'warn']
    await mount([{ content: '不能采用草稿的 12 m/s²。', elapsedMs: 42,
      verification: { ...verified, status: 'conflict', passed: false, claims: [{ ...claim, claimedValue: '12', status: 'conflict' }],
        note: '本题回执与草稿不一致。', warnings: ['6 N / 2 kg 得到 3 m/s²。'] },
      toolTrace: [{ name: 'delegate', label: '审校调用', status: 'failed', detail: '独立审校没有返回结果' }],
      subagents: [{ role: 'physics_critic', label: '审校员', status: 'timeout', task: '检查受力', durationMs: 35, summary: '超过时限' }],
    }], [trace('r1', { verificationStatus: 'conflict', verifiedPassed: true }, statuses.map(status => ({ id: status, kind: 'verify', label: '子步骤', status, outputSummary: `步骤 ${status}` })))])
    expect(row(1).textContent).toContain('答复已生成')
    expect(row(1).querySelector('[data-execution-status="failed"]')?.textContent).toContain('审校调用 · 执行失败独立审校没有返回结果')
    expect(row(1).querySelector('[data-execution-status="timeout"]')?.textContent).toContain('审校员 · 超时')
    for (const value of ['数值冲突', '回答：12 m/s²', '引擎：3 m/s^2', '警告：6 N / 2 kg', 'newton-second-law']) expect(verdict(row(1)).textContent).toContain(value)
    await openTrace(1)
    expect(verdict(pane()).dataset.verificationStatus).toBe('conflict')
    for (const [i, status] of statuses.entries()) expect(pane().querySelector(`[data-execution-status="${status}"]`)?.textContent).toContain(['执行失败', '超时', '警告'][i])
    await act(async () => { fireEvent.click(within(pane()).getByRole('button', { name: '规划与产物' })) })
    expect(pane().querySelector('[data-execution-status="timeout"]')?.textContent).toContain('超时 · 35ms')
  })

  it('E: unrelated or legacy citations do not support the whole response; a valid binding identifies its claim only', async () => {
    await mount([{ content: '牛顿第二定律', evidenceStatus: 'supported', citations: [source], verification: { passed: true, note: 'Critic 审校通过' } },
      { content: '受力与焦距', final_kind: 'insufficient', citations: [], citationEvidence: { status: 'unverified', claimedChunkIds: [], retrievedCount: 1, claimCount: 2, supportedClaimCount: 0 } },
      { content: '有两个论断。', final_kind: 'partial', citations: [source], citationEvidence: { status: 'partial', claimedChunkIds: ['lens'], retrievedCount: 1,
        claimCount: 2, supportedClaimCount: 1, supportedClaims: [{ claimIndex: 2, chunkIds: ['lens'] }] },
        webCitations: [{ url: 'https://example.invalid/', title: '网页参考', snippet: '背景' }] }])
    expect(row(1).textContent).not.toContain(source.quote); expect(row(1).textContent).not.toContain('Critic 审校通过')
    expect(row(2).textContent).toContain('仅检索到资料'); expect(row(2).textContent).not.toContain(source.quote)
    expect(row(3).textContent).toContain('资料引用支持 1/2 项论断'); expect(row(3).textContent).toContain('第 2 项论断')
    expect(row(3).textContent).toContain(source.quote); expect(row(3).textContent).toContain('公开网页参考')
    expect(document.querySelector('[data-verification-status="verified"]')).toBeNull()
  })

  it('groups anonymous missing evidence without hiding a named gap', async () => {
    await mount([{ content: "未取得独立物理回执", verification: {
      status: 'unverified', passed: false, warnings: [], claims: [
        ...Array.from({ length: 62 }, () => ({ status: 'unverified' })),
        { status: 'unverified', label: '末速度' },
      ],
    } }])
    const evidence = verdict(row(1))
    expect(evidence.textContent).toContain('另有 62 项数值缺少逐项证据')
    expect(evidence.textContent).toContain('末速度 · 缺少逐项证据')
    expect(evidence.querySelectorAll('li')).toHaveLength(2)
  })

  it('scopes positive telemetry to the matching run and downgrades legacy, absent and contradictory trace data', async () => {
    await mount([{ content: '数值一', verification: verified }, { content: '数值二', verification: verified },
      { content: '没有逐项回执', verification: { passed: true } }, { content: '没有追踪记录', verification: verified },
      { content: '不同步的状态', verification: verified }], [trace('r1', { verificationStatus: 'verified', verifiedPassed: true }),
      trace('r2', { verifiedPassed: true }), trace('r3', { verificationStatus: 'verified' }), trace('r5', { verificationStatus: 'unverified', verifiedPassed: true })])
    expect(verdict(row(1)).textContent).toContain('已核验数值'); expect(verdict(row(3)).dataset.verificationStatus).toBe('unverified')
    await openTrace(1); expect(verdict(pane()).dataset.verificationStatus).toBe('verified')
    for (const i of [2, 3, 4, 5]) { await openTrace(i); expect(verdict(pane()).dataset.verificationStatus).toBe('unverified') }
    await act(async () => { fireEvent.change(within(pane()).getByRole('combobox', { name: '选择追踪的运行' }), { target: { value: 'r1' } }) })
    expect(verdict(pane()).textContent).toContain('已核验数值'); expect(document.body.textContent).not.toMatch(/全答.*通过|物理核验通过/)
  })

  it('keeps this turn’s plan above public activity and only labels the fully completed plan as done', async () => {
    await mount([])
    const plan = [{ id: 'setup', title: '确定单摆的控制变量', status: 'done' },
      { id: 'lab', title: '匹配单摆实验', status: 'in_progress' }] as const
    const base = { type: 'delta', sessionId: 's1', runId: 'r1' } as const
    await act(async () => {
      agent!.acceptEvent({ ...event(1, { content: '安排单摆对照实验' }), eventType: 'user.message' })
      agent!.acceptDelta({ ...base, revision: 1, stage: 'thinking', statusText: '正在梳理控制变量', plan })
      agent!.acceptDelta({ ...base, revision: 2, stage: 'solving', statusText: '正在匹配单摆实验', reasoning: 'provider-private-marker' })
    })
    const live = document.querySelector<HTMLElement>('[data-streaming]')!
    const card = live.querySelector('[data-agent-plan]')!
    const progress = within(live).getByRole('list', { name: '本轮执行进展' })
    expect(card.compareDocumentPosition(progress) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(progress.textContent).toContain('正在梳理控制变量')
    expect(live.textContent).toContain('正在匹配单摆实验')
    expect(live.textContent).not.toContain('provider-private-marker')
    expect(card.querySelector('[data-step-status="in_progress"] svg')).not.toBeNull()

    await act(async () => {
      agent!.acceptEvent({ ...event(2, { content: '已找到交互实验', plan: [plan[0], { ...plan[1], status: 'done' }], elapsedMs: 120 }), runId: 'r1' })
      agent!.acceptEvent(event(3, { content: '另一轮未找到实验', plan: [{ ...plan[1], status: 'pending' }] }))
    })
    expect(document.querySelector('[data-streaming]')).toBeNull()
    const finished = row(2).querySelector('[data-agent-plan]')!
    expect(finished.textContent).toContain('计划已完成 · 2/2')
    expect(finished.compareDocumentPosition(row(2).querySelector('[data-ai-status="done"]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(row(3).textContent).not.toContain('计划已完成')
    expect(row(3).textContent).toContain('未完成')
  })

  it('shows a new live failure without borrowing the preceding run’s positive trace or tools', async () => {
    await mount([{ content: '先前的数值', verification: verified }], [trace('r1', { verificationStatus: 'verified' })])
    await act(async () => {
      agent!.acceptEvent({ ...event(2, { content: '新的核对' }), eventType: 'user.message' })
      const base = { type: 'delta', sessionId: 's1', runId: 'r2' } as const
      const tool = { name: 'delegate', label: '子任务调用' }, sub = { role: 'physics_critic', task: '复核', id: 'critic2' }
      agent!.acceptDelta({ ...base, revision: 1, tool: { ...tool, status: 'running' }, subagent: { ...sub, status: 'running' } })
      agent!.acceptDelta({ ...base, revision: 2, tool: { ...tool, status: 'failed', detail: '通道不可用' }, subagent: { ...sub, status: 'unavailable' },
        traceSpan: { id: 'failed', kind: 'subagent', status: 'failed', label: '派发结果', outputSummary: '未取得结果' } })
    })
    const live = document.querySelector<HTMLElement>('[data-streaming]')!
    expect(live.textContent).toContain('执行失败通道不可用'); expect(live.textContent).toContain('physics_critic · 不可用')
    expect(live.querySelector('[data-execution-status="running"]')).toBeNull()
    await act(async () => { fireEvent.click(within(document.body).getByRole('button', { name: 'Trace · 分屏' })) })
    expect(verdict(pane()).dataset.verificationStatus).toBe('unverified'); expect(pane().textContent).toContain('派发结果执行失败')
  })
})

describe('Long-term memory in chat', () => {
  const currentMemory = { id: 'mem1', title: '当前记忆', content: '不应出现在请求中的正文', category: 'note', confidence: 1,
    pinned: false, source: 'user', usageCount: 0, version: 2 }

  it('opts out for one accepted turn and sends memory references only when enabled', async () => {
    const runs: Record<string, unknown>[] = []
    await mount([], [], { blank: true, memories: [currentMemory], respond(url, init) {
      if (!url.endsWith('/runs')) return undefined
      const body = JSON.parse(String(init?.body))
      runs.push(body)
      return Response.json({ sessionId: 's1', runId: `r${runs.length}`, requestId: body.requestId, status: 'queued', queued: true })
    } })
    const page = within(document.body)
    const draft = () => page.getByRole('textbox', { name: '对话草稿' })
    const type = (value: string) => act(async () => { fireEvent.change(draft(), { target: { value } }) })
    const click = (node: HTMLElement) => act(async () => { fireEvent.click(node) })
    const mention = () => within(page.getByRole('listbox', { name: '引用上下文' })).getByRole('button', { name: /当前记忆/ })
    const context = () => page.getByRole('button', { name: /^选择上下文/ })
    const popover = () => within(page.getByRole('dialog', { name: '选择上下文' }))
    const toggle = () => popover().getByRole('checkbox', { name: '本轮不使用长期记忆' })
    const send = () => click(page.getByRole('button', { name: '发送' }))

    await type('@当前记忆')
    expect(mention().textContent).not.toContain(currentMemory.content)
    await act(async () => { fireEvent.mouseDown(mention()) })
    expect(page.getByText('@当前记忆')).toBeTruthy()
    await click(context())
    await click(popover().getByRole('radio', { name: '完整' }))
    await click(toggle())
    expect(page.queryByText('@当前记忆')).toBeNull()
    await click(context())
    await type('@当前记忆')
    expect(page.queryByRole('listbox', { name: '引用上下文' })).toBeNull()
    await type('第一次提问')
    await send()
    expect(runs[0]).toMatchObject({ contextScope: 'full', memoryMode: 'off', content: '第一次提问' })
    expect(runs[0]).not.toHaveProperty('contextItems')

    await act(async () => {
      agent!.acceptEvent({ ...event(1, { content: '第一次提问', requestId: runs[0]!.requestId }), eventType: 'user.message' })
      agent!.acceptEvent({ ...event(2, { content: '第一次答复', recalledMemories: [] }), runId: 'r1' })
    })
    await click(context())
    expect((toggle() as HTMLInputElement).checked).toBe(false)
    await click(context())
    await type('继续提问')
    await send()
    expect(runs[1]).toMatchObject({ contextScope: 'full', content: '继续提问' })
    expect(runs[1]).not.toHaveProperty('memoryMode')
    expect(runs[1]).not.toHaveProperty('contextItems')

    await click(context())
    await click(popover().getByRole('radio', { name: '单轮' }))
    await click(context())
    await type('查看此前偏好 @当前记忆')
    await act(async () => { fireEvent.mouseDown(mention()) })
    await send()
    expect(runs[2]).toMatchObject({ contextScope: 'single', content: '查看此前偏好' })
    expect(runs[2]).not.toHaveProperty('memoryMode')
    expect(runs[2]!.contextItems).toEqual([{ kind: 'memory', id: currentMemory.id, title: currentMemory.title, memoryVersion: 2 }])
  })

  it('shows historical recall titles for the selected run, not the current memory catalog', async () => {
    const recalledMemories = [{ id: 'mem1', title: '答复当时的名称', category: 'note', version: 1, content: '私密内容' }]
    const traceMemory = [{ id: 'mem2', title: '仅运行日志中的名称', category: 'note' }]
    await mount([{ content: '旧答复', recalledMemories }, { content: '没有召回', recalledMemories: [] }, { content: '另一轮' }],
      [trace('r1', { memoryHits: 1 }), trace('r2', { memoryHits: 0 }), { ...trace('r3', { memoryHits: 1 }), recalledMemories: traceMemory }],
      { memories: [currentMemory] })
    expect(row(1).textContent).toContain(recalledMemories[0]!.title)
    expect(row(1).textContent).not.toContain(recalledMemories[0]!.content)
    expect(row(2).textContent).not.toContain(recalledMemories[0]!.title)
    await openTrace(1)
    const evidence = within(pane()).getByRole('region', { name: '本轮召回的记忆' })
    expect(evidence.textContent).toContain(recalledMemories[0]!.title)
    expect(evidence.textContent).toContain('v1')
    expect(evidence.textContent).not.toContain('v2')
    await openTrace(2); expect(pane().textContent).toContain('本轮未召回长期记忆')
    await openTrace(3); expect(pane().textContent).toContain(traceMemory[0]!.title)
    await act(async () => { fireEvent.click(within(pane()).getByRole('button', { name: '上下文工程' })) })
    expect(pane().textContent).toContain(traceMemory[0]!.title)
    expect(document.body.textContent).not.toContain(currentMemory.title)
  })
})

describe('P1 teacher problem workflow', () => {
  const source = { attachmentId: 'img1', sha256: 'a'.repeat(64), filename: '原题.png', mediaType: 'image/png' }
  const ref = (problemId: string, revision: number) => ({ problemId, revision, digest: String(revision).repeat(64) })
  const summary = (id: string, v: number) => ({ ...ref(id, v), sessionId: 's1', title: '力学题', active: id === 'p1', sourceRefs: [source] })
  const fixture = () => {
    const state = { head: 1, transcription: '', conflict: false, pendingHash: source.sha256, reads: [] as string[],
      writes: [] as Record<string, unknown>[], runs: [] as Record<string, unknown>[] }
    const detail = (id: string, n: number) => ({ ...summary(id, n), stale: id === 'p1' && n < state.head, stem: id === 'p2' ? '另一道原题' : n === 1 ? '旧题干' : '修订题干',
      corrections: n > 1 ? [{ revision: 2, text: '质量改为 2 kg' }] : [],
      transcriptions: state.transcription && n === state.head ? [{ attachmentId: 'img1', sha256: source.sha256, text: state.transcription, confirmedBy: 'teacher' }] : [],
      factBundle: { status: 'pending', facts: [{ key: 'mass', value: 2, unit: 'kg', status: 'confirmed',
        ...(n === 1 ? { source: 'stem', excerpt: '质量 2 kg' } : { source: 'teacher_correction', excerpt: '质量改为 2 kg', sourceRef: { revision: 2 } }) }], targets: [],
        pending: [{ key: 'transcription', reason: 'transcription_unconfirmed', source: 'private_transcription', status: 'pending', excerpt: '候选私有文字', sourceRef: { attachmentId: 'img1', sha256: state.pendingHash } }] } })
    const respond = (url: string, init?: RequestInit) => {
      if (url.endsWith('/problems')) return Response.json({ problems: [summary('p1', state.head), summary('p2', 1)] })
      if (url.endsWith('/runs')) { const body = JSON.parse(String(init?.body)); state.runs.push(body); return Response.json({ sessionId: 's1', runId: 'newrun', requestId: body.requestId, status: 'queued', queued: true }) }
      const match = url.match(/\/problems\/(p[12])(?:\/revisions\/(\d+))?$/)
      if (!match) return undefined
      if (init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body)); state.writes.push(body)
        if (state.conflict) { state.head += 1; state.conflict = false; return Response.json({ detail: { code: 'PROBLEM_REVISION_CONFLICT' } }, { status: 409 }) }
        state.head += 1; state.transcription = body.transcription?.text || ''
      } else state.reads.push(url)
      return Response.json(detail(match[1]!, Number(match[2] ?? (match[1] === 'p1' ? state.head : 1))))
    }
    return { state, respond }
  }
  const click = (el: HTMLElement, name: string | RegExp) => act(async () => { fireEvent.click(within(el).getByRole('button', { name })) })
  const change = (el: HTMLElement, name: string, value: string) => act(async () => { fireEvent.change(within(el).getByLabelText(name), { target: { value } }) })
  const dialog = () => within(document.body).getByRole('dialog', { name: '原题与版本' })
  const read = (i: number) => click(row(i), /^查看原题/)

  it('keeps evidence in old answers and Trace but removes green; old and namesake versions open by ID, and recalculate uses only the new original', async () => {
    const { state, respond } = fixture()
    await mount([{ content: '原解 3 m/s²', verification: verified, problemRef: ref('p1', 1) }, { content: '同名另一题', verification: verified, problemRef: ref('p2', 1) }],
      [trace('r1', { verificationStatus: 'verified', verifiedPassed: true })], { role: 'TEACHER', respond })
    expect(verdict(row(1)).dataset.verificationStatus).toBe('verified'); await openTrace(1)
    await act(async () => { state.head = 2; agent!.acceptEvent({ ...event(3, { problemRef: ref('p1', 2), previousRevision: 1 }), eventType: 'problem.revised', runId: null }) })
    for (const element of [row(1), pane()]) {
      expect(verdict(element).dataset.verificationStatus).toBe('stale'); expect(verdict(element).textContent).toContain('原题已修订，需重算')
      expect(verdict(element).textContent).toContain('newton-second-law'); expect(verdict(element).textContent).not.toContain('已核验数值')
    }
    expect(row(1).textContent).toContain('原解 3 m/s²'); expect(verdict(row(2)).dataset.verificationStatus).toBe('verified')
    await read(1); expect(dialog().textContent).toContain('旧题干'); expect(within(dialog()).queryByRole('button', { name: '教师更正' })).toBeNull()
    expect(state.reads.at(-1)).toBe('/physicsos/v1/sessions/s1/problems/p1/revisions/1')
    await change(dialog(), '查看原题版本', '2'); expect(dialog().textContent).toContain('质量改为 2 kg'); expect(dialog().textContent).toContain('已确认条件')
    await click(dialog(), '关闭原题'); await read(2); expect(dialog().textContent).toContain('另一道原题')
    expect(state.reads.at(-1)).toBe('/physicsos/v1/sessions/s1/problems/p2/revisions/1')
    await click(dialog(), '关闭原题'); await change(document.body, '本轮原题', 'p2'); await click(row(1), '按当前版重算')
    expect(state.runs).toHaveLength(1); expect(state.runs[0]).toMatchObject({ sessionId: 's1', problemRef: { problemId: 'p1', revision: 2 } })
    expect(state.runs[0]).not.toHaveProperty('attachments'); expect((within(document.body).getByLabelText('本轮原题') as HTMLSelectElement).value).toBe('p2')
  })

  it('requires explicit source confirmation, retains a conflicted draft and retries only after refreshing the revision', async () => {
    const { state, respond } = fixture()
    await mount([{ content: '题图待核', verification: verified, requiresTeacherConfirmation: true, problemRef: ref('p1', 1) }], [], { role: 'TEACHER', respond })
    expect(verdict(row(1)).dataset.verificationStatus).toBe('pending'); expect(within(document.body).queryByRole('dialog')).toBeNull()
    await read(1); expect(dialog().textContent).toContain('候选文字（未确认）'); await click(dialog(), '教师更正')
    expect(document.activeElement).toBe(within(dialog()).getByLabelText('更正方式'))
    await change(dialog(), '更正方式', 'transcription'); await change(dialog(), '经核对的题图文字', '合力 6 N')
    state.conflict = true; await click(dialog(), '确认转写并保存新版'); expect(within(dialog()).getByRole('alert').textContent).toContain('刷新原题')
    expect((within(dialog()).getByLabelText('经核对的题图文字') as HTMLTextAreaElement).value).toBe('合力 6 N'); expect(state.writes).toHaveLength(1)
    expect(state.writes[0]).toEqual({ expectedRevision: 1, requestId: expect.any(String), transcription: { attachmentId: 'img1', text: '合力 6 N' } })
    await click(dialog(), '刷新原题'); expect(dialog().textContent).toContain('修订题干'); await click(dialog(), '教师更正')
    await change(dialog(), '更正方式', 'transcription'); await change(dialog(), '经核对的题图文字', '合力 8 N'); await click(dialog(), '确认转写并保存新版')
    expect(state.writes[1]).toEqual({ expectedRevision: 2, requestId: expect.any(String), transcription: { attachmentId: 'img1', text: '合力 8 N' } })
    expect(dialog().textContent).toContain('教师确认的转写'); expect(dialog().textContent).toContain('合力 8 N'); expect(verdict(row(1)).dataset.verificationStatus).toBe('stale')
  })

  it('does not expose private candidate text/editor to a student or require a problem for a casual turn', async () => {
    const { respond } = fixture(); await mount([{ content: '你好' }, { content: '原题', problemRef: ref('p1', 1) }], [], { role: 'STUDENT', respond })
    expect(row(1).textContent).not.toContain('原题'); expect((within(document.body).getByLabelText('本轮原题') as HTMLSelectElement).value).toBe('')
    await read(2); expect(dialog().textContent).not.toContain('候选私有文字'); expect(within(dialog()).queryByRole('button', { name: '教师更正' })).toBeNull()
  })

  it('does not prefill transcription from a mismatched attachment hash', async () => {
    const { state, respond } = fixture(); state.pendingHash = 'c'.repeat(64)
    await mount([{ content: '题图待核', problemRef: ref('p1', 1) }], [], { role: 'TEACHER', respond })
    await read(1); await click(dialog(), '教师更正')
    expect((within(dialog()).getByLabelText('更正方式') as HTMLSelectElement).value).toBe('correction')
    expect((within(dialog()).getByLabelText('更正内容') as HTMLTextAreaElement).value).toBe('')
  })

  it('does not show a revision whose digest differs from the answer reference', async () => {
    const { state, respond } = fixture()
    await mount([{ content: '历史答复', problemRef: { ...ref('p1', 1), digest: 'f'.repeat(64) } }], [], { role: 'TEACHER', respond })
    await read(1)
    expect(state.reads.at(-1)).toBe('/physicsos/v1/sessions/s1/problems/p1/revisions/1')
    expect(within(dialog()).getByRole('alert')).toBeTruthy()
    expect(within(dialog()).queryByRole('region', { name: '原题题干' })).toBeNull()
  })

  it('shows the stem once, keeps distinct quantities and pending sources, and groups excerpts by source', async () => {
    const { respond, state } = fixture(); state.head = 2
    const stem = '在倾角 30° 的斜面上研究物体运动。'
    const pdf = { attachmentId: 'doc1', sha256: 'c'.repeat(64), filename: '补充条件.pdf', mediaType: 'application/pdf', pages: [3, 4] }
    const pageRef = (page: number) => ({ attachmentId: pdf.attachmentId, sha256: pdf.sha256, page })
    const shared = '质量为 2 kg，重力加速度为 10 m/s²。'
    const given = { status: 'confirmed', source: 'pdf_page', sourceRef: pageRef(3), excerpt: shared }
    const mass = { ...given, key: 'mass', value: 2, unit: 'kg' }
    const ask = { status: 'confirmed', source: 'stem', excerpt: '求加速度和支持力。' }
    const correction = '摩擦因数改为 0.25。'
    const detail = { ...summary('p1', 2), title: stem, stem, sourceRefs: [source, pdf], stale: false,
      corrections: [{ revision: 2, text: correction }], transcriptions: [],
      factBundle: { status: 'pending', facts: [
        { ...ask, key: 'incline_angle', value: 30, unit: 'deg', excerpt: stem },
        mass, { ...mass, sourceRef: pageRef(4) }, { ...given, key: 'gravity', value: 10, unit: 'm/s^2' },
        { status: 'confirmed', source: 'teacher_correction', sourceRef: { revision: 2 }, key: 'friction_coefficient', value: 0.25, unit: '1', excerpt: '摩擦因数改为 0.25' },
      ], targets: [{ ...ask, key: 'acceleration' }, { ...ask, key: 'normal_force' }, { ...ask, key: 'acceleration' }],
      pending: [source, pageRef(4)].map(sourceRef => ({ key: 'transcription', status: 'pending', reason: 'image_transcription_required', source: 'image', sourceRef, excerpt: '未经确认的题图文字' })) } }
    await mount([{ content: '初步答复', problemRef: ref('p1', 2) }], [], { role: 'TEACHER', respond: (url, init) =>
      url.endsWith('/problems/p1/revisions/2') ? Response.json(detail) : respond(url, init) })

    const anchor = within(row(1)).getByRole('button', { name: /^查看原题/ })
    anchor.focus(); await read(1)
    const modal = within(dialog()), content = modal.getByRole('region', { name: '原题内容' })
    expect(document.activeElement).toBe(modal.getByRole('button', { name: '关闭原题' }))
    expect(content.tabIndex).toBe(0)
    expect(content.contains(modal.getByLabelText('查看原题版本'))).toBe(false)
    expect(content.contains(modal.getByRole('group', { name: '原题操作' }))).toBe(false)
    expect(modal.getAllByText(stem)).toHaveLength(1)
    const list = (label: string) => within(within(content).getByRole('region', { name: label })).getAllByRole('listitem').map(li => li.textContent?.trim())
    expect(list('已确认条件')).toEqual(['斜面倾角 30°', '质量 2 kg', '重力加速度 10 m/s²', '摩擦因数 0.25'])
    expect(list('所求量')).toEqual(['加速度', '支持力'])
    expect(list('待确认条件')).toEqual([expect.stringContaining(source.filename), expect.stringContaining('补充条件.pdf · 第 4 页')])
    expect(modal.queryByText('未经确认的题图文字')).toBeNull()

    const disclosure = within(content).getByText('来源摘录'), details = disclosure.closest('details')!
    expect(details.open).toBe(false)
    await act(async () => { fireEvent.click(disclosure) })
    expect(details.open).toBe(true)
    const excerpts = within(details)
    expect(excerpts.getAllByText(shared)).toHaveLength(2)
    expect(excerpts.getAllByText(ask.excerpt)).toHaveLength(1)
    expect(excerpts.getAllByText(correction)).toHaveLength(1)
    expect(excerpts.getByRole('heading', { name: '题页 · 补充条件.pdf · 第 3 页' })).toBeTruthy()
    expect(excerpts.getByRole('heading', { name: '题页 · 补充条件.pdf · 第 4 页' })).toBeTruthy()
    expect(excerpts.getByRole('heading', { name: '教师更正 · v2' })).toBeTruthy()
    await act(async () => { fireEvent.keyDown(modal.getByRole('button', { name: '关闭原题' }), { key: 'Escape' }) })
    expect(within(document.body).queryByRole('dialog', { name: '原题与版本' })).toBeNull()
    expect(document.activeElement).toBe(anchor)
  })

  it('allows the first text-only turn to start a problem, then sends a casual turn without a forced confirmation or reference', async () => {
    const { state, respond } = fixture(); await mount([], [], { role: 'TEACHER', blank: true, respond })
    await change(document.body, '本轮原题', '@new'); await change(document.body, '对话草稿', '合力 6 N，求加速度。'); await click(document.body, '发送')
    await change(document.body, '对话草稿', '谢谢'); await click(document.body, '发送')
    expect(state.runs).toHaveLength(2); expect(state.runs[0]).toMatchObject({ problemRef: { new: true }, content: '合力 6 N，求加速度。' })
    expect(state.runs[1]).not.toHaveProperty('problemRef'); expect(within(document.body).queryByRole('dialog')).toBeNull()
  })

  it('restores only the explicit unsent reference on reload, not across school or session, without storing source text', async () => {
    const { respond } = fixture(); await mount([{ content: '甲题', problemRef: ref('p1', 1) }], [], { role: 'TEACHER', respond })
    await change(document.body, '本轮原题', 'p1')
    const reload = new PythonSessionModel(agent!.api)
    try {
      await reload.setAccount('school/user/TEACHER'); await reload.create()
      expect(reload.getSnapshot().views.s1?.problemChoice).toEqual({ problemId: 'p1', revision: 1 })
      expect(Object.values(sessionStorage).join('')).not.toMatch(/甲题|旧题干|原题\.png/)
      vi.spyOn(reload.api, 'create').mockResolvedValueOnce({ id: 's2', title: '另一会话', seq: 0, status: 'active', updatedAt: '2026-11-26' })
      await reload.create(); expect(reload.getSnapshot().views.s2?.problemChoice).toBeUndefined()
      await reload.setAccount('school-B/user/TEACHER'); await reload.create(); expect(reload.getSnapshot().views.s1?.problemChoice).toBeUndefined()
    } finally { reload.dispose() }
  })
})
