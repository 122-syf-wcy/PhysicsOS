// @vitest-environment jsdom
import { fireEvent, within } from '@testing-library/react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { zh } from '@product/locales.ts'
import type { AuthState } from '@product/auth-store.ts'
import { PythonSessionModel } from '../src/agent/python-model.ts'
import { createPythonLearningApi, type ProblemContext, type PythonSession, type SessionEvent } from '../src/api/python-learning.ts'
import { bindSource, Cell } from '../src/kernel/observable.ts'
import type { ProductRuntime } from '../src/product-runtime.ts'
import { AgentSidebar } from '../src/views/AgentSidebar.tsx'
import ChatPage from '../src/views/ChatPage.tsx'

const session = (id: string, title: string, extra: Partial<PythonSession> = {}): PythonSession => ({
  id, title, seq: 0, status: 'active', workspaceId: 'p1', updatedAt: '2026-11-26T00:00:00Z', ...extra,
})
const event = (seq: number, eventType: string, data: SessionEvent['data']): SessionEvent => ({
  sessionId: 'selected', seq, eventId: `e${seq}`, runId: 'r1', eventType, at: '2026-11-26T00:00:00Z', data,
})
const select = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)
const row = (id: string) => select(`[data-agent-session-row="${id}"]`)
const mode = (value: 'active' | 'archived') => select<HTMLButtonElement>(`[data-session-group="${value}"]`)!
const archiveCount = () => select('[data-archived-count]')?.textContent
const composer = () => select<HTMLTextAreaElement>('[data-composer-input]')
const click = (node: HTMLElement) => act(async () => { fireEvent.click(node) })
const contextModel = { id: 'test-model', name: '测试模型' }
const contextPreferenceKey = 'physicsos.contextWindowsByModel.student'
const reasoningPreferenceKey = 'physicsos.reasoningEffort'
const contextError = '所选模型的上下文容量不可用。'

let root: Root | undefined, agent: PythonSessionModel | undefined

beforeEach(() => {
  const values = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  })
})

