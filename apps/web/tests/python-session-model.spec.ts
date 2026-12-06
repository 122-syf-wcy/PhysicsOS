import { describe, expect, it, vi } from 'vitest'
import { PythonSessionModel, UnconfirmedSend } from '../src/agent/python-model.ts'
import { ProductHttpError } from '../src/api/http.ts'
import type { PythonLearningApi, PythonSession, SessionEvent, SessionProblem, ProblemContext, VisualizationJob } from '../src/api/python-learning.ts'

function stubSession(overrides: Partial<PythonSession> = {}): PythonSession {
  return {
    id: 's1',
    title: '新对话',
    seq: 0,
    status: 'active',
    updatedAt: '2026-11-24T00:00:00Z',
    createdAt: '2026-11-24T00:00:00Z',
    archived: false,
    mode: 'tutor',
    isLegacyArchive: false,
    ...overrides,
  }
}

function makeStubApi(overrides: Partial<PythonLearningApi> = {}): PythonLearningApi {
  return {
    me: vi.fn(),
    models: vi.fn(async () => ({
      models: [{ id: 'deepseek-chat', name: 'DeepSeek Chat' }],
      defaultModel: 'deepseek-chat',
    })),
    list: vi.fn(async () => []),
    open: vi.fn(async id => stubSession({ id })),
    create: vi.fn(async () => stubSession()),
    update: vi.fn(async (id, patch) => stubSession({ id, ...patch })),
    selectModel: vi.fn(async (id, model) => stubSession({ id, modelId: model })),
    rewind: vi.fn(),
    remove: vi.fn(async () => {}),
    fork: vi.fn(async id => stubSession({ id: 's-fork', parentSessionId: id, title: '旧会话 · 继续', legacySummary: '旧摘要' })),
    history: vi.fn(async () => []),
    historyBefore: vi.fn(async () => []),
    problems: vi.fn(async () => []), problem: vi.fn(), reviseProblem: vi.fn(),
    follow: vi.fn(async (_id, _after, signal, _receive, connected) => {
      connected()
      await new Promise<void>((_, reject) => {
        signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true })
      })
    }),
    enqueue: vi.fn(async input => ({
      runId: 'run-1',
      sessionId: input.sessionId,
      requestId: input.requestId,
      status: 'queued',
      queued: true,
    })),
    receipt: vi.fn(),
    run: vi.fn(),
    cancel: vi.fn(),
    cancelSession: vi.fn(async () => ({ accepted: true })),
    visualizationJobs: vi.fn(async () => []), visualizationJob: vi.fn(), cancelVisualization: vi.fn(), supplementVisualization: vi.fn(),
    upload: vi.fn(),
    scene: vi.fn(),
    regenerateScene: vi.fn(),
    listDocuments: vi.fn(),
    publishDocument: vi.fn(),
    uploadDocument: vi.fn(),
    withdrawDocument: vi.fn(),
    ...overrides,
  } as unknown as PythonLearningApi
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

