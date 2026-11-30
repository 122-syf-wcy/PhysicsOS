// @vitest-environment jsdom
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { AdminGenerationChannelsTab } from '@product/AdminGenerationChannelsTab.tsx'
import { createGenerationChannelApi, type GenerationPurpose, type GenerationPurposeState } from '@product/generation-channel-api.ts'

const base = '/physicsos/model-pool/generation'
const scope = (id: GenerationPurpose): GenerationPurposeState => ({
  configRevision: '1', channels: [], stats: { channels: 0, keys: 0, activeKeys: 0, cooldownKeys: 0, disabledKeys: 0 },
  settings: { id, revision: '1', retryCount: 1, failureThreshold: 3, cooldownBaseMs: 30000, cooldownMaxMs: 600000,
    autoRecover: true, requestBudgetMs: 120000, attemptTimeoutMs: 45000, headersTimeoutMs: 15000 },
})
const state = { domain: 'physicsos_generation_channels', version: 0, encryptionReady: true,
  visualization: scope('visualization'), text: scope('text'), image: scope('image') }
let root: Root | undefined
// Mount with the web app's React DOM, not the root workspace testing library's different React major.
async function renderPanel() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  root = createRoot(document.body.appendChild(document.createElement('div')))
  const api = createGenerationChannelApi()
  await act(async () => { root!.render(<AdminGenerationChannelsTab api={api} language="en" />) })
}
const click = (element: HTMLElement) => act(async () => { fireEvent.click(element) })
const change = (element: HTMLElement, value: string) => act(async () => { fireEvent.change(element, { target: { value } }) })
afterEach(async () => { await act(async () => { root?.unmount() }); document.body.replaceChildren(); vi.unstubAllGlobals() })

it('saves a dedicated HTTPS, protocol, model and output budget from the author editor', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json(state)).mockResolvedValueOnce(Response.json({})).mockResolvedValueOnce(Response.json(state))
  vi.stubGlobal('fetch', fetch)
  await renderPanel()
  expect((await screen.findByRole('tab', { name: 'Visual author GPT' })).getAttribute('aria-selected')).toBe('true')
  await click(screen.getByRole('button', { name: 'Add channel' }))
  const editor = within(screen.getByRole('form', { name: 'Add channel' }))
  await change(editor.getByLabelText('Channel name'), 'Course author')
  await change(editor.getByLabelText('Upstream Base URL'), 'https://example.invalid/v1')
  await change(editor.getByLabelText('API type'), 'openai-completions')
  await change(editor.getByLabelText('Model ID'), 'test-visual-gpt')
  await change(editor.getByLabelText('Output limit'), '4567')
  await change(editor.getByLabelText('Selected model'), 'test-visual-gpt')
  await click(editor.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3))
  const [url, init] = fetch.mock.calls[1]!
  expect(url).toBe(`${base}/channels`)
  expect(init.method).toBe('POST')
  expect(JSON.parse(init.body)).toMatchObject({ purpose: 'visualization', api: 'openai-completions',
    selectedModel: 'test-visual-gpt', models: [{ id: 'test-visual-gpt', maxTokens: 4567 }] })
})

it('probes a specific bound key, separates discovery, and does not suggest retry on unknown results', async () => {
  const channel = { id: 'author', name: 'Course author', purpose: 'visualization', api: 'openai-responses',
    baseURL: 'https://example.invalid/v1', models: [{ id: 'test-gpt' }], selectedModel: 'test-gpt', priority: 1,
    enabled: true, revision: '1', keys: [{ id: 'key1', label: 'School', keyTail: '1234', keyVersion: 7,
      enabled: true, status: 'active', weight: 1, requestCount: 10, failureCount: 0, lastHttpStatus: null,
      cooldownReason: null, cooldownUntil: null }] }
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ ...state,
    visualization: { ...state.visualization, channels: [channel] } }))
    .mockResolvedValueOnce(Response.json({ ok: true, checks: { vision: true, structuredLesson: true },
      route: { purpose: 'visualization', channelId: 'author', keyId: 'key1', keyVersion: 7, model: 'test-gpt' }, usage: { attempts: 1, elapsedMs: 310 } }))
    .mockResolvedValueOnce(Response.json({ error: { code: 'VISUAL_OUTCOME_UNKNOWN', details: { outcomeUnknown: true } } }, { status: 502 }))
    .mockResolvedValueOnce(Response.json({ channelId: 'author', models: ['test-gpt'] }))
  vi.stubGlobal('fetch', fetch)
  await renderPanel()
  await click(await screen.findByRole('button', { name: 'Test author with this key' }))
  expect(await screen.findByText(/Vision and scene structure verified/)).toBeTruthy()
  expect(fetch.mock.calls[1]?.[0]).toBe(`${base}/channels/author/probe`)
  expect(JSON.parse(fetch.mock.calls[1]?.[1]?.body)).toEqual({ keyId: 'key1' })
  await click(screen.getByRole('button', { name: 'Test vision and scene generation' }))
  expect((await screen.findByRole('alert')).textContent).toContain('No automatic retry')
  expect(screen.queryByText(/Vision and scene structure verified/)).toBeNull()
  await click(screen.getByRole('button', { name: 'Get models' }))
  await waitFor(() => expect(fetch.mock.calls[3]?.[0]).toBe(`${base}/channels/author/models`))
})

it('rejects a models list or partial capability response instead of treating HTTP 200 as a pass', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ models: ['test-gpt'] }))
    .mockResolvedValueOnce(Response.json({ ok: true, checks: { vision: true, structuredLesson: false } }))
    .mockRejectedValueOnce(new TypeError('Test client disconnected'))
  vi.stubGlobal('fetch', fetch)
  const api = createGenerationChannelApi()
  for (let i = 0; i < 2; i++) {
    await expect(api.probeVisualAuthor('author', undefined, new AbortController().signal))
      .rejects.toMatchObject({ code: 'VISUAL_PROBE_INVALID_RESPONSE' })
  }
  await expect(api.probeVisualAuthor('author', undefined, new AbortController().signal))
    .rejects.toMatchObject({ code: 'VISUAL_OUTCOME_UNKNOWN', outcomeUnknown: true })
})