async function mount(sessions: PythonSession[], options: {
  selected?: string; events?: SessionEvent[]; mobile?: boolean; onOpenAnnouncement?: () => void
  rejectContext?: boolean; models?: { id: string; name: string; contextWindowTokens?: number }[]
  problem?: ProblemContext
  admit?: (input: { content: string; requestId: string }, id: string) => Promise<Response>
} = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('matchMedia', (media: string) => ({ media, matches: Boolean(options.mobile), addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ items: [], automationsEnabled: 0, skillsEnabled: 0, rulesEnabled: 0 })))
  const records = new Map(sessions.map(item => [item.id, item]))
  let events = options.events ?? []
  const models = options.models ?? []
  let patchGate: Promise<boolean> | undefined, detailGate: Promise<void> | undefined, rewindGate: Promise<void> | undefined
  let contextRejected = false
  const transport = vi.fn(async (url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const { pathname, searchParams } = new URL(String(url), location.origin)
    const [, , , resource, id, action, problemId] = pathname.split('/')
    if (resource === 'models') return Response.json(options.rejectContext ? {
      defaultModel: contextModel.id,
      models: [{ ...contextModel, ...(contextRejected ? {} : { contextWindowTokens: 65_536 }) }],
    } : { defaultModel: models[0]?.id, models })
    if (resource === 'visualizations' && id === 'jobs') return Response.json({ jobs: [] })
    if (resource !== 'sessions') throw new Error(`Unexpected session request: ${pathname}`)
    if (!id && init?.method === 'POST') {
      const created = session('created', '新对话')
      records.set(created.id, created)
      return Response.json(created, { status: 201 })
    }
    if (!id) return Response.json([...records.values()].filter(item => !item.archived || searchParams.get('includeArchived') === 'true'))
    const item = records.get(id)
    if (!item) return Response.json({}, { status: 404 })
    if (init?.method === 'PATCH') {
      if (action === 'model') {
        const updated = { ...item, modelId: JSON.parse(String(init.body)).model as string }
        records.set(id, updated)
        return Response.json(updated)
      }
      const gate = patchGate; patchGate = undefined
      if (gate && !await gate) return Response.json({ detail: '更新失败' }, { status: 409 })
      const { archived, title } = JSON.parse(String(init.body)) as { archived?: boolean; title?: string }
      const updated: PythonSession = {
        ...item,
        ...(archived === undefined ? {} : { archived, status: archived ? 'archived' : 'active' }),
        ...(title === undefined ? {} : { title }),
      }
      records.set(id, updated)
      return Response.json(updated)
    }
    if (action === 'rewind' && item.rewindEnabled && init?.method === 'POST') {
      const gate = rewindGate; rewindGate = undefined; await gate
      const { eventId, expectedSeq, timelineRevision } = JSON.parse(String(init.body))
      const target = events.find(ev => ev.sessionId === id && ev.eventId === eventId)
      if (!target || expectedSeq !== item.seq || timelineRevision !== (item.timelineRevision ?? 0)) return Response.json({ error: { code: 'SESSION_TIMELINE_CHANGED' } }, { status: 409 })
      const updated = { ...item, seq: item.seq + 1, timelineRevision: timelineRevision + 1 }
      records.set(id, updated)
      events = [...events.filter(ev => ev.sessionId !== id || ev.seq <= target.seq), {
        ...event(updated.seq, 'session.rewound', { timelineRevision: updated.timelineRevision, retainedSeq: target.seq }),
        sessionId: id, runId: null,
      }]
      return Response.json(updated)
    }
    if (action === 'history') {
      const scoped = events.filter(ev => ev.sessionId === id)
      return Response.json(searchParams.has('before') ? scoped.filter(ev => ev.seq < Number(searchParams.get('before'))).slice(-50)
        : scoped.filter(ev => ev.seq > Number(searchParams.get('after'))).slice(0, 50))
    }
    if (action === 'events') return new Response(new ReadableStream(), { headers: { 'content-type': 'text/event-stream' } })
    if (options.admit && action === 'runs' && init?.method === 'POST') return options.admit(JSON.parse(String(init.body)), id)
    if (options.rejectContext && action === 'runs' && init?.method === 'POST') {
      contextRejected = true
      return Response.json({ error: { code: 'MODEL_CONTEXT_UNAVAILABLE', message: contextError } }, { status: 422 })
    }
    if (options.models && action === 'runs' && init?.method === 'POST') {
      const { requestId } = JSON.parse(String(init.body))
      return Response.json({ sessionId: id, requestId, runId: 'r1', queued: true, status: 'queued', createdAt: item.updatedAt }, { status: 202 })
    }
    if (action === 'problems') {
      const problem = options.problem
      if (problemId) return problem?.problemId === problemId ? Response.json(problem) : Response.json({}, { status: 404 })
      return Response.json({ problems: problem ? [problem] : [] })
    }
    if (action) throw new Error(`Unexpected session action: ${action}`)
    const gate = detailGate; detailGate = undefined; await gate
    return Response.json(item)
  })
  const model = agent = new PythonSessionModel(createPythonLearningApi(transport))
  await model.setAccount('student')
  if (options.selected) await model.open(options.selected)
  const auth = new Cell<AuthState>({ status: 'authed', user: { id: 'student', schoolId: 'school', schoolName: '学校', username: 'student', displayName: '同学', role: 'STUDENT' } })
  const report = vi.fn(), openSession = vi.fn(async (id: string) => {
    window.history.pushState(null, '', `#/chat/${encodeURIComponent(id)}`)
    await model.open(id)
  })
  const createConversation = async () => {
    const created = await model.create({ workspaceId: 'p1' })
    window.history.pushState(null, '', `#/chat/${encodeURIComponent(created.id)}`)
    return created.id
  }
  const runtime = { agent: model, report, openSession, createConversation, sendMessage: model.send.bind(model),
    accountKey: () => 'student', language: new Cell('zh'), auth: { store: auth },
    selectModel: (id: string) => model.selectModel(id),
    projects: new Cell([{ id: 'p1', title: '力学专题' }]), selectedProject: new Cell('p1'), visualization: new Cell(undefined),
    draftModel: new Cell(undefined), surface: { store: new Cell({ surface: 'home' }) }, t: (key: keyof typeof zh) => zh[key],
  } as unknown as ProductRuntime
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => { root!.render(<>
    <AgentSidebar runtime={runtime} collapsed={false} onToggleCollapsed={() => {}} onOpenSettings={() => {}}
      onOpenAnnouncement={options.onOpenAnnouncement} accountMenu={{ useAuth: bindSource(auth), t: runtime.t, logout: async () => {} }} />
    <ChatPage runtime={runtime} />
  </>) })
  return {
    model, report, openSession, transport, auth,
    delayPatch: () => {
      let resolve!: (ok: boolean) => void
      patchGate = new Promise(done => { resolve = done })
      return resolve
    },
    delayDetail: () => {
      let resolve!: () => void
      detailGate = new Promise<void>(done => { resolve = done })
      return resolve
    },
    delayRewind: () => {
      let resolve!: () => void
      rewindGate = new Promise<void>(done => { resolve = done })
      return resolve
    },
  }
}

