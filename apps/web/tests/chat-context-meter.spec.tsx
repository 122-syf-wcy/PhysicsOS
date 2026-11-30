// @vitest-environment jsdom
import { fireEvent, screen, within } from '@testing-library/react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { ChatContextMeter, type ChatContextMeterProps } from '../src/views/ChatContextMeter.tsx'
import { computeChatContext, formatTokenCount } from '../src/views/chat-context.ts'

let root: Root | undefined
const noop = () => {}
const click = (element: HTMLElement) => act(async () => { fireEvent.click(element) })

async function showMeter(draft: string, props: Partial<ChatContextMeterProps> = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  root ??= createRoot(document.body.appendChild(document.createElement('div')))
  const stats = computeChatContext({ draft })
  await act(async () => { root!.render(<ChatContextMeter
    stats={stats} scope="auto" selectedItems={[]}
    onChangeScope={noop} onToggleItem={noop} onClearItems={noop}
    {...props}
  />) })
  return stats
}

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = undefined
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

it('shows a local estimate in the panel without a window control or usage percentage', async () => {
  const stats = await showMeter('物'.repeat(180_000))
  const trigger = screen.getByRole('button', { name: /^选择上下文/ })
  expect(trigger.textContent).toBe('上下文')
  await click(trigger)
  const dialog = screen.getByRole('dialog')
  expect(dialog.textContent).toContain(`本地估算：${formatTokenCount(stats.estimatedTokens)} tokens`)
  expect(dialog.textContent).not.toMatch(/请求窗口|模型容量|%/)
  expect(within(dialog).queryByRole('combobox')).toBeNull()
  expect(within(dialog).queryByRole('slider')).toBeNull()
  await act(async () => { fireEvent.keyDown(dialog, { key: 'Escape' }) })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(trigger)
})

it('keeps history scope, reference selection and one-turn memory available', async () => {
  const onChangeScope = vi.fn(), onChangeMemoryMode = vi.fn(), onToggleItem = vi.fn()
  const reference = { kind: 'session' as const, id: 's1', title: '电磁感应课堂笔记' }
  const props = { availableSessions: [reference], onChangeScope, onChangeMemoryMode, onToggleItem }
  await showMeter('', props)
  const trigger = screen.getByRole('button', { name: /^选择上下文/ })
  await click(trigger)
  const dialog = within(screen.getByRole('dialog'))
  await click(dialog.getByRole('radio', { name: '单轮' }))
  await click(dialog.getByRole('checkbox', { name: '本轮不使用长期记忆' }))
  await click(dialog.getByRole('tab', { name: '对话' }))
  await click(dialog.getByRole('button', { name: /电磁感应课堂笔记/ }))
  expect(onChangeScope).toHaveBeenCalledWith('single')
  expect(onChangeMemoryMode).toHaveBeenCalledWith('off')
  expect(onToggleItem).toHaveBeenCalledWith(reference)

  await showMeter('', { ...props, scope: 'single', memoryMode: 'off', selectedItems: [reference] })
  expect(dialog.getByRole('radio', { name: '单轮' }).getAttribute('aria-checked')).toBe('true')
  expect(dialog.getByRole<HTMLInputElement>('checkbox').checked).toBe(true)
  expect(dialog.getByRole('button', { name: /电磁感应课堂笔记/ }).getAttribute('aria-pressed')).toBe('true')
})
