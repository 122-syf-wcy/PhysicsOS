// @vitest-environment jsdom
import { fireEvent, screen, within } from '@testing-library/react'
import { act, type ComponentProps, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ProductRuntime } from '../src/product-runtime.ts'
import CustomizationsPage from '../src/views/CustomizationsPage.tsx'
import SettingsDialog from '../src/views/SettingsDialog.tsx'

const base = '/physicsos/v1/agent'
const legacyMemory = { id: 'mem1', title: '初始偏好', content: '原始内容', category: 'preference',
  pinned: false, confidence: 1, source: 'user', usageCount: 0 }
const initialMemory = { ...legacyMemory, version: 1 }
const click = (node: HTMLElement) => act(async () => { fireEvent.click(node) })
const change = (node: HTMLElement, value: string) => act(async () => { fireEvent.change(node, { target: { value } }) })
const button = (name: string | RegExp) => screen.getByRole('button', { name })
const mount = (node: ReactNode) => act(async () => { root.render(node) })
const dialog = (name: string) => within(screen.getByRole('dialog', { name }))
const fetchWith = (respond: (path: string, init?: RequestInit) => Response | Promise<Response>) => {
  const fetcher = vi.fn<typeof fetch>(async (path, init) => respond(String(path), init))
  vi.stubGlobal('fetch', fetcher)
  return fetcher
}
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  root = createRoot(document.body.appendChild(document.createElement('div')))
})
afterEach(async () => {
  await act(async () => root.unmount())
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

async function openManager() {
  const notify = vi.fn(), onOpenSettings = vi.fn()
  const runtime = { notify, report: vi.fn() } as unknown as ProductRuntime
  await mount(<CustomizationsPage runtime={runtime} onOpenSettings={onOpenSettings} />)
  await click(button(/记忆 Memory/))
  return { notify, onOpenSettings }
}

it('preserves the edit on conflicts, uses a fresh fence after reload, and retries the same operation after an unknown outcome', async () => {
  let item = initialMemory
  const writes: Record<string, unknown>[] = []
  fetchWith((path, init) => {
    if (path === `${base}/memories`) return Response.json({ items: [item] })
    if (path === `${base}/memories/mem1` && init?.method === 'PATCH') {
      const body = JSON.parse(String(init.body))
      writes.push(body)
      if (writes.length === 1) {
        item = { ...item, title: '另一端修改', version: 2 }
        return Response.json({ error: { code: 'MEMORY_VERSION_CONFLICT' } }, { status: 409 })
      }
      item = { ...item, title: body.title, content: body.content, category: body.category, version: 3 }
      return writes.length === 2 ? Response.json({}, { status: 503 }) : Response.json({ item })
    }
    return Response.json({ items: [] })
  })
  const { notify, onOpenSettings } = await openManager()
  await click(button('账号记忆设置')); expect(onOpenSettings).toHaveBeenCalledTimes(1)
  await click(button('编辑'))
  const edit = () => dialog('编辑记忆')
  await change(edit().getByLabelText('记忆标题'), '我的修改')
  await click(edit().getByRole('button', { name: '保存修改' }))
  expect(writes[0]).toMatchObject({ title: '我的修改', expectedVersion: 1, operationId: expect.any(String) })
  expect(edit().getByRole('alert').textContent).toContain('最新版本')
  expect((edit().getByLabelText('记忆标题') as HTMLInputElement).value).toBe('我的修改')
  expect(edit().queryByRole('button', { name: '保存修改' })).toBeNull()
  expect(notify).not.toHaveBeenCalled()

  await click(edit().getByRole('button', { name: '载入最新版并放弃草稿' }))
  expect((edit().getByLabelText('记忆标题') as HTMLInputElement).value).toBe('另一端修改')
  await change(edit().getByLabelText('记忆标题'), '最终标题')
  await change(edit().getByLabelText('记忆内容'), '最终内容')
  await change(edit().getByLabelText('分类'), 'note')
  await click(edit().getByRole('button', { name: '保存修改' }))
  expect(edit().getByRole('alert').textContent).toContain('未确认')
  expect(notify).not.toHaveBeenCalled()
  await click(edit().getByRole('button', { name: '保存修改' }))
  expect(writes[1]).toEqual({ title: '最终标题', content: '最终内容', category: 'note', expectedVersion: 2, operationId: expect.any(String) })
  expect(writes[1]!.operationId).not.toBe(writes[0]!.operationId)
  expect(writes[2]).toEqual(writes[1])
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.getByRole('heading', { name: '最终标题' })).toBeTruthy()
  expect(notify).toHaveBeenCalledWith('记忆已更新')
})

it('requires explicit forget confirmation, retaining the entry until the service accepts it', async () => {
  const deletes: string[] = []
  fetchWith((path, init) => {
    if (path === `${base}/memories`) return Response.json({ items: [initialMemory] })
    if (init?.method === 'DELETE') {
      deletes.push(path)
      return deletes.length === 1 ? Response.json({}, { status: 503 }) : new Response(null, { status: 204 })
    }
    return Response.json({ items: [] })
  })
  const { notify } = await openManager()
  await click(button('遗忘'))
  expect(deletes).toEqual([])
  await click(dialog('遗忘记忆').getByRole('button', { name: '取消' }))
  expect(deletes).toEqual([])
  await click(button('遗忘'))
  await click(dialog('遗忘记忆').getByRole('button', { name: '确认遗忘' }))
  expect(dialog('遗忘记忆').getByRole('alert').textContent).toContain('未确认')
  expect(screen.getByRole('heading', { name: legacyMemory.title })).toBeTruthy()
  expect(notify).not.toHaveBeenCalled()
  await click(dialog('遗忘记忆').getByRole('button', { name: '确认遗忘' }))
  expect(deletes[0]).toMatch(/^\/physicsos\/v1\/agent\/memories\/mem1\?operationId=[\w-]+&expectedVersion=1$/)
  expect(deletes).toEqual([deletes[0], deletes[0]])
  expect(screen.queryByRole('heading', { name: legacyMemory.title })).toBeNull()
  expect(notify).toHaveBeenCalledWith('记忆已遗忘')
})

it('still lists, pins, and creates when memory records have no version', async () => {
  const fetcher = fetchWith((path, init) => {
    if (path === `${base}/memories/mem1`) return Response.json({ item: { ...legacyMemory, pinned: true } })
    if (path === `${base}/memories`) return init?.method === 'POST'
      ? Response.json({ item: { ...legacyMemory, ...JSON.parse(String(init.body)), id: 'mem2' } })
      : Response.json({ items: [legacyMemory] })
    return Response.json({ items: [] })
  })
  await openManager()
  expect(screen.getByRole('heading', { name: legacyMemory.title })).toBeTruthy()
  expect((button('编辑') as HTMLButtonElement).disabled).toBe(true)
  await click(button('置顶'))
  expect(button('取消置顶')).toBeTruthy()
  await click(button(/^\+ 添加记忆$/))
  const create = dialog('添加记忆')
  await change(create.getByLabelText('记忆标题'), '手动添加')
  await change(create.getByLabelText('记忆内容'), '复习笔记')
  await click(create.getByRole('button', { name: '写入记忆' }))
  expect(screen.getByRole('heading', { name: /手动添加/ })).toBeTruthy()
  const writes = fetcher.mock.calls.filter(([path, init]) => String(path).includes('/memories') && ['PATCH', 'POST'].includes(init?.method ?? ''))
  expect(writes.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
    { pinned: true, operationId: expect.any(String) },
    { title: '手动添加', content: '复习笔记', category: 'weak_point', pinned: true, operationId: expect.any(String) },
  ])
})