afterEach(async () => {
  await act(async () => { root?.unmount() })
  agent?.dispose(); root = undefined; agent = undefined
  document.body.replaceChildren(); sessionStorage.clear(); history.replaceState(null, '', '/')
  localStorage.removeItem(contextPreferenceKey)
  localStorage.removeItem(reasoningPreferenceKey)
  vi.unstubAllGlobals()
})

it('moves rows on confirmation, keeps focus and the route, and shows the full archive by project', async () => {
  history.replaceState(null, '', '/?app=1#/chat/selected?from=project')
  const oldSessions = Array.from({ length: 13 }, (_, i) => session(`old-${i}`, `归档 ${i}`, { archived: true, status: 'archived' }))
  const { transport, model, report, openSession, delayPatch } = await mount([
    session('selected', '选中会话', { seq: 3 }), session('other', '未选中会话'), session('busy', '正在处理', { activeRunId: 'r-busy' }),
    ...oldSessions, session('legacy', '旧版记录', { archived: true, status: 'archived', isLegacyArchive: true }),
  ], { selected: 'selected', events: [
    event(1, 'user.message', { content: '问题内容' }),
    event(2, 'assistant.message', { content: '旧版作答', problemRef: { problemId: 'p', revision: 1 }, superseded: true }),
    event(3, 'assistant.message', { content: '历史回答' }),
  ] })
  const chat = within(select('[aria-label="PhysicsOS Agent 对话"]')!)
  expect(chat.getByRole('button', { name: '重新生成' })).toBeTruthy()
  expect(chat.getByRole('button', { name: '按当前版重算' })).toBeTruthy()
  await act(async () => { fireEvent.change(composer()!, { target: { value: '保留草稿' } }) })
  expect(row('busy')?.querySelector('[data-session-archive-action]')).toBeNull()
  expect(archiveCount()).toBe('14')

  const other = within(row('other')!).getByRole('button', { name: '归档对话 · 未选中会话' })
  const reject = delayPatch()
  other.focus(); await click(other)
  expect(other.getAttribute('aria-disabled')).toBe('true')
  await act(async () => { reject(false) })
  expect(row('other')).toBeTruthy(); expect(document.activeElement).toBe(other)
  expect(report).toHaveBeenCalledTimes(1); expect(archiveCount()).toBe('14')

  const action = within(row('selected')!).getByRole('button', { name: '归档对话 · 选中会话' })
  const confirm = delayPatch()
  action.focus(); await click(action); await click(action)
  await click(select('[data-chat-archive-action="archive"]')!)
  expect(archiveCount()).toBe('14'); expect(composer()?.disabled).toBe(true)
  await act(async () => { confirm(true) })
  await vi.waitFor(() => expect(document.activeElement).toBe(mode('active')))
  expect(row('selected')).toBeNull(); expect(archiveCount()).toBe('15')
  expect(select('[data-archived-session-banner]')).toBeTruthy()
  expect(chat.getByText('历史回答')).toBeTruthy()
  expect(chat.queryByRole('button', { name: '重新生成' })).toBeNull()
  expect(chat.queryByRole('button', { name: '按当前版重算' })).toBeNull()
  expect(composer()).toBeNull()
  expect(window.location.search + window.location.hash).toBe('?app=1#/chat/selected?from=project')
  expect(openSession).not.toHaveBeenCalled()
  expect(transport.mock.calls.filter(([, init]) => init?.method === 'PATCH').map(([url, init]) => [url, init?.body])).toEqual([
    ['/physicsos/v1/sessions/other', '{"archived":true}'], ['/physicsos/v1/sessions/selected', '{"archived":true}'],
  ])

  await click(mode('archived'))
  expect(document.querySelectorAll('[data-project-session-list="archived"] [data-agent-session-row]')).toHaveLength(15)
  expect(row('old-12')?.closest('[data-agent-project]')?.getAttribute('data-agent-project')).toBe('p1')
  expect(row('legacy')?.querySelector('[data-session-archive-action]')).toBeNull()
  const restore = within(row('selected')!).getByRole('button', { name: '恢复对话 · 选中会话' })
  restore.focus(); await click(restore)
  await vi.waitFor(() => expect(document.activeElement).toBe(mode('archived')))
  expect(composer()?.value).toBe('保留草稿')
  expect(model.getSnapshot().selected).toBe('selected')
  await click(mode('active'))
  expect(row('selected')?.closest('[data-agent-project]')?.getAttribute('data-agent-project')).toBe('p1')
})

