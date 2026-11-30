// @vitest-environment jsdom
import { fireEvent, screen, within } from '@testing-library/react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { AdminModelPoolTab } from '@product/AdminModelPoolTab.tsx'
import { en, type PhysicsosKey } from '@product/locales.ts'
import { createModelPoolApi, type ModelPoolChannelView, type ModelPoolState } from '@product/model-pool-api.ts'

const base = '/physicsos/model-pool'
const updatedAt = '2026-11-29T00:00:00Z'
const channel: ModelPoolChannelView = {
  id: 'channel-test', name: 'Test channel', baseURL: 'https://models.example.invalid/v1',
  models: ['large-model', 'unset-model', 'retired-model'], enabled: true, priority: 50,
  contextWindows: { 'large-model': 262_144, 'retired-model': 65_536 },
  updatedAt, updatedBy: 'test',
  keys: [{ id: 'key-test', channelId: 'channel-test', label: 'Test key', keyTail: 'test', enabled: true,
    weight: 1, status: 'active', failCount: 0, cooldownUntil: null, lastError: null, lastUsedAt: null,
    requestCount: 0, failureCount: 0, failureRate: 0, updatedAt, updatedBy: 'test' }],
}
const state: ModelPoolState = {
  settings: { id: 'settings', retryCount: 1, failureThreshold: 3, cooldownBaseMs: 30_000,
    cooldownMaxMs: 600_000, autoRecover: true, updatedAt, updatedBy: 'test' },
  channels: [channel], stats: { channels: 1, keys: 1, activeKeys: 1, cooldownKeys: 0, disabledKeys: 0 },
  audit: [], encryptionReady: true, proxy: { host: '127.0.0.1', port: 8000 },
}

let root: Root | undefined
const t = (key: PhysicsosKey): string => en[key]
const click = (element: HTMLElement) => act(async () => { fireEvent.click(element) })
const change = (element: HTMLElement, value: string) => act(async () => { fireEvent.change(element, { target: { value } }) })
const channelCard = () => within(screen.getByTestId('model-pool-channel-channel-test'))

async function showAdmin(fetch: typeof globalThis.fetch, onModelCatalogChanged: () => void) {
  vi.stubGlobal('fetch', fetch)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  root = createRoot(document.body.appendChild(document.createElement('div')))
  const api = createModelPoolApi()
  await act(async () => { root!.render(<AdminModelPoolTab api={api} t={t} onModelCatalogChanged={onModelCatalogChanged} />) })
}

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = undefined
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

it('lists distinct capacities and clears them while applying the current allowlist', async () => {
  const disabled = { ...channel, enabled: false, models: ['large-model', 'new-model'], contextWindows: {} }
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json(state))
    .mockResolvedValueOnce(Response.json({ channel: disabled }))
    .mockResolvedValueOnce(Response.json({ ...state, channels: [disabled] }))
  const catalogChanged = vi.fn()
  await showAdmin(fetch, catalogChanged)
  const statusList = () => within(channelCard().getByRole('list', { name: 'Model context capacity' }))
    .getAllByRole('listitem').map(item => item.textContent)
  expect(statusList()).toEqual(['large-model · 262,144 tokens', 'unset-model · Not configured', 'retired-model · 65,536 tokens'])

  await click(channelCard().getByRole('button', { name: 'Edit: Test channel' }))
  const editor = within(channelCard().getByTestId('model-pool-channel-editor'))
  const existing = editor.getByRole<HTMLInputElement>('spinbutton', { name: 'large-model' })
  expect(existing.value).toBe('262144')
  expect(editor.getByRole<HTMLInputElement>('spinbutton', { name: 'unset-model' }).value).toBe('')
  await change(editor.getByLabelText('Upstream model (alias)'), 'large-model, new-model, large-model')
  expect(editor.queryByRole('spinbutton', { name: 'retired-model' })).toBeNull()
  expect(editor.getByRole<HTMLInputElement>('spinbutton', { name: 'new-model' }).value).toBe('')
  await change(existing, '')
  await click(editor.getByRole('checkbox', { name: 'Channel enabled' }))
  await click(editor.getByRole('button', { name: 'Save' }))

  const [url, init] = fetch.mock.calls[1]!
  expect(url).toBe(`${base}/channels/channel-test`)
  expect(init?.method).toBe('PATCH')
  const payload = JSON.parse(String(init?.body))
  expect(payload).toMatchObject({ enabled: false, models: ['large-model', 'new-model'] })
  expect(payload.contextWindows).toEqual({})
  expect(statusList()).toEqual(['large-model · Not configured', 'new-model · Not configured'])
  expect(catalogChanged).toHaveBeenCalledTimes(1)
})

it('validates whole-token bounds before saving and allows both endpoints and a blank field', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json(state))
    .mockResolvedValueOnce(Response.json({ channel }))
    .mockResolvedValueOnce(Response.json(state))
  const catalogChanged = vi.fn()
  await showAdmin(fetch, catalogChanged)
  const editor = within(screen.getByTestId('model-pool-channel-editor'))
  await change(editor.getByLabelText('Channel name'), 'New channel')
  await change(editor.getByLabelText('Upstream base URL'), 'https://models.example.invalid/v1')
  await change(editor.getByLabelText('Upstream model (alias)'), 'minimum, maximum, unknown')
  const minimum = editor.getByRole<HTMLInputElement>('spinbutton', { name: 'minimum' })
  const maximum = editor.getByRole<HTMLInputElement>('spinbutton', { name: 'maximum' })
  expect([minimum.min, minimum.max, minimum.step]).toEqual(['8192', '4000000', '1'])
  for (const invalid of ['8191', '8192.5', '4000001']) {
    await change(minimum, invalid)
    await click(editor.getByRole('button', { name: 'Save' }))
    expect(screen.getByRole('alert').textContent).toBe(t('admin.modelPool.channel.invalidContextWindows'))
  }
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(catalogChanged).not.toHaveBeenCalled()

  await change(minimum, '8192')
  await change(maximum, '4000000')
  await click(editor.getByRole('button', { name: 'Save' }))
  const [url, init] = fetch.mock.calls[1]!
  expect(url).toBe(`${base}/channels`)
  expect(JSON.parse(String(init?.body)).contextWindows).toEqual({ minimum: 8192, maximum: 4_000_000 })
  expect(catalogChanged).toHaveBeenCalledTimes(1)
})

it('refreshes after successful changes to key availability, not reads or rejected channel writes', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json(state))
    .mockResolvedValueOnce(Response.json({ models: ['large-model'], keyId: 'key-test' }))
    .mockResolvedValueOnce(Response.json({ error: { message: 'Channel save denied' } }, { status: 403 }))
    .mockResolvedValueOnce(Response.json({ key: channel.keys[0] }))
    .mockResolvedValueOnce(Response.json(state))
  const catalogChanged = vi.fn()
  await showAdmin(fetch, catalogChanged)
  await click(channelCard().getByRole('button', { name: 'Edit: Test channel' }))
  const editor = within(channelCard().getByTestId('model-pool-channel-editor'))
  await click(editor.getByRole('button', { name: 'Fetch models' }))
  await click(editor.getByRole('button', { name: 'Save' }))
  expect(screen.getByRole('alert').textContent).toBe('Channel save denied')
  expect(catalogChanged).not.toHaveBeenCalled()
  const row = within(channelCard().getByTestId('model-pool-key-key-test'))
  await click(row.getByRole('button', { name: 'Reset failures' }))
  expect(fetch.mock.calls[3]?.[0]).toBe(`${base}/keys/key-test/reset`)
  expect(catalogChanged).toHaveBeenCalledTimes(1)
})
