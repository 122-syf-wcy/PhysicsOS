// @vitest-environment jsdom
import { fireEvent, within } from '@testing-library/react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { PythonSessionModel } from '../src/agent/python-model.ts'
import { createPythonLearningApi } from '../src/api/python-learning.ts'
import { Cell } from '../src/kernel/observable.ts'
import type { ProductRuntime } from '../src/product-runtime.ts'
import ChatPage from '../src/views/ChatPage.tsx'

const session = { id: 's1', title: '斜面受力', seq: 0, status: 'active', updatedAt: '2026-12-01' }
let root: Root | undefined, agent: PythonSessionModel | undefined

async function mount(role: 'TEACHER' | 'STUDENT', enabled: boolean) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ items: [] })))
  const capability = vi.fn(() => Response.json({ enabled }))
  const api = createPythonLearningApi(async url => {
    const path = String(url)
    if (path.endsWith('/code/capability')) return capability()
    if (path.includes('/events?')) return new Response(new ReadableStream(), { headers: { 'content-type': 'text/event-stream' } })
    if (path.endsWith('/models')) return Response.json({ models: [] })
    if (path.endsWith('/sessions')) return Response.json(session)
    if (path.endsWith('/problems')) return Response.json({ problems: [] })
    if (path.includes('/jobs?')) return Response.json({ jobs: [] })
    return Response.json([])
  })
  agent = new PythonSessionModel(api, undefined, () => role === 'TEACHER')
  await agent.setAccount('account')
  await agent.create()
  const send = vi.fn(async (..._args: Parameters<PythonSessionModel['send']>) => undefined)
  const runtime = { agent, accountKey: () => 'account', language: new Cell('zh'), auth: { store: new Cell({ user: { role } }) },
    sendMessage: send, projects: new Cell([]), selectedProject: new Cell(undefined), visualization: new Cell(undefined), draftModel: new Cell(undefined),
    t: (key: string) => key } as unknown as ProductRuntime
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => { root!.render(<ChatPage runtime={runtime} />) })
  const ui = within(document.body)
  const draft = ui.getByRole('textbox', { name: '对话草稿' }) as HTMLTextAreaElement
  const fill = async (value: string) => { await act(async () => { fireEvent.change(draft, { target: { value } }) }) }
  const press = async (name: string) => { await act(async () => { fireEvent.click(ui.getByRole('button', { name })) }) }
  return { capability, draft, fill, press, send, ui }
}

afterEach(async () => {
  await act(async () => { root?.unmount() })
  agent?.dispose(); agent = undefined; root = undefined
  document.body.replaceChildren(); sessionStorage.clear(); vi.unstubAllGlobals()
})

it('keeps Three.js an explicit capability-gated selection and preserves the ordinary visualize command', async () => {
  const { capability, fill, press, send } = await mount('TEACHER', true)
  expect(capability).toHaveBeenCalledTimes(1)
  await fill('请解释斜面受力。'); await press('发送')
  await fill('根据题目生成普通演示。'); await press('生成演示'); await press('发送')
  await fill('从俯视角展示。'); await press('Three.js 作品'); await press('发送')
  await fill('/visualize-code 修改这个 Three.js 作品：vwork_exact'); await press('发送')
  expect(send.mock.calls.map(([text, , , options]) => [text, options?.slashCommand])).toEqual([
    ['请解释斜面受力。', undefined], ['根据题目生成普通演示。', 'visualize'],
    ['从俯视角展示。', 'visualize-code'], ['修改这个 Three.js 作品：vwork_exact', 'visualize-code'],
  ])
})

it.each([['TEACHER', false], ['STUDENT', true]] as const)('does not send a typed code command without both permissions (%s)', async (role, enabled) => {
  const { capability, draft, fill, press, send, ui } = await mount(role, enabled)
  expect(capability).toHaveBeenCalledTimes(role === 'TEACHER' ? 1 : 0)
  expect(ui.queryByRole('button', { name: 'Three.js 作品' })).toBeNull()
  await fill('/visualize-code 保留这段草稿'); await press('发送')
  expect(send).not.toHaveBeenCalled()
  expect(ui.getByRole('alert').textContent).toContain('不能创建 Three.js 作品')
  expect(draft.value).toBe('/visualize-code 保留这段草稿')
})