it('never shows a composer for an unresolved or empty archived deep link, then restores in place', async () => {
  history.replaceState(null, '', '/#/chat/empty?from=archive')
  const { model, delayDetail } = await mount([session('empty', '空对话', { archived: true, status: 'archived' })])
  expect(select('[data-chat-opening]')).toBeTruthy(); expect(composer()).toBeNull()
  const finish = delayDetail()
  let opened!: Promise<void>
  await act(async () => { opened = model.open('empty') })
  expect(select('[data-chat-opening]')).toBeTruthy(); expect(composer()).toBeNull()
  await act(async () => { finish(); await opened })
  expect(select('[data-archived-session-banner]')?.textContent).toContain('暂无消息')
  expect(composer()).toBeNull()
  const restore = select('[data-chat-archive-action="restore"]')!
  restore.focus(); await click(restore)
  await vi.waitFor(() => expect(document.activeElement).toBe(composer()))
  expect(composer()).toBeTruthy(); expect(window.location.hash).toBe('#/chat/empty?from=archive')
})

it('keeps the rename input after a failed save and shares confirmed titles with the chat header', async () => {
  history.replaceState(null, '', '/#/chat/selected?from=project')
  const { transport, model, openSession, delayPatch } = await mount([
    session('selected', '选中会话', { seq: 1 }), session('other', '未选中会话'),
    session('archived', '已归档会话', { archived: true, status: 'archived' }),
  ], { selected: 'selected', events: [event(1, 'assistant.message', { content: '已有回答' })] })
  const action = within(row('other')!).getByRole('button', { name: '重命名会话 · 未选中会话' })
  const chat = within(select('[aria-label="PhysicsOS Agent 对话"]')!)
  const dialog = () => within(select('[role="dialog"]')!)
  action.focus(); await click(action)
  const input = dialog().getByRole<HTMLInputElement>('textbox', { name: '会话标题' })
  await act(async () => { fireEvent.change(input, { target: { value: '  其他题目  ' } }) })
  const fail = delayPatch()
  const save = dialog().getByRole('button', { name: '保存' })
  await click(save); await click(save)
  await act(async () => { fail(false) })
  expect(dialog().getByRole('alert').textContent).toBe('请求失败（409）')
  expect(input.value).toBe('  其他题目  ')
  expect(action.getAttribute('aria-label')).toBe('重命名会话 · 未选中会话')
  await click(dialog().getByRole('button', { name: '保存' }))
  expect(select('[role="dialog"]')).toBeNull()
  expect(within(row('other')!).getByRole('button', { name: '其他题目' })).toBeTruthy()
  await click(chat.getByRole('button', { name: '选中会话' }))
  await act(async () => { fireEvent.change(dialog().getByRole('textbox', { name: '会话标题' }), { target: { value: '选中题目' } }) })
  await click(dialog().getByRole('button', { name: '保存' }))
  expect(chat.getByRole('button', { name: '选中题目' })).toBeTruthy()
  expect(chat.getByText('已有回答')).toBeTruthy()
  expect(within(row('selected')!).getByRole('button', { name: '重命名会话 · 选中题目' })).toBeTruthy()
  expect(model.getSnapshot().selected).toBe('selected')
  expect(location.hash).toBe('#/chat/selected?from=project')
  expect(openSession).not.toHaveBeenCalled()
  expect(transport.mock.calls.filter(([, init]) => init?.method === 'PATCH').map(([, init]) => init?.body)).toEqual([
    '{"title":"其他题目"}', '{"title":"其他题目"}', '{"title":"选中题目"}',
  ])
  await click(mode('archived'))
  expect(row('archived')?.querySelector('[data-session-rename-action]')).toBeNull()
})