describe('PythonSessionModel', () => {
  const job = (patch: Partial<VisualizationJob> = {}): VisualizationJob => ({ id: 'j1', sessionId: 's1', parentRunId: 'r1', title: '演示', revision: 1, status: 'queued', stage: 'queued', message: '已排队', ...patch })
  const ev = (seq: number, eventType: string, runId: string, data: SessionEvent['data']): SessionEvent => ({ sessionId: 's1', eventId: `e${seq}`, at: '2026-11-26T00:00:00Z', seq, eventType, runId, data })

  const problem = (id: string, revision: number): SessionProblem => ({ sessionId: 's1', problemId: id, revision, digest: String(revision).repeat(64), title: '同名题', active: false, sourceRefs: [] })
  const ref = (id: string, revision: number) => ({ problemId: id, revision, digest: String(revision).repeat(64) })

  it('rehydrates the retained branch in place and fences delayed lists, pages, jobs, and streams', async () => {
    const active = stubSession({ seq: 60, title: '留在原会话', rewindEnabled: true, workspaceId: 'p1' })
    const rewound = { ...active, seq: 61, timelineRevision: 1 }
    const retained = ev(11, 'user.message', 'retained-run', { content: '保留的问题' })
    const retired = ev(12, 'assistant.message', 'retained-run', { content: '退出的回复' })
    const reset: SessionEvent = { ...ev(61, 'session.rewound', '', { timelineRevision: 1, retainedSeq: 11 }), runId: null }
    const tail = [retained, retired, ...Array.from({ length: 48 }, (_, i) => ev(13 + i, 'run.cancelled', 'earlier-run', {}))]
    const ack = deferred<PythonSession>(), staleList = deferred<PythonSession[]>(), older = deferred<SessionEvent[]>()
    const staleJobs = deferred<VisualizationJob[]>(), staleProblems = deferred<SessionProblem[]>()
    const api = makeStubApi({ open: vi.fn(async () => active), rewind: vi.fn(() => ack.promise) })
    vi.mocked(api.historyBefore).mockResolvedValueOnce(tail).mockReturnValueOnce(older.promise).mockResolvedValue([retained, reset])
    const model = new PythonSessionModel(api, () => 'rewind-1'); await model.setAccount('student'); await model.open('s1')
    const oldStream = vi.mocked(api.follow).mock.lastCall!
    model.chooseProblem('s1', { problemId: 'old', revision: 1 })
    vi.mocked(api.list).mockReturnValueOnce(staleList.promise)
    vi.mocked(api.problems).mockReturnValueOnce(staleProblems.promise)
    vi.mocked(api.visualizationJobs).mockReturnValueOnce(staleJobs.promise)
    const late = [model.refresh(), model.older('s1'), model.refreshProblems('s1'), model.refreshVisualizationJobs('s1')]
    const target = model.prepareRewind('s1', retained.eventId)
    const request = model.rewind('s1', target)
    expect(api.rewind).toHaveBeenCalledExactlyOnceWith('s1', { requestId: 'rewind-1', expectedSeq: 60, timelineRevision: 0, eventId: retained.eventId }, expect.any(AbortSignal))
    expect(model.getSnapshot().views.s1?.session.messages).toHaveLength(2)
    await expect(model.send('回退期间不要发送')).rejects.toThrow('回退')
    vi.mocked(api.open).mockResolvedValue(rewound)
    ack.resolve(rewound); await request
    expect(oldStream[2].aborted).toBe(true)
    oldStream[3](retired); model.acceptEvent(retired); model.acceptEvent(reset)
    model.acceptDelta({ type: 'delta', sessionId: 's1', runId: 'retained-run', revision: 1, content: '过期片段' })
    staleList.resolve([active]); older.resolve([ev(10, 'assistant.message', 'old', { content: '迟到历史' })])
    staleProblems.resolve([problem('old', 2)]); staleJobs.resolve([job({ status: 'ready', versionId: 'retired' })]); await Promise.all(late)
    expect(model.getSnapshot()).toMatchObject({ selected: 's1', sessions: [{ id: 's1', seq: 61, title: active.title, workspaceId: 'p1', timelineRevision: 1 }] })
    const view = model.getSnapshot().views.s1!
    expect(view.session).toMatchObject({ seq: 61, status: 'idle', timelineRevision: 1, messages: [{ id: retained.eventId, content: '保留的问题' }] })
    expect(view.session.live).toBeUndefined(); expect(view.problemChoice).toBeUndefined()
    expect(view.problems).toEqual([]); expect(view.visualizationJobs).toEqual([]); expect(view.historyHasMore).toBe(false)
    expect(api.follow).toHaveBeenLastCalledWith('s1', 61, expect.anything(), expect.anything(), expect.anything(), expect.anything())
    await model.send('继续新时间线')
    expect(api.enqueue).toHaveBeenCalledWith(expect.objectContaining({ timelineRevision: 1 }), expect.anything())
    model.dispose()
  })

  it('accepts a remote reset during enqueue and never treats the old admission as confirmation', async () => {
    const first = ev(1, 'user.message', 'r1', { content: '原题' }), second = ev(2, 'assistant.message', 'r1', { content: '旧答案' })
    const active = stubSession({ seq: 2, rewindEnabled: true })
    const ack = deferred<Awaited<ReturnType<PythonLearningApi['enqueue']>>>()
    const api = makeStubApi({ open: vi.fn(async () => active), history: vi.fn(async () => [first, second]), enqueue: vi.fn(() => ack.promise) })
    const model = new PythonSessionModel(api, () => 'new-draft'); await model.setAccount('student'); await model.open('s1')
    const follow = vi.mocked(api.follow).mock.lastCall!
    const send = model.send('保留正在发送的文字').catch(reason => reason)
    await vi.waitFor(() => expect(api.enqueue).toHaveBeenCalledTimes(1))
    const reset: SessionEvent = { ...ev(3, 'session.rewound', '', { timelineRevision: 1, retainedSeq: 1 }), runId: null }
    vi.mocked(api.open).mockResolvedValue({ ...active, seq: 3, timelineRevision: 1 })
    vi.mocked(api.historyBefore).mockResolvedValue([first, reset])
    follow[3](reset); follow[3](reset)
    await vi.waitFor(() => expect(model.getSnapshot().views.s1?.connection).toBe('live'))
    ack.resolve({ requestId: 'new-draft', sessionId: 's1', runId: 'old-admission', queued: true, status: 'queued' })
    expect(await send).toMatchObject({ code: 'SESSION_TIMELINE_CHANGED' })
    expect(api.open).toHaveBeenCalledTimes(2)
    expect(api.receipt).not.toHaveBeenCalled()
    expect(model.getSnapshot().views.s1?.pending).toEqual([])
    expect(model.getSnapshot().views.s1?.session.messages).toMatchObject([{ id: first.eventId }])
    model.dispose()
  })

  it('posts without waiting for SSE and confirms once from the matching committed message', async () => {
    const ack = deferred<Awaited<ReturnType<PythonLearningApi['enqueue']>>>()
    const api = makeStubApi({
      follow: vi.fn(async (_id, _after, signal) => { await new Promise<void>(done => signal.addEventListener('abort', () => done(), { once: true })) }),
      enqueue: vi.fn(() => ack.promise),
    })
    const model = new PythonSessionModel(api, () => 'admit-1')
    await model.setAccount('student'); await model.open('s1')
    expect(model.getSnapshot().views.s1?.connection).toBe('connecting')
    model.chooseProblem('s1', { new: true })
    const send = model.send('先确认发送')
    expect(api.enqueue).toHaveBeenCalledTimes(1)
    const signal = vi.mocked(api.enqueue).mock.lastCall![1]
    model.acceptEvent(ev(1, 'user.message', 'different-run', { request_id: 'other-tab', content: '另一条' }))
    expect(signal.aborted).toBe(false)
    model.acceptEvent(ev(2, 'user.message', 'run-1', { request_id: 'admit-1', content: '先确认发送' }))
    await send
    expect(signal.aborted).toBe(true)
    expect(model.getSnapshot().views.s1).toMatchObject({ pending: [], session: { messages: [{ content: '另一条' }, { content: '先确认发送' }] } })
    expect(model.getSnapshot().views.s1?.problemChoice).toBeUndefined()
    ack.resolve({ runId: 'run-1', sessionId: 's1', requestId: 'admit-1', status: 'queued', queued: true })
    expect(api.receipt).not.toHaveBeenCalled()
    model.dispose()
  })

  it('keeps an ambiguous send recoverable and reuses its request ID and exact payload', async () => {
    const api = makeStubApi()
    vi.mocked(api.enqueue).mockRejectedValueOnce(new TypeError('offline'))
    vi.mocked(api.receipt).mockRejectedValue(new ProductHttpError(404, 'NOT_FOUND', 'not seen yet'))
    const model = new PythonSessionModel(api, () => 'admit-2')
    await model.setAccount('student'); await model.open('s1')
    model.chooseProblem('s1', { new: true })
    await expect(model.send('保留原请求', [], false, { reasoningEffort: 'low', memoryMode: 'off' })).rejects.toBeInstanceOf(UnconfirmedSend)
    expect(model.getSnapshot().views.s1?.pending).toEqual([{ requestId: 'admit-2', content: '保留原请求', uncertain: true }])
    await expect(model.send('不要创建新请求')).rejects.toThrow('请先确认')
    model.chooseProblem('s1', { problemId: 'new-choice', revision: 1 })
    model.setSearchEnabled(!model.getSearchEnabled())
    await model.retryPendingSend('s1', 'admit-2')
    expect(api.enqueue).toHaveBeenCalledTimes(2)
    const calls = vi.mocked(api.enqueue).mock.calls
    expect(calls[1]![0]).toEqual(calls[0]![0])
    expect(model.getSnapshot().views.s1?.problemChoice).toEqual({ problemId: 'new-choice', revision: 1 })
    model.acceptEvent(ev(1, 'user.message', 'run-1', { request_id: 'admit-2', content: '保留原请求' }))
    expect(model.getSnapshot().views.s1?.pending).toEqual([])
    model.dispose()
  })

  it('confirms a terminal receipt without waiting for the replay read', async () => {
    const replay = deferred<PythonSession>()
    const api = makeStubApi({
      enqueue: vi.fn(async () => { throw new TypeError('lost response') }),
      receipt: vi.fn(async () => ({ runId: 'run-1', sessionId: 's1', requestId: 'admit-3', status: 'completed' as const, queued: false })),
    })
    const model = new PythonSessionModel(api, () => 'admit-3')
    await model.setAccount('student'); await model.open('s1')
    vi.mocked(api.open).mockReturnValueOnce(replay.promise)
    await model.send('历史在后台补读')
    expect(api.open).toHaveBeenCalledTimes(2)
    expect(model.getSnapshot().views.s1?.pending[0]?.uncertain).toBeUndefined()
    model.dispose()
    replay.resolve(stubSession())
  })

  it('does not select or send to a late new chat after navigation', async () => {
    const created = deferred<PythonSession>()
    const api = makeStubApi({ create: vi.fn(() => created.promise) })
    const model = new PythonSessionModel(api)
    await model.setAccount('student')
    const send = model.send('留在原空白草稿').catch(reason => reason)
    await model.open('another-session')
    created.resolve(stubSession())
    expect(await send).toMatchObject({ message: expect.stringContaining('页面已切换') })
    expect(model.getSnapshot().selected).toBe('another-session')
    expect(model.getSnapshot().sessions.some(session => session.id === 's1')).toBe(true)
    expect(api.enqueue).not.toHaveBeenCalled()
    model.dispose()
  })

  it('displays only the fixed committed verification status for an active run', async () => {
    const model = new PythonSessionModel(makeStubApi())
    await model.setAccount('student'); await model.open('s1')
    model.acceptEvent(ev(1, 'user.message', 'r1', { content: '斜面' }))
    model.acceptEvent(ev(2, 'run.progress', 'r1', { stage: 'solving', statusText: '草稿数值' }))
    expect(model.getSnapshot().views.s1?.checking).toBeUndefined()
    model.acceptEvent(ev(3, 'run.progress', 'r1', { stage: 'solving', statusText: '正在核验' }))
    expect(model.getSnapshot().views.s1?.checking?.runId).toBe('r1')
    model.acceptEvent(ev(4, 'assistant.message', 'r1', { content: '已核验' }))
    expect(model.getSnapshot().views.s1?.checking).toBeUndefined()
    model.dispose()
  })

  it('replays exact per-run editions: an earlier list or late v1 answer cannot undo a revision or touch a namesake', async () => {
    const early = ev(1, 'user.message', 'r1', { content: '原题', problemRef: ref('p1', 1) })
    const answer = ev(2, 'assistant.message', 'r1', { content: '旧解' })
    const revisionEvent = ev(4, 'problem.revised', 'edit', { problemRef: ref('p1', 2), previousRevision: 1 })
    let finish!: (p: SessionProblem[]) => void
    const api = makeStubApi({ history: vi.fn(async () => [early]), problems: vi.fn(async () => [problem('p1', 1), problem('p2', 1)]) })
    const agent = new PythonSessionModel(api); await agent.setAccount('teacher'); await agent.open('s1')
    vi.mocked(api.problems).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const oldRead = agent.refreshProblems('s1')
    agent.acceptEvent(revisionEvent); agent.acceptEvent(answer); agent.acceptEvent(revisionEvent)
    agent.acceptEvent(ev(3, 'physics.question.result', 'r2', { problemRef: ref('p2', 1), solution: { summary: '另一同名题' } }))
    finish([problem('p1', 1)]); await oldRead
    const messages = agent.getSnapshot().views.s1!.session.messages
    expect(messages.map(m => [m.content, m.problemRef?.problemId, m.problemRef?.revision, m.problemStatus])).toEqual([
      ['原题', 'p1', 1, 'stale'], ['旧解', 'p1', 1, 'stale'], ['另一同名题', 'p2', 1, undefined],
    ])
    agent.acceptEvent(ev(5, 'assistant.message', 'r3', { content: '聊天' }))
    expect(agent.getSnapshot().views.s1?.session.messages.at(-1)).not.toHaveProperty('problemRef')
    vi.mocked(api.history).mockResolvedValue([answer, early, revisionEvent]); await agent.open('s1')
    expect(agent.getSnapshot().views.s1?.session.messages.find(m => m.id === 'e2')).toMatchObject({ problemRef: ref('p1', 1), problemStatus: 'stale' })
    agent.dispose()
  })

  it('keeps selection for only one intended turn; recalculation pins the current ID/revision without consuming other drafts', async () => {
    const p = problem('p1', 2), api = makeStubApi({ problems: vi.fn(async () => [p, problem('p2', 1)]), problem: vi.fn(async () => ({ ...p } as ProblemContext)) })
    vi.mocked(api.models).mockResolvedValue({
      defaultModel: 'deepseek-chat', models: [{ id: 'deepseek-chat', name: 'Chat', contextWindowTokens: 65_536 }],
    })
    const agent = new PythonSessionModel(api); await agent.setAccount('teacher'); await agent.open('s1')
    agent.chooseProblem('s1', { problemId: 'p2', revision: 1 }); await agent.recalculateProblem('s1', 'p1', { contextModelId: 'deepseek-chat', contextWindowTokens: 32_768 })
    expect(vi.mocked(api.enqueue).mock.calls[0]?.[0]).toMatchObject({ modelId: 'deepseek-chat', contextWindowTokens: 32_768, problemRef: { problemId: 'p1', revision: 2 } }); expect(vi.mocked(api.enqueue).mock.calls[0]?.[0]).not.toHaveProperty('attachments')
    expect(agent.getSnapshot().views.s1?.problemChoice).toEqual({ problemId: 'p2', revision: 1 })
    await agent.send('求加速度'); await agent.send('你好'); agent.chooseProblem('s1', { new: true }); await agent.send('一道新题')
    expect(vi.mocked(api.enqueue).mock.calls.slice(1).map(([i]) => i.problemRef)).toEqual([{ problemId: 'p2', revision: 1 }, undefined, { new: true }])
    agent.chooseProblem('s1', { problemId: 'p1', revision: 1 }); vi.mocked(api.enqueue).mockRejectedValueOnce(new ProductHttpError(409, 'PROBLEM_REVISION_CONFLICT', '请刷新原题'))
    await expect(agent.send('再算')).rejects.toMatchObject({ status: 409 }); expect(api.receipt).not.toHaveBeenCalled()
    expect(agent.getSnapshot().views.s1?.problemChoice).toEqual({ problemId: 'p1', revision: 1 }); agent.dispose()
  })

  it('fails closed until the problem snapshot arrives, and keeps replay supersession sticky on duplicate and older history', async () => {
    let list!: (v: SessionProblem[]) => void
    const api = makeStubApi({ problems: vi.fn(async () => [problem('p1', 1)]) })
    vi.mocked(api.problems).mockImplementationOnce(() => new Promise<SessionProblem[]>(r => { list = r }))
    const agent = new PythonSessionModel(api); await agent.setAccount('teacher'); await agent.create()
    const answer = ev(1, 'assistant.message', 'r1', { content: '版本未同步', problemRef: ref('p1', 1), superseded: false })
    agent.acceptEvent(answer); expect(agent.getSnapshot().views.s1?.session.messages[0]?.problemStatus).toBe('checking')
    list([problem('p1', 1)]); await vi.waitFor(() => expect(agent.getSnapshot().views.s1?.problemsReady).toBe(true))
    expect(agent.getSnapshot().views.s1?.session.messages[0]?.problemStatus).toBeUndefined()
    agent.acceptEvent({ ...answer, data: { ...answer.data, superseded: true } }); agent.acceptEvent(answer)
    vi.mocked(api.history).mockResolvedValueOnce([answer]); await agent.open('s1')
    expect(agent.getSnapshot().views.s1?.session.messages).toMatchObject([{ content: '版本未同步', problemStatus: 'stale' }]); agent.dispose()
  })

  it('discards late list, detail, PATCH and SSE on account change even for the same session ID', async () => {
    let list!: (v: SessionProblem[]) => void, detail!: (v: ProblemContext) => void, patch!: (v: ProblemContext) => void
    const api = makeStubApi({ problem: vi.fn(() => new Promise<ProblemContext>(r => { detail = r })), reviseProblem: vi.fn(() => new Promise<ProblemContext>(r => { patch = r })) })
    const agent = new PythonSessionModel(api); await agent.setAccount('teacher'); await agent.open('s1')
    const oldStream = vi.mocked(api.follow).mock.calls[0]![3]
    agent.chooseProblem('s1', { problemId: 'secret', revision: 1 }); vi.mocked(api.problems).mockImplementationOnce(() => new Promise<SessionProblem[]>(r => { list = r }))
    const oldList = agent.refreshProblems('s1'), oldDetail = agent.loadProblem('s1', 'secret').catch(e => e.name), oldPatch = agent.correctProblem('s1', 'secret', { expectedRevision: 1, correction: 'secret' }).catch(e => e.message)
    await agent.setAccount('different-school'); await agent.open('s1'); const old = problem('secret', 2)
    list([old]); detail(old as ProblemContext); patch(old as ProblemContext); oldStream(ev(1, 'problem.revised', 'r', { problemRef: ref('secret', 2) }))
    await oldList; expect(await oldDetail).toBe('AbortError'); expect(await oldPatch).toContain('切换')
    const view = agent.getSnapshot().views.s1!
    expect(view.problems).toEqual([]); expect(view.problemChoice).toBeUndefined(); expect(view.problemHeads.size).toBe(0); expect(view.events).toEqual([]); agent.dispose()
  })

  it('folds each job once and keeps a follow-up streaming during old job events and assistant delivery', async () => {
    let finish!: (jobs: VisualizationJob[]) => void
    const api = makeStubApi({ visualizationJobs: vi.fn(() => new Promise<VisualizationJob[]>(resolve => { finish = resolve })) })
    const model = new PythonSessionModel(api)
    await model.setAccount('teacher'); await model.create()
    const pending = model.refreshVisualizationJobs('s1')
    model.acceptEvent(ev(1, 'user.message', 'r1', { content: '生成演示' }))
    model.acceptEvent(ev(2, 'visualization.job', 'r1', { job: job() }))
    model.acceptEvent(ev(3, 'assistant.message', 'r1', { content: '已经派单', jobId: 'j1' }))
    expect(model.getSnapshot().views.s1?.session.status).toBe('idle')
    model.acceptEvent(ev(4, 'user.message', 'r2', { content: '继续追问' }))
    model.acceptDelta({ type: 'delta', sessionId: 's1', runId: 'r2', revision: 1, content: '正在回答' })
    const ready = ev(5, 'visualization.job', 'r1', { job: job({ status: 'ready', versionId: 'v1' }) })
    model.acceptEvent(ready); model.acceptEvent(ready)
    model.acceptEvent(ev(6, 'assistant.message', 'vpresent_j1', { content: '演示就绪', visualizationJobId: 'j1', parentRunId: 'r1', versionId: 'v1' }))
    model.acceptEvent(ev(7, 'visualization.job', 'r2', { job: job({ id: 'j2', parentRunId: 'r2' }) }))
    model.acceptEvent(ev(8, 'visualization.job', 'r1', { job: job({ id: 'not-ours', sessionId: 's2' }) }))
    finish([job({ eventSeq: 2 })]); await pending
    const view = model.getSnapshot().views.s1!
    expect(view.visualizationJobs.map(j => [j.id, j.status, j.parentRunId])).toEqual([['j1', 'ready', 'r1'], ['j2', 'queued', 'r2']])
    expect(view.session.messages.map(m => [m.id, m.runId])).toEqual([['e1', 'r1'], ['e3', 'r1'], ['e4', 'r2'], ['e6', 'vpresent_j1']])
    expect(view.session.messages[3]?.visualizationJobId).toBe('j1'); expect(view.session.live?.content).toBe('正在回答')
    model.acceptEvent(ev(9, 'assistant.message', 'r2', { content: '答案' }))
    expect(model.getSnapshot().views.s1?.session.status).toBe('idle'); expect(model.getSnapshot().views.s1?.session.live).toBeUndefined()
    model.dispose()
  })

  it('hydrates jobs outside the first history window and reattaches them when the parent page arrives', async () => {
    const history = Array.from({ length: 80 }, (_, i) => ev(i + 1, 'run.cancelled', 'old', {}))
    history[0] = ev(1, 'user.message', 'r1', { content: '原问题' }); history[1] = ev(2, 'visualization.job', 'r1', { job: job() })
    history[2] = ev(3, 'assistant.message', 'r1', { content: '派单回执' })
    const api = makeStubApi({ open: vi.fn(async () => stubSession({ seq: 80 })), historyBefore: vi.fn(async (_id, before) => history.filter(e => e.seq < before).slice(-50)),
      visualizationJobs: vi.fn(async () => [job({ status: 'ready', eventSeq: 27, versionId: 'v1' })]) })
    const model = new PythonSessionModel(api); await model.setAccount('teacher'); await model.open('s1')
    expect(model.getSnapshot().views.s1).toMatchObject({ historyBefore: 31, historyHasMore: true, visualizationJobs: [{ id: 'j1', status: 'ready' }] })
    expect(api.follow).toHaveBeenCalledWith('s1', 80, expect.anything(), expect.anything(), expect.anything(), expect.anything())
    await model.older('s1')
    expect(model.getSnapshot().views.s1).toMatchObject({ historyHasMore: false, visualizationJobs: [{ id: 'j1', status: 'ready' }] })
    expect(model.getSnapshot().views.s1?.session.messages[0]?.runId).toBe('r1'); expect(api.visualizationJobs).toHaveBeenCalledTimes(1)
    model.dispose()
  })

  it('does not read or mutate jobs as a viewer, or revive an old account snapshot', async () => {
    let finish!: (jobs: VisualizationJob[]) => void, author = true
    const api = makeStubApi({ visualizationJobs: vi.fn(() => new Promise<VisualizationJob[]>(resolve => { finish = resolve })) })
    const model = new PythonSessionModel(api, undefined, () => author)
    await model.setAccount('teacher'); await model.create()
    const late = model.refreshVisualizationJobs('s1'); author = false; await model.setAccount('viewer'); await model.open('s1')
    finish([job()]); await late; model.acceptEvent(ev(1, 'visualization.job', 'r1', { job: job() }))
    expect(model.getSnapshot().views.s1?.visualizationJobs).toEqual([]); expect(api.visualizationJobs).toHaveBeenCalledTimes(1)
    await expect(model.updateVisualization(job(), 'cancel')).rejects.toMatchObject({ status: 404 }); expect(api.cancelVisualization).not.toHaveBeenCalled()
    model.dispose()
  })
  it('folds transient token deltas into live reply and replaces with durable assistant.message', async () => {
    const api = makeStubApi()
    const model = new PythonSessionModel(api, () => 'req-1')
    await model.setAccount('school-a|u1')
    await model.create({ title: '牛顿第二定律' })

    model.acceptEvent({
      sessionId: 's1',
      seq: 1,
      eventId: 'e1',
      runId: 'run-1',
      eventType: 'user.message',
      at: '2026-11-24T00:00:01Z',
      data: { request_id: 'req-1', content: '什么是 F=ma？' },
    })
    model.acceptDelta({ type: 'delta', sessionId: 's1', runId: 'run-1', revision: 1, content: '牛顿第二定律：' })
    model.acceptDelta({ type: 'delta', sessionId: 's1', runId: 'run-1', revision: 2, content: '$F=ma$' })

    const liveView = model.getSnapshot().views['s1']!
    expect(liveView.session.status).toBe('running')
    expect(liveView.session.live?.content).toBe('牛顿第二定律：$F=ma$')

    model.acceptEvent({
      sessionId: 's1',
      seq: 2,
      eventId: 'e2',
      runId: 'run-1',
      eventType: 'assistant.message',
      at: '2026-11-24T00:00:02Z',
      data: {
        content: '牛顿第二定律：$F=ma$',
        evidenceStatus: 'supported',
        citationEvidence: { status: 'supported', claimedChunkIds: ['kc_1'], retrievedCount: 1, claimCount: 1, supportedClaimCount: 1 },
        citations: [{
          documentId: 'kd_1', documentRevision: 1, chunkId: 'kc_1',
          contentSha256: 'a'.repeat(64), anchor: 'section:0', quote: 'F=ma',
        }],
        webCitations: [{ kind: 'web', url: 'https://physics.nist.gov', title: 'NIST', snippet: 'SI' }],
      },
    })

    const doneView = model.getSnapshot().views['s1']!
    expect(doneView.session.status).toBe('idle')
    expect(doneView.session.live).toBeUndefined()
    expect(doneView.session.messages).toHaveLength(2)
    expect(doneView.session.messages[1]?.citations).toHaveLength(1)
    expect(doneView.session.messages[1]?.webCitations).toHaveLength(1)
    model.dispose()
  })

  it('restores the matching plan from progress, keeps the committed outcome, and refuses stale activity', async () => {
    const plan = [{ id: 'search', title: '查找惯性的公开资料', status: 'in_progress' },
      { id: 'reply', title: '整理检索结果', status: 'pending' }] as const
    const delta = { type: 'delta', sessionId: 's1', runId: 'research', revision: 1 } as const
    const running = [ev(1, 'user.message', 'research', { content: '请搜索惯性的教学资料' }),
      ev(2, 'run.progress', 'research', { stage: 'searching', statusText: '正在查找公开资料', plan })]
    const model = new PythonSessionModel(makeStubApi({ history: vi.fn(async () => running) }))
    await model.setAccount('teacher'); await model.open('s1')
    const view = () => model.getSnapshot().views.s1!
    expect(view().planProgress).toMatchObject({ runId: 'research', plan, steps: [{ stage: 'searching', text: '正在查找公开资料' }] })
    model.acceptDelta({ ...delta, stage: 'connecting' })
    expect(view().session.live?.plan).toBeUndefined()
    const settled = [{ ...plan[0], status: 'failed' }, { ...plan[1], status: 'done' }]
    model.acceptEvent(ev(3, 'assistant.message', 'research', { content: '未找到可用资料', plan: settled }))
    expect(view().planProgress).toBeUndefined()
    expect(view().session.live).toBeUndefined()
    expect(view().session.messages.at(-1)?.plan).toEqual(settled)
    model.acceptDelta({ ...delta, revision: 2, plan })
    expect(view().session.live).toBeUndefined()

    model.acceptEvent(ev(4, 'user.message', 'lab', { content: '打开单摆实验' }))
    const lab = [{ id: 'lab', title: '匹配单摆实验', status: 'in_progress' }] as const
    model.acceptDelta({ ...delta, runId: 'lab', plan: lab })
    expect(view().session.live?.plan).toEqual(lab)
    model.acceptEvent(ev(5, 'run.cancelled', 'lab', {}))
    model.acceptDelta({ ...delta, runId: 'lab', revision: 2, plan: lab })
    expect(view().session.live).toBeUndefined()
    model.dispose()
  })

  it('B: an idle run and PASS-looking output are not evidence for a scalar, even on replay', async () => {
    const claim = { status: 'verified', key: 'acceleration', label: '加速度', symbol: 'a', claimedValue: '3', claimedUnit: 'm/s²',
      expectedValue: '3', expectedUnit: 'm/s^2', source: 'physics_solve_question', sceneId: 'q1', sceneRevision: 1,
      engineId: 'engine-mechanics', engineVersion: '1.0.0', verifierId: 'physics-verifier', verificationLevel: 'RULE_VERIFIED', checkIds: ['newton-second-law'] }
    const verified = { status: 'verified', passed: true, claims: [claim], note: '本题回执', warnings: [] }
    const negative = [undefined, null, true, {}, { passed: true, note: 'Critic 审校通过' }, { ...verified, claims: [] },
      { ...verified, status: 'future' }, { ...verified, passed: false }, { ...verified, passed: 'true' },
      { ...verified, claims: [claim, null] }, { ...verified, claims: [{ ...claim, checkIds: [] }] },
      { ...verified, claims: [{ ...claim, sceneRevision: -1 }] }, { ...verified, claims: [{ ...claim, source: 'physics_critic' }] },
      { ...verified, claims: [{ ...claim, verificationLevel: 'ENGINE_COMPUTED' }] }, { ...verified, warnings: null },
      { ...verified, claims: [{ ...claim, expectedValue: 'PASS' }] }, { ...verified, claims: [{ ...claim, verifierId: 'physics_critic' }] }]
    const conflict = { ...verified, status: 'conflict', passed: false, claims: [{ ...claim, status: 'conflict', claimedValue: '12' }],
      note: '本题数值有冲突', warnings: ['6 N / 2 kg 与 12 m/s² 不符'] }
    const events = [...negative, verified, conflict].map((verification, i) => ev(i + 1, 'assistant.message', `run-${i}`, {
      content: 'Critic: PASS', verification, evidenceStatus: 'supported', toolTrace: [{ name: 'check', status: 'done', detail: 'PASS' }],
      subagents: [{ role: 'physics_critic', status: 'done', summary: 'PASS' }],
    }))
    const model = new PythonSessionModel(makeStubApi({ history: vi.fn(async () => events) }))
    await model.setAccount('student'); await model.open('s1')
    const { status, messages } = model.getSnapshot().views.s1!.session
    expect(status).toBe('idle')
    for (const message of messages.slice(0, negative.length)) expect(message).toMatchObject({ content: 'Critic: PASS', verification: { status: 'unverified', passed: false } })
    expect(messages.at(-2)?.verification).toEqual(verified)
    expect(messages.at(-1)?.verification).toEqual(conflict)
    model.dispose()
  })

  it('preserves scientific notation and dimensionless units on an explicitly checked claim', async () => {
    const model = new PythonSessionModel(makeStubApi()); await model.setAccount('student'); await model.create()
    const claim = { status: 'verified', key: 'ratio', label: '', symbol: 'r', claimedValue: '3 × 10^-2', claimedUnit: '', expectedValue: '0.03', expectedUnit: '1',
      source: 'physics_solve_question', sceneId: 'q1', sceneRevision: 0, engineId: 'engine-optics', engineVersion: '1.0', verifierId: 'engine-optics:verifier',
      verificationLevel: 'NUMERIC_VERIFIED', checkIds: ['ratio-check'] }
    model.acceptEvent(ev(1, 'assistant.message', 'r1', { content: '比值为 0.03。', verification: { status: 'verified', passed: true, claims: [claim], note: '', warnings: [] } }))
    expect(model.getSnapshot().views.s1?.session.messages[0]?.verification).toMatchObject({ status: 'verified', claims: [claim] })
    model.dispose()
  })

  it('E: a retrieved optics source or a legacy supported flag cannot support a mechanics claim', async () => {
    const source = { documentId: 'optics', documentRevision: 1, chunkId: 'lens', anchor: 'p1', contentSha256: 'a'.repeat(64), quote: '凸透镜使平行光会聚。' }
    const partial = { status: 'partial', claimedChunkIds: ['lens'], retrievedCount: 1, claimCount: 2, supportedClaimCount: 1,
      supportedClaims: [{ claimIndex: 2, chunkIds: ['lens'] }] }
    const model = new PythonSessionModel(makeStubApi()); await model.setAccount('student'); await model.create()
    const variants = [undefined, { ...partial, status: 'unverified' }, { ...partial, claimedChunkIds: ['not-authorized'] },
      { ...partial, supportedClaimCount: 3 }, { ...partial, supportedClaims: [{ claimIndex: 3, chunkIds: ['lens'] }] }, partial]
    for (const [i, citationEvidence] of variants.entries()) model.acceptEvent(ev(i + 1, 'assistant.message', `r-${i}`, {
      content: '合力等于质量与加速度的乘积。凸透镜使平行光会聚。', final_kind: 'partial', citations: [source],
      evidenceStatus: 'supported', citationEvidence, verification: { passed: true },
    }))
    const messages = model.getSnapshot().views.s1!.session.messages
    for (const message of messages.slice(0, -1)) {
      expect(message.citations).toBeUndefined(); expect(message.citationEvidence?.status).toBe('unverified')
    }
    expect(messages.at(-1)?.citations).toMatchObject([source]); expect(messages.at(-1)?.citationEvidence).toEqual(partial)
    expect(messages.every(message => message.verification?.status === 'unverified')).toBe(true)
    model.dispose()
  })

  it('replaces running tool and subagent entries with terminal failures and retains explicit unknown on replay', async () => {
    const model = new PythonSessionModel(makeStubApi()); await model.setAccount('student'); await model.create()
    model.acceptEvent(ev(1, 'user.message', 'r1', { content: '核对' }))
    const base = { type: 'delta', sessionId: 's1', runId: 'r1' } as const
    const tool = { name: 'delegate', label: '调用', detail: '审校服务无响应' }, sub = { role: 'critic', task: '核对' }
    model.acceptDelta({ ...base, revision: 1, tool: { ...tool, status: 'running' }, subagent: { ...sub, status: 'running' } })
    model.acceptDelta({ ...base, revision: 2, tool: { ...tool, status: 'failed' }, subagent: { ...sub, status: 'timeout', summary: '审校超时' } })
    expect(model.getSnapshot().views.s1?.session.live).toMatchObject({ tools: [{ ...tool, status: 'failed' }], subagents: [{ ...sub, status: 'timeout' }] })
    model.acceptEvent(ev(2, 'assistant.message', 'r1', { content: '其他步骤结束。', toolTrace: [{ ...tool, status: 'failed' }, { name: 'legacy' }],
      subagents: [{ ...sub, status: 'unavailable' }] }))
    expect(model.getSnapshot().views.s1?.session.messages.at(-1)).toMatchObject({ toolTrace: [{ ...tool, status: 'failed' }, { status: 'unknown' }],
      subagents: [{ status: 'unavailable' }], verification: { status: 'unverified' } })
    model.dispose()
  })

  it('ignores superseded model catalog responses even if the transport resolves after abort', async () => {
    const api = makeStubApi()
    const model = new PythonSessionModel(api)
    await model.setAccount('student')
    const stale = deferred<Awaited<ReturnType<PythonLearningApi['models']>>>()
    vi.mocked(api.models).mockReturnValueOnce(stale.promise).mockResolvedValueOnce({
      defaultModel: 'deepseek-chat', models: [{ id: 'deepseek-chat', name: 'Chat', contextWindowTokens: 65_536 }],
    })
    const refresh = model.refreshModels()
    const signal = vi.mocked(api.models).mock.calls.at(-1)?.[0]
    await model.refreshModels()
    expect(signal?.aborted).toBe(true)
    stale.resolve({ defaultModel: 'deepseek-chat', models: [{ id: 'deepseek-chat', name: 'Chat', contextWindowTokens: 262_144 }] })
    await refresh
    expect(model.getSnapshot()).toMatchObject({ modelsReady: true, models: [{ contextWindowTokens: 65_536 }] })
    model.dispose()
  })

  it('omits automatic window overrides and binds an explicit window to the displayed default alias', async () => {
    const api = makeStubApi()
    vi.mocked(api.models).mockResolvedValue({
      defaultModel: 'deepseek-chat', models: [{ id: 'deepseek-chat', name: 'Chat', contextWindowTokens: 196_608 }],
    })
    const model = new PythonSessionModel(api)
    await model.setAccount('student'); await model.create()
    await model.send('自动窗口')
    const automatic = vi.mocked(api.enqueue).mock.lastCall?.[0]
    expect(automatic).not.toHaveProperty('contextWindowTokens')
    expect(automatic).not.toHaveProperty('modelId')
    await model.send('手动窗口', [], false, { contextWindowTokens: 32_768, contextModelId: 'deepseek-chat' })
    const explicit = vi.mocked(api.enqueue).mock.lastCall?.[0]
    expect(explicit).toMatchObject({ modelId: 'deepseek-chat', contextWindowTokens: 32_768 })
    expect(explicit).not.toHaveProperty('contextModelId')
    model.dispose()
  })

  it('rejects a stale explicit window without sending again or keeping a phantom pending turn', async () => {
    const api = makeStubApi()
    vi.mocked(api.models).mockResolvedValueOnce({
      defaultModel: 'deepseek-chat', models: [{ id: 'deepseek-chat', name: 'Chat', contextWindowTokens: 196_608 }],
    }).mockResolvedValueOnce({ defaultModel: 'deepseek-chat', models: [{ id: 'deepseek-chat', name: 'Chat' }] })
    const model = new PythonSessionModel(api)
    await model.setAccount('student'); await model.create()
    const selection = { contextWindowTokens: 32_768, contextModelId: 'deepseek-chat' }
    vi.mocked(api.enqueue).mockRejectedValueOnce(new ProductHttpError(422, 'MODEL_CONTEXT_UNAVAILABLE', '容量已清空'))
    await expect(model.send('保留原稿', [], false, selection)).rejects.toMatchObject({ code: 'MODEL_CONTEXT_UNAVAILABLE' })
    await expect(model.send('仍是原稿', [], false, selection)).rejects.toMatchObject({ code: 'MODEL_CONTEXT_UNAVAILABLE' })
    expect(api.models).toHaveBeenCalledTimes(3)
    expect(api.enqueue).toHaveBeenCalledTimes(1)
    expect(api.receipt).not.toHaveBeenCalled()
    expect(model.getSnapshot().views.s1?.pending).toEqual([])
    model.dispose()
  })

  it('confirms a trimmed title and preserves it through an older session refresh', async () => {
    const current = stubSession({ workspaceId: 'project-1' })
    const api = makeStubApi({ list: vi.fn(async () => [current]), open: vi.fn(async () => current) })
    const model = new PythonSessionModel(api)
    await model.setAccount('student'); await model.open('s1')
    const patch = deferred<PythonSession>(), list = deferred<PythonSession[]>()
    vi.mocked(api.update).mockReturnValueOnce(patch.promise)
    vi.mocked(api.list).mockReturnValueOnce(list.promise)
    const refresh = model.refresh(), rename = model.update('s1', { title: '  单摆周期  ' })
    expect(model.getSnapshot().renamePending.has('s1')).toBe(true)
    expect(model.getSnapshot().views.s1?.session.title).toBe(current.title)
    await expect(model.update('s1', { archived: true })).rejects.toThrow('正在保存')
    expect(api.update).toHaveBeenCalledExactlyOnceWith('s1', { title: '单摆周期' }, expect.any(AbortSignal))
    patch.resolve({ ...current, title: '单摆周期' }); await rename
    list.resolve([current]); await refresh
    expect(model.getSnapshot()).toMatchObject({ selected: 's1', sessions: [{ title: '单摆周期', workspaceId: 'project-1', archived: false }] })
    expect(model.getSnapshot().views.s1?.session.title).toBe('单摆周期')
    expect(model.getSnapshot().renamePending.size).toBe(0)
    model.dispose()
  })

  it('keeps a newer model and a completed run when a title PATCH returns an older snapshot', async () => {
    const current = stubSession({ modelId: 'model-a' })
    const api = makeStubApi({ open: vi.fn(async () => current) })
    const model = new PythonSessionModel(api)
    await model.setAccount('student'); await model.open('s1')
    model.acceptEvent(ev(1, 'user.message', 'run-1', { content: '单摆' }))
    const patch = deferred<PythonSession>()
    vi.mocked(api.update).mockReturnValueOnce(patch.promise)
    const rename = model.update('s1', { title: '新标题' })
    vi.mocked(api.selectModel).mockResolvedValueOnce({ ...current, modelId: 'model-b', updatedAt: '2026-11-27T00:00:00Z' })
    await model.selectModel('model-b')
    model.acceptEvent(ev(2, 'assistant.message', 'run-1', { content: '已完成' }))
    patch.resolve({ ...current, title: '新标题', activeRunId: 'run-1', seq: 1 }); await rename
    expect(model.getSnapshot().views.s1?.session).toMatchObject({ title: '新标题', seq: 2, status: 'idle', model: 'model-b' })
    model.dispose()
  })

  it('refreshes capacity after a queued run fails without replaying the admitted prompt', async () => {
    const api = makeStubApi()
    vi.mocked(api.models).mockResolvedValueOnce({
      defaultModel: 'deepseek-chat', models: [{ id: 'deepseek-chat', name: 'Chat', contextWindowTokens: 65_536 }],
    }).mockResolvedValueOnce({ defaultModel: 'deepseek-chat', models: [{ id: 'deepseek-chat', name: 'Chat' }] })
    const model = new PythonSessionModel(api, () => 'req-context')
    await model.setAccount('student'); await model.open('s1')
    await model.send('已受理的问题', [], false, { contextModelId: 'deepseek-chat', contextWindowTokens: 32_768 })
    model.acceptEvent(ev(1, 'user.message', 'run-1', { content: '已受理的问题', request_id: 'req-context' }))
    model.acceptEvent(ev(2, 'run.failed', 'run-1', { code: 'MODEL_CONTEXT_UNAVAILABLE' }))
    await vi.waitFor(() => expect(model.getSnapshot().models[0]?.contextWindowTokens).toBeUndefined())
    expect(api.models).toHaveBeenCalledTimes(2)
    expect(api.enqueue).toHaveBeenCalledTimes(1)
    expect(model.getSnapshot().views.s1?.session.messages).toMatchObject([
      { content: '已受理的问题' }, { content: expect.stringContaining('模型上下文配置已变化') },
    ])
    model.dispose()
  })

  it('moves a native archive only after one confirmed patch, preserving its selection and project', async () => {
    const active = stubSession({ workspaceId: 'project-1' })
    const archived = { ...active, archived: true, status: 'archived' } as const
    const api = makeStubApi({ list: vi.fn(async () => [active]), open: vi.fn(async () => active) })
    const model = new PythonSessionModel(api); await model.setAccount('student'); await model.open('s1')
    expect(api.list).toHaveBeenCalledWith(expect.any(AbortSignal), true)
    const pending = deferred<PythonSession>(), staleList = deferred<PythonSession[]>()
    vi.mocked(api.update).mockReturnValueOnce(pending.promise).mockResolvedValueOnce(active)
    vi.mocked(api.list).mockReturnValueOnce(staleList.promise)
    const refresh = model.refresh()
    const archive = model.update('s1', { archived: true })
    await model.update('s1', { archived: true })
    expect(api.update).toHaveBeenCalledExactlyOnceWith('s1', { archived: true }, expect.any(AbortSignal))
    expect(model.getSnapshot().archivePending.has('s1')).toBe(true)
    expect(model.getSnapshot().sessions[0]?.archived).toBe(false)
    await expect(model.send('归档更新时不得发送')).rejects.toThrow('正在更新')
    pending.resolve(archived); await archive
    staleList.resolve([active]); await refresh
    expect(model.getSnapshot()).toMatchObject({ selected: 's1', sessions: [{ id: 's1', archived: true, workspaceId: 'project-1' }] })
    expect(model.getSnapshot().views.s1?.session).toMatchObject({ archived: true, workspaceId: 'project-1', messages: [] })
    await expect(model.send('不能发送')).rejects.toThrow('已归档')
    await expect(model.recalculateProblem('s1', 'p1')).rejects.toThrow('已归档')
    expect(api.enqueue).not.toHaveBeenCalled(); expect(api.problem).not.toHaveBeenCalled()
    await model.update('s1', { archived: false })
    expect(model.getSnapshot()).toMatchObject({ selected: 's1', sessions: [{ id: 's1', archived: false, workspaceId: 'project-1' }] })
    expect(model.getSnapshot().views.s1?.session.archived).toBe(false)
    expect(model.getSnapshot().archivePending.size).toBe(0)
    model.dispose()
  })

  it('does not archive jobs known to be running, sending or queued', async () => {
    const api = makeStubApi({ list: vi.fn(async () => [stubSession({ id: 'remote', activeRunId: 'run-remote' })]) })
    const model = new PythonSessionModel(api, () => 'request-1'); await model.setAccount('student'); await model.open('s1')
    await expect(model.update('remote', { archived: true })).rejects.toThrow('运行')
    const send = model.send('待排队')
    await expect(model.update('s1', { archived: true })).rejects.toThrow('排队')
    await send
    expect(model.getSnapshot().views.s1?.pending[0]?.queued).toBe(true)
    await expect(model.update('s1', { archived: true })).rejects.toThrow('排队')
    model.acceptEvent(ev(1, 'user.message', 'run-1', { request_id: 'request-1', content: '已接收' }))
    model.acceptEvent(ev(2, 'assistant.message', 'run-1', { content: '已完成' }))
    vi.mocked(api.visualizationJobs).mockResolvedValueOnce([job({ status: 'validating' })])
    await model.refreshVisualizationJobs('s1')
    expect(model.getSnapshot().views.s1?.pending).toHaveLength(0)
    await expect(model.update('s1', { archived: true })).rejects.toThrow('运行')
    expect(api.update).not.toHaveBeenCalled()
    model.dispose()
  })

  it('blocks writes during a cached reopen and does not let late details undo a confirmed archive', async () => {
    const api = makeStubApi(), detail = deferred<PythonSession>()
    const model = new PythonSessionModel(api); await model.setAccount('student'); await model.open('s1')
    vi.mocked(api.open).mockReturnValueOnce(detail.promise)
    const late = model.open('s1')
    await expect(model.send('正在打开')).rejects.toThrow('尚未打开')
    expect(api.enqueue).not.toHaveBeenCalled()
    await model.open('s2')
    await model.update('s1', { archived: true })
    detail.resolve(stubSession()); await late
    expect(model.getSnapshot().views.s1?.session.archived).toBe(true)
    expect(model.getSnapshot().selected).toBe('s2')
    model.dispose()
  })

  it('isolates late archive patches and their locks across accounts, including reused IDs', async () => {
    const active = stubSession(), api = makeStubApi({ list: vi.fn(async () => [active]) })
    const model = new PythonSessionModel(api); await model.setAccount('first')
    const oldPatch = deferred<PythonSession>(), newPatch = deferred<PythonSession>()
    vi.mocked(api.update).mockReturnValueOnce(oldPatch.promise).mockReturnValueOnce(newPatch.promise)
    const old = model.update('s1', { archived: true })
    const signal = vi.mocked(api.update).mock.calls[0]?.[2]
    await model.setAccount('second')
    expect(signal?.aborted).toBe(true)
    expect(model.getSnapshot().archivePending.size).toBe(0)
    const next = model.update('s1', { archived: true })
    oldPatch.resolve(stubSession({ title: 'first account only', archived: true })); await old
    expect(model.getSnapshot().archivePending.has('s1')).toBe(true)
    expect(model.getSnapshot().sessions[0]).toMatchObject({ archived: false, title: active.title })
    newPatch.resolve(stubSession({ archived: true })); await next
    expect(model.getSnapshot().sessions[0]).toMatchObject({ archived: true, title: active.title })
    model.dispose()
  })

  it('keeps legacy archived sessions read-only and supports forking to continue', async () => {
    const legacy = stubSession({
      id: 'legacy-1',
      title: '旧版力学记录',
      status: 'archived',
      archived: true,
      isLegacyArchive: true,
      legacySummary: '旧版摘要',
      seq: 2,
    })
    const events: SessionEvent[] = [
      { sessionId: 'legacy-1', seq: 1, eventId: 'le1', runId: null, eventType: 'user.message', at: '2026-10-01T00:00:00Z', data: { content: '旧问题', legacyArchive: true } },
      { sessionId: 'legacy-1', seq: 2, eventId: 'le2', runId: null, eventType: 'assistant.message', at: '2026-10-01T00:00:05Z', data: { content: '旧回答', legacyArchive: true } },
    ]
    const api = makeStubApi({
      list: vi.fn(async () => [legacy]),
      open: vi.fn(async () => legacy),
      history: vi.fn(async id => id === 'legacy-1' ? events : [{
        sessionId: 's-fork', seq: 1, eventId: 'fe1', runId: null, eventType: 'session.forked',
        at: '2026-11-24T00:01:00Z', data: { parentTitle: '旧版力学记录', summary: '旧摘要' },
      }]),
    })
    const model = new PythonSessionModel(api)
    await model.setAccount('school-a|u1')
    await model.open('legacy-1')

    await expect(model.send('尝试写入')).rejects.toThrow('只读归档')
    await expect(model.update('legacy-1', { archived: false })).rejects.toThrow('只读归档')
    expect(api.update).not.toHaveBeenCalled()
    const forked = await model.fork('legacy-1')
    expect(forked.id).toBe('s-fork')
    expect(forked.isLegacyArchive).toBe(false)
    expect(model.getSnapshot().selected).toBe('s-fork')
    expect(model.getSnapshot().views['s-fork']?.session.messages[0]?.role).toBe('system')
    model.dispose()
  })

  it('clears streams and state when account changes', async () => {
    const api = makeStubApi()
    const model = new PythonSessionModel(api)
    await model.setAccount('school-a|u1')
    await model.create({ title: '测试' })
    expect(model.getSnapshot().sessions).toHaveLength(1)

    await model.setAccount(undefined)
    expect(model.getSnapshot().sessions).toEqual([])
    expect(model.getSnapshot().selected).toBeUndefined()
    model.dispose()
  })

  it('routes 解题模式 (physics-question) through streaming tutor mode instead of rejected-only solver', async () => {
    const api = makeStubApi({
      create: vi.fn(async () => stubSession({ id: 's-solve', mode: 'question' })),
    })
    const model = new PythonSessionModel(api, () => 'req-solve')
    await model.setAccount('school-a|u1')
    await model.create({ mode: 'physics-question' })
    await model.send('hi')
    expect(api.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 's-solve', content: 'hi', mode: 'tutor' }),
      expect.any(AbortSignal),
    )
    model.dispose()
  })

  it('tracks live stage status transitions across delta frames', async () => {
    const api = makeStubApi()
    const model = new PythonSessionModel(api, () => 'req-stage')
    await model.setAccount('school-a|u1')
    await model.create({ title: '状态跟踪' })

    model.acceptEvent({
      sessionId: 's1',
      seq: 1,
      eventId: 'es1',
      runId: 'run-stage',
      eventType: 'user.message',
      at: '2026-11-25T00:00:01Z',
      data: { request_id: 'req-stage', content: '你是谁' },
    })

    model.acceptDelta({ type: 'delta', sessionId: 's1', runId: 'run-stage', revision: 1, stage: 'connecting', statusText: '正在连接物理助教…' })
    const first = model.getSnapshot().views['s1']!.session.live!
    expect(first.stage).toBe('connecting')
    expect(first.statusText).toBe('正在连接物理助教…')
    expect(first.startedAt).toBeGreaterThan(0)

    model.acceptDelta({ type: 'delta', sessionId: 's1', runId: 'run-stage', revision: 2, stage: 'retrying', statusText: '主线路响应较慢，正在自动切换备用线路…' })
    model.acceptDelta({ type: 'delta', sessionId: 's1', runId: 'run-stage', revision: 3, stage: 'writing', statusText: '正在流式输出回答…' })
    model.acceptDelta({ type: 'delta', sessionId: 's1', runId: 'run-stage', revision: 4, content: '你好，我是 PhysicsOS 物理助教。' })

    const streaming = model.getSnapshot().views['s1']!.session.live!
    expect(streaming.stage).toBe('writing')
    expect(streaming.startedAt).toBe(first.startedAt)
    expect(streaming.content).toBe('你好，我是 PhysicsOS 物理助教。')
    expect(streaming.steps.map(s => s.stage)).toEqual(['connecting', 'retrying', 'writing'])
    model.dispose()
  })
})