const settingsProps: ComponentProps<typeof SettingsDialog> = {
  open: true, onClose() {}, language: 'zh', onLanguageChange() {}, theme: 'light', onThemeChange() {},
  dynamicBackground: true, onDynamicBackgroundChange() {}, chatFontSize: 14, onChatFontSizeChange() {},
  usePhysicsProfile: () => { throw Error('Unexpected learning tab') }, selectPhysicsProfile: async () => {}, t: key => key,
}
const memorySwitch = () => screen.getByRole<HTMLInputElement>('checkbox', { name: '账号长期记忆' })

it('shows a saved account setting only after the matching service response', async () => {
  let patches = 0
  const fetcher = fetchWith((_path, init) => {
    if (init?.method !== 'PATCH') return Response.json({ enabled: true })
    return ++patches === 1 ? Response.json({ enabled: true }) : Response.json({ enabled: false })
  })
  await mount(<SettingsDialog {...settingsProps} />)
  expect(memorySwitch().checked).toBe(true)
  await click(memorySwitch())
  expect(memorySwitch().checked).toBe(true)
  expect(screen.getByRole('alert').textContent).toContain('未确认保存')
  expect(screen.queryByText('已保存')).toBeNull()
  await click(memorySwitch())
  expect(memorySwitch().checked).toBe(false)
  expect(screen.getByRole('status').textContent).toBe('已保存')
  expect(fetcher.mock.calls.map(([path, init]) => [path, init?.method ?? 'GET', init?.body])).toEqual([
    [`${base}/memory-settings`, 'GET', undefined],
    [`${base}/memory-settings`, 'PATCH', '{"enabled":false}'],
    [`${base}/memory-settings`, 'PATCH', '{"enabled":false}'],
  ])
})

it.each(['GET', 'PATCH'])('makes an unsupported account %s unavailable without claiming it was saved', async method => {
  const fetcher = fetchWith((_path, init) => (init?.method ?? 'GET') === method
    ? Response.json({ detail: 'Not Found' }, { status: 404 }) : Response.json({ enabled: true }))
  await mount(<SettingsDialog {...settingsProps} />)
  if (method === 'PATCH') await click(memorySwitch())
  expect(screen.getByRole('alert').textContent).toMatch(/不支持.*账号记忆设置/)
  expect(screen.queryByRole('checkbox', { name: '账号长期记忆' })).toBeNull()
  expect(screen.queryByText('已保存')).toBeNull()
  expect(fetcher).toHaveBeenCalledTimes(method === 'PATCH' ? 2 : 1)
})