it('shows the saved session title in the header before its first message', async () => {
  history.replaceState(null, '', '/#/chat/empty')
  await mount([session('empty', '已保存的空对话')], { selected: 'empty' })
  const chat = within(select('[aria-label="PhysicsOS Agent 对话"]')!)
  expect(chat.getByRole('button', { name: '已保存的空对话' })).toBeTruthy()
  expect(composer()).toBeTruthy()
})

it('keeps per-model request windows independent of the four thinking stops and can return to automatic', async () => {
  localStorage.setItem(contextPreferenceKey, JSON.stringify({ [contextModel.id]: 62_000, small: 16_384 }))
  localStorage.setItem(reasoningPreferenceKey, 'medium')
  const { transport } = await mount([session('selected', '选中会话')], { selected: 'selected', models: [
    { ...contextModel, contextWindowTokens: 96_000 }, { id: 'small', name: '小上下文模型', contextWindowTokens: 16_384 },
    { id: 'unconfigured', name: '其他模型' },
  ] })
  const app = within(document.body)
  const menu = () => within(app.getByRole('group', { name: '模型设置' }))
  const windowName = '请求窗口上限'
  const windowControl = () => menu().getByRole<HTMLSelectElement>('combobox', { name: windowName })
  const chooseWindow = (value: string) => act(async () => { fireEvent.change(windowControl(), { target: { value } }) })
  const slider = () => menu().getByRole<HTMLInputElement>('slider', { name: '思考程度' })
  const slide = (stop: string) => act(async () => { fireEvent.change(slider(), { target: { value: stop } }) })
  const trigger = app.getByRole('button', { name: /^模型：测试模型/ })
  await click(trigger)
  expect(windowControl().value).toBe('62000')
  expect(Array.from(windowControl().options, option => option.value)).toEqual(['', '8192', '16384', '32768', '62000', '65536', '96000'])
  await chooseWindow('32768')
  expect(JSON.parse(localStorage.getItem(contextPreferenceKey)!)).toEqual({ [contextModel.id]: 32_768, small: 16_384 })
  expect(menu().getAllByRole('slider')).toHaveLength(1)
  expect(slider().getAttribute('aria-valuetext')).toBe('标准')
  expect([slider().min, slider().max, slider().step]).toEqual(['0', '3', '1'])
  for (const [stop, label, effort] of [
    ['0', '快速', 'low'], ['1', '标准', 'medium'], ['2', '深入', 'high'], ['3', '极深', 'extra_high'],
  ] as const) {
    await slide(stop)
    expect(slider().getAttribute('aria-valuetext')).toBe(label)
    expect(localStorage.getItem(reasoningPreferenceKey)).toBe(effort)
  }
  await click(menu().getByRole('button', { name: '小上下文模型' }))
  expect(windowControl().value).toBe('16384')
  expect(Array.from(windowControl().options, option => option.value)).toEqual(['', '8192', '16384'])
  await click(menu().getByRole('button', { name: '其他模型' }))
  expect(menu().getByRole('button', { name: '其他模型' }).getAttribute('aria-pressed')).toBe('true')
  expect(menu().queryByRole('combobox', { name: windowName })).toBeNull()
  expect(slider().getAttribute('aria-valuetext')).toBe('极深')
  await click(menu().getByRole('button', { name: '测试模型' }))
  expect(trigger.getAttribute('aria-label')).toContain('思考程度：极深')
  expect(windowControl().value).toBe('32768')
  await chooseWindow('')
  expect(JSON.parse(localStorage.getItem(contextPreferenceKey)!)).toEqual({ small: 16_384 })

  slider().focus()
  await act(async () => { fireEvent.keyDown(slider(), { key: 'Escape' }) })
  expect(app.queryByRole('group', { name: '模型设置' })).toBeNull()
  expect(document.activeElement).toBe(trigger)
  await act(async () => { fireEvent.change(composer()!, { target: { value: '解释单摆' } }) })
  await click(app.getByRole('button', { name: '发送' }))
  const sent = transport.mock.calls.find(([url, init]) => String(url).endsWith('/runs') && init?.method === 'POST')
  const payload = JSON.parse(String(sent?.[1]?.body))
  expect(payload).toMatchObject({ modelId: contextModel.id, reasoningEffort: 'extra_high', contextScope: 'auto' })
  expect(payload).not.toHaveProperty('contextWindowTokens')
})

