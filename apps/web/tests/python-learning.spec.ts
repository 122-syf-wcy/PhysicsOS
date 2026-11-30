import { describe, expect, it, vi } from 'vitest'
import { createPythonLearningApi } from '../src/api/python-learning.ts'

const input = { requestId: 'r1', sessionId: 's1', mode: 'question', content: '求加速度', contextWindowTokens: 1_000_000 } as const
const event = { sessionId: 's1', runId: 'run1', eventId: 'e6', seq: 6, eventType: 'user.message', at: '2026-11-24T00:00:00Z', data: { content: input.content } }
const sse = { headers: { 'content-type': 'text/event-stream; charset=utf-8' } }

function stream(text: string): Response {
  const bytes = new TextEncoder().encode(text)
  return new Response(new ReadableStream({ start(controller) {
    for (const byte of bytes) controller.enqueue(Uint8Array.of(byte))
    controller.close()
  } }), sse)
}

describe('Python learning transport', () => {
  it('reads context-window capability from the authenticated backend model catalog', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      models: [{ id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', contextWindowTokens: 1_000_000 }],
      defaultModel: 'deepseek-v4.1-flash',
    }))
    await expect(createPythonLearningApi(fetcher).models()).resolves.toEqual({
      models: [{ id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', contextWindowTokens: 1_000_000 }],
      defaultModel: 'deepseek-v4.1-flash',
    })
  })

  it('writes direct API payloads with browser credentials and the document revision', async () => {
    const document = { id: 'kd_1', title: '力学', visibility: 'school', sourceRevision: 3, status: 'published', canUnpublish: true }
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ ...input, runId: 'run1', status: 'queued', queued: true }, { status: 202 }))
      .mockResolvedValueOnce(Response.json(document, { status: 201 }))
      .mockResolvedValueOnce(Response.json({ ...document, sourceRevision: 4, status: 'withdrawn', canUnpublish: false }))
    const api = createPythonLearningApi(fetcher), { signal } = new AbortController()
    const resource = { title: '力学', text: '加速度定义', mediaType: 'text/plain', visibility: 'school', rightsAttested: true } as const
    await expect(api.enqueue(input, signal)).resolves.toMatchObject({ runId: 'run1', status: 'queued' })
    await expect(api.publishDocument(resource, signal)).resolves.toEqual(document)
    await expect(api.withdrawDocument(document.id, document.sourceRevision, signal)).resolves.toMatchObject({ status: 'withdrawn' })
    expect(fetcher.mock.calls.map(([path, init]) => [path, init?.method, init?.credentials, JSON.parse(String(init?.body))])).toEqual([
      ['/physicsos/v1/sessions/s1/runs', 'POST', 'same-origin', input],
      ['/physicsos/v1/knowledge/documents', 'POST', 'same-origin', resource],
      ['/physicsos/v1/knowledge/documents/kd_1/unpublish', 'POST', 'same-origin', { expectedRevision: 3 }],
    ])
  })

  it('serializes only the reference fields for memories and never attaches them with memory off', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ ...input, runId: 'run1', status: 'queued', queued: true }))
    const api = createPythonLearningApi(fetcher), { signal } = new AbortController()
    const legacyMemory = { kind: 'memory', id: 'mem-old', title: '旧版条目' } as const
    const memory = { kind: 'memory', id: 'mem-new', title: '教学偏好', memoryVersion: 3 } as const
    const leaked = { ...memory, content: 'private content', summary: 'private summary' }
    const topic = { kind: 'topic', id: 'topic-1', title: '专题', summary: '专题摘要' } as const
    // Verify the wire boundary for callers who bypass the TypeScript restriction.
    await api.enqueue({ ...input, contextScope: 'single', contextItems: [leaked as typeof memory, legacyMemory, topic] }, signal)
    await api.enqueue({ ...input, contextScope: 'full', memoryMode: 'off', contextItems: [memory, topic] }, signal)
    expect(fetcher.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
      { ...input, contextScope: 'single', contextItems: [memory, legacyMemory, topic] },
      { ...input, contextScope: 'full', memoryMode: 'off', contextItems: [topic] },
    ])
    for (const memoryVersion of [0, -1, 1.5]) {
      await expect(api.enqueue({ ...input, contextItems: [{ ...memory, memoryVersion }] }, signal)).rejects.toMatchObject({ code: 'INVALID_CONTEXT_INPUT' })
    }
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('does not fall back to memory-enabled submission when an older service rejects the off field', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ detail: [
      { loc: ['body', 'memoryMode'], type: 'extra_forbidden' },
    ] }, { status: 422 }))
    await expect(createPythonLearningApi(fetcher).enqueue({ ...input, memoryMode: 'off' }, new AbortController().signal))
      .rejects.toMatchObject({ code: 'MEMORY_MODE_UNSUPPORTED' })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('replays split UTF-8, skips duplicate sequences, and waits for a complete frame', async () => {
    const frame = `id: 6\r\nevent: user.message\r\ndata: ${JSON.stringify(event)}\r\n`
    const partial = `data: ${JSON.stringify({ ...event, seq: 7 })}\n`
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(stream(`: heartbeat\r\n\r\n${frame}\r\n${frame}\r\n${partial}`))
    const receive = vi.fn()
    await createPythonLearningApi(fetcher).follow('s1', 5, new AbortController().signal, receive, () => {})
    expect(fetcher.mock.calls[0]?.[0]).toBe('/physicsos/v1/sessions/s1/events?after=5')
    expect(receive.mock.calls).toEqual([[event]])
  })

  it('accepts sparse durable replay without accepting a duplicated history row or foreign frame', async () => {
    const reset = { ...event, seq: 12, eventId: 'reset-1', runId: null, eventType: 'session.rewound', data: { timelineRevision: 1, retainedSeq: 6 } }
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json([event, reset]))
      .mockResolvedValueOnce(stream(`data: ${JSON.stringify(reset)}\n\ndata: ${JSON.stringify(event)}\n\n`))
      .mockResolvedValueOnce(Response.json([event, event]))
      .mockResolvedValueOnce(stream(`data: ${JSON.stringify({ ...reset, sessionId: 'other' })}\n\n`))
    const api = createPythonLearningApi(fetcher), { signal } = new AbortController()
    const receive = vi.fn()
    await expect(api.history('s1', 4, signal)).resolves.toEqual([event, reset])
    await api.follow('s1', 4, signal, receive, () => {})
    expect(receive.mock.calls).toEqual([[reset]])
    await expect(api.history('s1', 4, signal)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
    await expect(api.follow('s1', 4, signal, receive, () => {})).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
    expect(receive).toHaveBeenCalledTimes(1)
  })

  it('posts the exact rewind CAS and only sends a nonzero run revision', async () => {
    const active = { id: 's1', title: '原会话', status: 'active', seq: 12, updatedAt: event.at, timelineRevision: 1, rewindEnabled: true }
    const run = { runId: 'run1', sessionId: 's1', requestId: 'r1', status: 'queued', queued: true }
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(active))
      .mockResolvedValueOnce(Response.json({ ...active, id: 'other' }))
      .mockResolvedValueOnce(Response.json(run)).mockResolvedValueOnce(Response.json(run))
    const api = createPythonLearningApi(fetcher), { signal } = new AbortController()
    const target = { requestId: 'request-reset', eventId: 'e6', expectedSeq: 11, timelineRevision: 0 }
    await expect(api.rewind('s1', target, signal)).resolves.toEqual(active)
    await expect(api.rewind('s1', target, signal)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
    await api.enqueue({ ...input, timelineRevision: 0 }, signal)
    await api.enqueue({ ...input, timelineRevision: 1 }, signal)
    expect(fetcher.mock.calls[0]?.[0]).toBe('/physicsos/v1/sessions/s1/rewind')
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({ method: 'POST', body: JSON.stringify(target), credentials: 'same-origin' })
    expect(fetcher.mock.calls.slice(2).map(([, init]) => JSON.parse(String(init?.body)))).toEqual([input, { ...input, timelineRevision: 1 }])
  })

  it('keeps failures, timeouts and warnings in the SSE stream through the durable answer', async () => {
    const statuses = ['running', 'timeout', 'unavailable', 'failed', 'warn', 'done', 'future_status']
    const frames = statuses.map((status, index) => ({ type: 'delta', sessionId: 's1', runId: 'run1', revision: index + 1,
      tool: { name: 'delegate', label: '调用审校', status, detail: `工具：${status}` },
      subagent: { role: 'physics_critic', task: '核对受力', status, summary: `子任务：${status}` },
      traceSpan: { id: `span-${index}`, kind: 'verify', label: '审校', status, outputSummary: `记录：${status}` },
    }))
    const final = { ...event, eventType: 'assistant.message', data: { content: '答复', verification: { status: 'unverified', passed: false, claims: [] } } }
    const api = createPythonLearningApi(async () => stream(frames.map(frame => `event: delta\ndata: ${JSON.stringify(frame)}\n\n`).join('') + `data: ${JSON.stringify(final)}\n\n`))
    const receive = vi.fn(), delta = vi.fn()
    await api.follow('s1', 5, new AbortController().signal, receive, () => {}, delta)
    for (const [index, status] of statuses.entries()) {
      const expected = status === 'future_status' ? 'unknown' : status
      expect(delta.mock.calls[index]?.[0]).toMatchObject({ tool: { status: expected, detail: `工具：${status}` },
        subagent: { status: expected }, traceSpan: { status: expected, outputSummary: `记录：${status}` } })
    }
    expect(receive).toHaveBeenCalledWith(final)
  })

  it('keeps visualization SSE durable and reads/writes authenticated job and version resources only', async () => {
    const job = { id: 'j1', sessionId: 's1', parentRunId: 'run1', title: '斜面', message: '待补充', status: 'needs_input', stage: 'needs_input', revision: 1, eventSeq: 6 }
    const frame = { ...event, eventType: 'visualization.job', data: { job } }
    const work = { jobId: 'j1', title: '演示', versionId: 'v1', lesson: { slides: [] }, canShare: false }
    const grant = { id: 'g1', accountId: 'learner', expiresAt: '2026-12-01T00:00:00Z', revokedAt: null }
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(stream(`event: visualization.job\ndata: ${JSON.stringify(frame)}\n\n`))
    for (const value of [{ jobs: [job] }, { job }, { job }, { job }, { work }, { grants: [grant] }, { grant }]) fetcher.mockResolvedValueOnce(Response.json(value))
    fetcher.mockResolvedValueOnce(new Response(null, { status: 204 }))
    const api = createPythonLearningApi(fetcher), { signal } = new AbortController(), receive = vi.fn(), delta = vi.fn()
    await api.follow('s1', 5, signal, receive, () => {}, delta)
    expect(receive).toHaveBeenCalledWith(frame); expect(delta).not.toHaveBeenCalled()
    expect(await api.visualizationJobs('s1')).toEqual([job]); expect(await api.visualizationJob('j1')).toEqual(job)
    await api.cancelVisualization('j1'); await api.supplementVisualization('j1', '倾角 30°', ['att-1'])
    expect(await api.visualizationWork('v1')).toEqual({ ...work, isOriginal: false, superseded: false })
    expect(await api.visualizationGrants('v1')).toEqual([grant]); await api.grantVisualization('v1', 'learner', grant.expiresAt); await api.revokeVisualizationGrant('v1', 'g1')
    expect(fetcher.mock.calls.slice(1).map(([path, init]) => [String(path).replace('/physicsos/v1/visualizations/', ''), init?.method ?? 'GET', init?.body && JSON.parse(String(init.body))])).toEqual([
      ['jobs?sessionId=s1', 'GET', undefined], ['jobs/j1', 'GET', undefined], ['jobs/j1/cancel', 'POST', {}],
      ['jobs/j1/supplement', 'POST', { text: '倾角 30°', attachmentIds: ['att-1'] }], ['works/v1', 'GET', undefined],
      ['works/v1/grants', 'GET', undefined], ['works/v1/grants', 'POST', { accountId: 'learner', expiresAt: grant.expiresAt }], ['works/v1/grants/g1', 'DELETE', undefined],
    ])
    for (const [, init] of fetcher.mock.calls) expect(init).toMatchObject({ credentials: 'same-origin', cache: 'no-store', redirect: 'error' })
  })

  it('rejects misbound or malformed visual resources instead of rendering their contents', async () => {
    const job = { id: 'wrong', sessionId: 'other', parentRunId: 'r', revision: 1, title: 'private', status: 'ready', message: '', stage: 'ready' }
    const work = { jobId: 'j1', title: 'private', versionId: 'wrong', lesson: {} }
    const api = createPythonLearningApi(vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ jobs: [job] }))
      .mockResolvedValueOnce(Response.json({ job })).mockResolvedValueOnce(Response.json({ work })).mockResolvedValueOnce(Response.json({ work: { ...work, versionId: 'v1', lesson: null } })))
    for (const read of [() => api.visualizationJobs('s1'), () => api.cancelVisualization('j1'), () => api.visualizationWork('v1'), () => api.visualizationWork('v1')]) {
      await expect(read()).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
    }
  })

  it('decodes a frozen author projection independently of sharing rights and fails closed on incomplete provenance', async () => {
    const base = { versionId: 'v1', jobId: 'j1', title: '历史演示', lesson: {}, canShare: false, isOriginal: true, superseded: true }
    const problemRef = { problemId: 'p1', revision: 2, digest: 'a'.repeat(64) }
    const originalFacts = [{ kind: 'quantity', key: 'mass', value: 3, unit: 'kg' }]
    const read = (work: object) => createPythonLearningApi(async () => Response.json({ work })).visualizationWork('v1')
    expect(await read({ ...base, problemRef, originalFacts: [{ ...originalFacts[0], excerpt: '私有转写' }], sourceRefs: ['私有附件'] }))
      .toEqual({ ...base, problemRef, originalFacts })
    expect(await read(base)).toEqual(base)
    for (const data of [{ problemRef }, { originalFacts }, { problemRef: { ...problemRef, digest: 'wrong' }, originalFacts },
      { problemRef, originalFacts, superseded: undefined }, { problemRef, originalFacts: [] },
      { problemRef, originalFacts: [{ ...originalFacts[0], value: '3 kg' }] }, { problemRef, originalFacts: [{ ...originalFacts[0], value: null }] }]) {
      await expect(read({ ...base, ...data })).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
    }
  })

  it('discards a late receipt and stops new writes when the account changes', async () => {
    const account = new AbortController()
    const fetcher = vi.fn<typeof fetch>(async () => {
      account.abort()
      return Response.json({ ...input, runId: 'run1', status: 'queued', queued: true })
    })
    const api = createPythonLearningApi(fetcher, account.signal), { signal } = new AbortController()
    await expect(api.enqueue(input, signal)).rejects.toMatchObject({ name: 'AbortError' })
    await expect(api.enqueue(input, signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(fetcher).toHaveBeenCalledOnce()
  })

  it('scopes the problem list, immutable revision, transcription and run to a session; decodes FastAPI 409s', async () => {
    const source = { attachmentId: 'img1', filename: '原图.png', mediaType: 'image/png', sha256: 'a'.repeat(64) }
    const p = { problemId: 'p1', sessionId: 's1', revision: 1, digest: 'b'.repeat(64), title: '甲题', active: true, sourceRefs: [source] }
    const ctx = { ...p, stale: false, stem: '如图', corrections: [], transcriptions: [], factBundle: { status: 'pending', facts: [], targets: [], pending: [] } }
    const patch = { expectedRevision: 1, requestId: 'change1', transcription: { attachmentId: 'img1', text: '合力为 6 N' } }
    const f = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ problems: [p] })).mockResolvedValueOnce(Response.json(ctx))
      .mockResolvedValueOnce(Response.json({ ...ctx, revision: 2, transcriptions: [{ ...patch.transcription, sha256: source.sha256, confirmedBy: 'teacher' }] }))
    for (const code of ['PROBLEM_REVISION_CONFLICT', 'PROBLEM_SELECTION_REQUIRED']) f.mockResolvedValueOnce(Response.json({ detail: { code, message: 'private data' } }, { status: 409 }))
    for (const value of [{ ...ctx, sessionId: 'other' }, { ...ctx, problemId: 'other' }, { ...ctx, revision: 2 }, { problems: [{ ...p, sessionId: 'other' }] }]) f.mockResolvedValueOnce(Response.json(value))
    const api = createPythonLearningApi(f), { signal } = new AbortController()
    expect(await api.problems('s1')).toEqual([p]); expect(await api.problem('s1', 'p1', 1)).toMatchObject(ctx)
    expect((await api.reviseProblem('s1', 'p1', patch)).transcriptions[0]?.text).toBe('合力为 6 N')
    expect(f.mock.calls.slice(0, 3).map(([url, init]) => [url, init?.method ?? 'GET', init?.body && JSON.parse(String(init.body))])).toEqual([
      ['/physicsos/v1/sessions/s1/problems', 'GET', undefined], ['/physicsos/v1/sessions/s1/problems/p1/revisions/1', 'GET', undefined], ['/physicsos/v1/sessions/s1/problems/p1', 'PATCH', patch],
    ])
    await expect(api.reviseProblem('s1', 'p1', patch)).rejects.toMatchObject({ status: 409, code: 'PROBLEM_REVISION_CONFLICT', message: expect.stringContaining('刷新') })
    await expect(api.enqueue(input, signal)).rejects.toMatchObject({ status: 409, code: 'PROBLEM_SELECTION_REQUIRED', message: expect.stringContaining('选择') })
    for (const read of [() => api.problem('s1', 'p1'), () => api.problem('s1', 'p1'), () => api.problem('s1', 'p1', 1), () => api.problems('s1')]) await expect(read()).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
    for (const [, init] of f.mock.calls) expect(init).toMatchObject({ credentials: 'same-origin', redirect: 'error', cache: 'no-store' })
  })

  it('decodes teacher revision references without accepting incomplete attachment provenance', async () => {
    const file = { attachmentId: 'paper1', sha256: 'a'.repeat(64), page: 3 }
    const mass = { key: 'mass', value: 2, unit: 'kg', status: 'confirmed', excerpt: '质量改为 2 kg' }
    const correction = { ...mass, source: 'teacher_correction', sourceRef: { revision: 2 } }
    const fromPage = { ...mass, source: 'pdf_page', sourceRef: file }
    const pending = { ...correction, unit: '', value: null, status: 'pending', reason: 'ambiguous_correction' }
    const detail = { problemId: 'p1', sessionId: 's1', revision: 2, digest: 'b'.repeat(64), title: '甲题', active: true,
      sourceRefs: [{ attachmentId: file.attachmentId, sha256: file.sha256, pages: [3] }], stale: false, stem: '如图',
      corrections: [{ revision: 2, text: correction.excerpt }], transcriptions: [] }
    const read = (facts: object[]) => createPythonLearningApi(async () => Response.json({ ...detail,
      factBundle: { status: 'pending', facts, targets: [], pending: [pending] } })).problem('s1', 'p1', 2)

    expect((await read([correction, fromPage])).factBundle).toMatchObject({ facts: [correction, fromPage], pending: [pending] })
    for (const invalid of [
      { ...correction, sourceRef: { revision: 0 } },
      { ...correction, sourceRef: { revision: 2, attachmentId: 'paper1' } },
      { ...correction, sourceRef: file },
      { ...fromPage, sourceRef: { revision: 2 } },
      { ...fromPage, sourceRef: { ...file, sha256: undefined } },
      { ...fromPage, sourceRef: { ...file, attachmentId: '' } },
      { ...fromPage, sourceRef: { ...file, sha256: 'invalid', revision: 2 } },
      { ...fromPage, sourceRef: { ...file, page: 0 } },
    ]) await expect(read([invalid])).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
  })

  it('cancels an idle reader when the view loses its request scope', async () => {
    const controller = new AbortController()
    const cancel = vi.fn()
    const api = createPythonLearningApi(async () => new Response(new ReadableStream({ cancel }), sse))
    const receive = vi.fn()
    await expect(api.follow('s1', 0, controller.signal, receive, () => queueMicrotask(() => controller.abort())))
      .rejects.toMatchObject({ name: 'AbortError' })
    expect(cancel).toHaveBeenCalledOnce()
    expect(receive).not.toHaveBeenCalled()
  })
})
