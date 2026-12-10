// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { createPythonLearningApi, type ExamOriginalDetail, type ExamOriginalRef } from '../src/api/python-learning.ts'
import { ExamOriginalCard } from '../src/views/ExamOriginalCard.tsx'

const ref: ExamOriginalRef = { sessionId: 's1', eventId: 'e1' }
const detail: ExamOriginalDetail = {
  title: '2025 区域物理卷',
  year: 2025,
  edition: '区域卷',
  synthetic: true,
  originUrl: 'https://source.example.test/reviewed.pdf',
  pageCount: 2,
  canPreviewPdf: true,
  question: {
    number: 2,
    page: 2,
    stem: '电磁感应图中电流方向如何？',
    choices: [{ label: 'A', text: '顺时针' }, { label: 'B', text: '逆时针' }],
    figures: [{ id: 'fig-2-1', alt: '一只线圈' }],
  },
}

let root: Root | undefined

async function mount(api: Parameters<typeof ExamOriginalCard>[0]['api'], original: Parameters<typeof ExamOriginalCard>[0]['original']) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  root ??= createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => {
    root!.render(<ExamOriginalCard api={api} original={original} followupDisabled={false} />)
  })
}

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = undefined
  document.body.replaceChildren()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('projects a session event to the public descriptor and drops private fields', async () => {
  const privateEvent = {
    sessionId: 's1', seq: 1, eventId: 'e1', runId: 'r1', eventType: 'assistant.message',
    at: '2026-12-01T00:00:00Z',
    data: {
      content: '已找到原件。',
      examOriginal: { version: 1, kind: 'question', status: 'available' },
      examFollowupAvailable: true,
      examOriginalRef: { sourceId: 'src-private', digest: 'a'.repeat(64), revision: 1, schema: 'exam-original/1' },
      examOriginalEventId: 'e1',
      originUrl: 'https://source.example.test/private.pdf',
    },
  }
  const api = createPythonLearningApi(async url => {
    expect(String(url)).toContain('/history?')
    return Response.json([privateEvent])
  })
  const [event] = await api.history('s1', 0, new AbortController().signal)
  if (!event) throw new Error('missing event')
  expect(event.data.examOriginal).toEqual({ version: 1, kind: 'question', status: 'available' })
  expect(event.data.examFollowupAvailable).toBe(true)
  const serialized = JSON.stringify(event)
  for (const secret of ['examOriginalRef', 'examOriginalEventId', 'src-private', 'a'.repeat(64), 'private.pdf']) {
    expect(serialized).not.toContain(secret)
  }
})

it('renders the reviewed question, original figure and page from the authenticated blob fetch', async () => {
  vi.stubGlobal('URL', { ...URL, createObjectURL: vi.fn(() => 'blob:figure'), revokeObjectURL: vi.fn() })
  const file = vi.fn(async (_ref: ExamOriginalRef, asset: string) => {
    expect(asset).toBe('fig-2-1')
    return new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' })
  })
  const api = { examOriginal: vi.fn(async () => detail), examOriginalFile: file }
  await mount(api, { ...ref, version: 1, kind: 'question', status: 'available' })

  expect(document.body.textContent).toContain('2025 区域物理卷')
  expect(document.body.textContent).toContain('第 2 页')
  expect(document.body.textContent).toContain('电磁感应图中电流方向如何？')
  expect(document.body.textContent).toContain('顺时针')
  const image = document.querySelector<HTMLImageElement>('img[alt="一只线圈"]')
  expect(image?.src).toBe('blob:figure')
  expect(file).toHaveBeenCalledWith(ref, 'fig-2-1', expect.any(AbortSignal))
  expect(api.examOriginal).toHaveBeenCalledWith(ref, expect.any(AbortSignal))
})

it('shows the withdrawn state without fetching a detail or figure', async () => {
  const api = { examOriginal: vi.fn(), examOriginalFile: vi.fn() }
  await mount(api, { ...ref, version: 1, kind: 'question', status: 'unavailable' })
  expect(document.body.textContent).toContain('原题当前不可用。')
  expect(api.examOriginal).not.toHaveBeenCalled()
  expect(api.examOriginalFile).not.toHaveBeenCalled()
})