it('shows one titled link per run revision and recalculates with the current problem and model window', async () => {
  localStorage.setItem(contextPreferenceKey, JSON.stringify({ [contextModel.id]: 32_768 }))
  const problem: ProblemContext = {
    sessionId: 'selected', problemId: 'p', revision: 2, digest: 'a'.repeat(64), title: '单摆', active: true, sourceRefs: [],
    stale: false, stem: '求周期', corrections: [], transcriptions: [], factBundle: { status: 'locked', facts: [], targets: [], pending: [] },
  }
  const { transport } = await mount([session('selected', '选中会话', { seq: 2, modelId: contextModel.id })], {
    selected: 'selected', models: [{ ...contextModel, contextWindowTokens: 96_000 }], problem,
    events: [
      event(1, 'user.message', { content: '求单摆周期', problemRef: { problemId: 'p', revision: 1 } }),
      event(2, 'assistant.message', { content: '旧版作答', problemRef: { problemId: 'p', revision: 1 }, superseded: true }),
    ],
  })
  const app = within(document.body)
  const [problemLink] = app.getAllByRole('button', { name: '查看原题：单摆 · v1' })
  expect(app.getAllByRole('button', { name: /^查看原题：/ })).toHaveLength(1)
  expect(problemLink?.textContent).toBe('单摆 · v1')
  await click(app.getByRole('button', { name: /^选择上下文/ }))
  const panel = app.getByRole('dialog', { name: '选择上下文' })
  await click(within(panel).getByRole('checkbox', { name: '本轮不使用长期记忆' }))
  await act(async () => { fireEvent.keyDown(panel, { key: 'Escape' }) })
  await click(app.getByRole('button', { name: '按当前版重算' }))
  const sent = transport.mock.calls.find(([url, init]) => String(url).endsWith('/runs') && init?.method === 'POST')
  const payload = JSON.parse(String(sent?.[1]?.body))
  expect(payload).toMatchObject({ modelId: contextModel.id, contextWindowTokens: 32_768, problemRef: { problemId: 'p', revision: 2 }, memoryMode: 'off' })
  expect(payload).not.toHaveProperty('contextModelId')
})

it.each([
  { flow: 'an existing session', selected: 'selected', id: 'selected' },
  { flow: 'a session created on first send', selected: undefined, id: 'created' },
])('keeps the draft and capacity error without requeueing in $flow', async ({ selected, id }) => {
  if (selected) history.replaceState(null, '', `/#/chat/${selected}`)
  const text = '保留这道物理题'
  localStorage.setItem(contextPreferenceKey, JSON.stringify({ [contextModel.id]: 32_768 }))
  const { model, transport } = await mount(selected ? [session(selected, '选中会话')] : [], { selected, rejectContext: true })
  const chat = within(select('[aria-label="PhysicsOS Agent 对话"]')!)
  await act(async () => { fireEvent.change(composer()!, { target: { value: text } }) })
  await act(async () => {
    fireEvent.click(chat.getByRole('button', { name: '发送' }))
    await vi.waitFor(() => expect(model.getSnapshot().models).toEqual([contextModel]))
  })

  expect(model.getSnapshot().selected).toBe(id)
  expect(location.hash).toBe(`#/chat/${id}`)
  expect(composer()?.value).toBe(text)
  expect(composer()?.disabled).toBe(false)
  expect(sessionStorage.getItem(`physicsos.chat-draft.student.${id}`)).toBe(text)
  expect(sessionStorage.getItem('physicsos.chat-draft.student.new')).toBeNull()
  expect(chat.getByRole('alert').textContent).toBe(contextError)
  expect(model.getSnapshot().views[id]?.pending).toEqual([])
  const enqueues = transport.mock.calls.filter(([url, init]) => init?.method === 'POST' && String(url).endsWith('/runs'))
  expect(enqueues).toHaveLength(1)
  expect(enqueues[0]?.[0]).toBe(`/physicsos/v1/sessions/${id}/runs`)
  const payload = JSON.parse(String(enqueues[0]?.[1]?.body))
  expect(payload).toMatchObject({ content: text, contextScope: 'auto', modelId: contextModel.id, contextWindowTokens: 32_768 })
  expect(localStorage.getItem(contextPreferenceKey)).toBeNull()
  expect(transport.mock.calls.some(([url]) => String(url).includes('/receipts/'))).toBe(false)
})

it('clears the composer before the receipt and folds a matching event into one displayed message', async () => {
  history.replaceState(null, '', '/#/chat/selected')
  let finish!: (value: Response) => void
  const receipt = new Promise<Response>(done => { finish = done })
  const admit = vi.fn(async (_input: { requestId: string }) => receipt)
  const { model } = await mount([session('selected', '选中会话')], { selected: 'selected', admit })
  const chat = within(select('[aria-label="PhysicsOS Agent 对话"]')!)
  const text = '发送后只保留对话气泡'
  await act(async () => { fireEvent.change(composer()!, { target: { value: text } }) })
  const send = chat.getByRole('button', { name: '发送' })
  await act(async () => { fireEvent.click(send); fireEvent.click(send) })
  expect(composer()?.value).toBe('')
  expect(admit).toHaveBeenCalledTimes(1)
  expect(chat.getAllByText(text)).toHaveLength(1)
  const id = admit.mock.calls[0]![0].requestId
  await act(async () => { model.acceptEvent(event(1, 'user.message', { content: text, request_id: id })) })
  expect(composer()?.disabled).toBe(false)
  expect(chat.getAllByText(text)).toHaveLength(1)
  await act(async () => { finish(Response.json({ requestId: id, sessionId: 'selected', runId: 'r1', status: 'queued', queued: true })) })
  expect(chat.getAllByText(text)).toHaveLength(1)
})

it('rehydrates a pending send from the tab without automatically resending it', async () => {
  history.replaceState(null, '', '/#/chat/selected')
  sessionStorage.setItem('physicsos.pending-send.["student","selected"]', JSON.stringify({ after: 0,
    input: { requestId: 'lost-receipt', sessionId: 'selected', mode: 'tutor', content: '刷新前送出的内容' },
  }))
  const { transport, model } = await mount([session('selected', '选中会话')], { selected: 'selected' })
  const chat = within(select('[aria-label="PhysicsOS Agent 对话"]')!)
  expect(chat.getByRole('button', { name: '确认并重试' })).toBeTruthy()
  expect(composer()?.value).toBe('')
  expect(transport.mock.calls.some(([url, init]) => String(url).endsWith('/runs') && init?.method === 'POST')).toBe(false)
  await act(async () => { model.acceptEvent(event(1, 'user.message', { content: '刷新前送出的内容', request_id: 'lost-receipt' })) })
  expect(chat.queryByRole('button', { name: '确认并重试' })).toBeNull()
  expect(sessionStorage.getItem('physicsos.pending-send.["student","selected"]')).toBeNull()
})

it.each([false, true])('restores a rejected draft after leaving chat only for the original account generation (%s)', async signedOut => {
  history.replaceState(null, '', '/#/chat/selected')
  let rejectSend!: (value: Response) => void
  const delivery = new Promise<Response>(done => { rejectSend = done })
  const { auth } = await mount([session('selected', '选中会话')], {
    selected: 'selected', admit: async () => delivery,
  })
  const text = '切换页面前的草稿'
  await act(async () => { fireEvent.change(composer()!, { target: { value: text } }) })
  await click(within(select('[aria-label="PhysicsOS Agent 对话"]')!).getByRole('button', { name: '发送' }))
  expect(composer()?.value).toBe('')
  await act(async () => {
    root!.render(null)
    if (signedOut) {
      const principal = auth.getSnapshot()
      auth.set({ status: 'guest' } as AuthState)
      auth.set(principal)
    }
  })
  await act(async () => { rejectSend(Response.json({ error: { code: 'MODEL_CONTEXT_UNAVAILABLE' } }, { status: 422 })) })
  expect(sessionStorage.getItem('physicsos.chat-draft.student.selected')).toBe(signedOut ? null : text)
})

it('closes the mobile drawer and hands focus to its trigger before opening announcements', async () => {
  const handoff = vi.fn(() => [select('[data-agent-sidebar]')?.dataset.mobileOpen, document.activeElement])
  await mount([], { mobile: true, onOpenAnnouncement: handoff })
  const trigger = within(select('[data-agent-mobile-header]')!).getByRole('button', { name: '打开工作区导航' })
  trigger.focus(); await click(trigger)
  const drawer = select('[data-agent-sidebar]')!
  const entry = within(drawer).getByRole('button', { name: '查看公告' })
  expect(entry.title).toBe('查看公告')
  expect(drawer.querySelector('[aria-label="快捷导航"] [data-open-announcement]')?.getAttribute('aria-label')).toBe('查看公告')
  entry.focus(); await click(entry)
  expect(handoff.mock.results[0]?.value).toEqual(['false', trigger])
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
})

it('confirms rewind with a safe keyboard default, keeps the exact route and leaves unsent text intact', async () => {
  history.replaceState(null, '', '/?app=1#/chat/selected?from=project')
  const { model, transport, openSession, delayRewind } = await mount([
    session('selected', '原会话', { seq: 3, rewindEnabled: true }),
  ], { selected: 'selected', events: [
    event(1, 'user.message', { content: '留下的问题' }),
    event(2, 'assistant.message', { content: '留下的回复' }),
    event(3, 'assistant.message', { content: '退出的回复' }),
  ] })
  const action = (id: string) => within(select(`[data-message-id="${id}"]`)!).queryByRole<HTMLButtonElement>('button', { name: '回滚到此处' })
  const requests = () => transport.mock.calls.filter(([path, init]) => String(path).endsWith('/rewind') && init?.method === 'POST')
  const dialog = () => within(select('[role="dialog"]')!)
  expect(action('e1')).toBeTruthy(); expect(action('e3')).toBeNull()
  const trigger = action('e2')!
  await act(async () => { fireEvent.change(composer()!, { target: { value: '还没发送的追问' } }) })
  trigger.focus(); await click(trigger)
  expect(document.activeElement).toBe(dialog().getByRole('button', { name: '取消' }))
  await act(async () => { fireEvent.keyDown(document.activeElement!, { key: 'Escape' }) })
  expect(document.activeElement).toBe(trigger)
  expect(requests()).toHaveLength(0)

  const finish = delayRewind()
  await click(trigger)
  await click(dialog().getByRole('button', { name: '确认回滚' }))
  expect(composer()?.disabled).toBe(true)
  expect(action('e1')?.disabled).toBe(true)
  expect(select('[data-message-id="e3"]')).toBeTruthy()
  expect(requests()).toHaveLength(1)
  expect(JSON.parse(String(requests()[0]?.[1]?.body))).toMatchObject({ eventId: 'e2', expectedSeq: 3, timelineRevision: 0 })
  await act(async () => {
    finish()
    await vi.waitFor(() => {
      expect(model.getSnapshot().views.selected).toMatchObject({ connection: 'live', session: { timelineRevision: 1 } })
      expect(model.getSnapshot().rewindPending.size).toBe(0)
    })
  })
  expect(select('[data-message-id="e3"]')).toBeNull()
  expect(action('e2')).toBeNull()
  expect(composer()?.value).toBe('还没发送的追问')
  expect(composer()?.disabled).toBe(false)
  expect(location.search + location.hash).toBe('?app=1#/chat/selected?from=project')
  expect(openSession).not.toHaveBeenCalled()
})
