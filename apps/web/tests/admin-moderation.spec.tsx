// @vitest-environment jsdom
import { fireEvent, screen, within } from '@testing-library/react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { AdminModerationTab } from '@product/AdminModerationTab.tsx'
import { createModerationApi, type ModerationCase, type ModerationSettings } from '@product/moderation-api.ts'

const base = '/physicsos/admin/moderation'
const at = '2026-11-24T00:00:00Z'
const record: ModerationCase = {
  id: 'mc_import', sessionId: 'session-1', messageId: 'message-1', sessionTitle: 'Historical evidence',
  ownerKey: 'school:student', schoolId: 'school', username: 'student', userId: 'student-retired',
  text: '<img src=x> literal evidence', context: '<script>not rendered</script>',
  textTruncated: true, contextTruncated: false, status: 'flagged', version: 7,
  createdAt: at, updatedAt: at, accountStatus: 'missing',
  review: { risk: 'review', category: 'other', severity: 'low', confidence: 0.8,
    reason: 'Historical suggestion', evidence: ['<img src=x>'] },
}
const historicalBan: ModerationCase = {
  ...record, id: 'mc_old_ban', username: 'former-student', accountStatus: 'disabled', status: 'banned',
  decision: { decision: 'ban', reason: 'Historical admin decision', actorKey: 'school:root', decidedAt: at },
}
const legacySettings: ModerationSettings = {
  version: 8, enabled: true, updatedAt: at, captureFailures: 2, lastCaptureFailure: 'CAPTURE_CAPACITY',
}
const settings: ModerationSettings = {
  ...legacySettings, capabilities: { automaticReview: false, retry: false, backfill: false, ban: false },
}

let root: Root | undefined
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const click = (element: HTMLElement) => act(async () => { fireEvent.click(element) })
const detail = () => within(screen.getByTestId('moderation-detail'))
const page = (rows: ModerationCase[]) => Response.json({ cases: rows, total: rows.length, page: 1, limit: 20 })

async function mount(fetch: typeof globalThis.fetch) {
  vi.stubGlobal('fetch', fetch)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  root = createRoot(document.body.appendChild(document.createElement('div')))
  const api = createModerationApi()
  await act(async () => { root!.render(<AdminModerationTab api={api} />) })
}

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = undefined
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

it('validates the projected account state and the legacy settings response', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(page([record, historicalBan]))
    .mockResolvedValueOnce(Response.json(legacySettings))
    .mockResolvedValueOnce(Response.json({ ...record, accountStatus: undefined }))
    .mockResolvedValueOnce(Response.json({ ...historicalBan, status: 'resolved' }))
    .mockResolvedValueOnce(Response.json({ error: { code: 'BAN_UNAVAILABLE', message: 'Not available' } }, { status: 503 }))
  vi.stubGlobal('fetch', fetch)
  const api = createModerationApi()
  const result = await api.list({ status: 'banned' })
  expect(result.cases.map(row => row.accountStatus)).toEqual(['missing', 'disabled'])
  expect(fetch).toHaveBeenCalledWith(`${base}/cases?page=1&limit=20&status=banned`, {
    credentials: 'same-origin', cache: 'no-store',
  })
  await expect(api.settings()).resolves.toEqual(legacySettings)
  await expect(api.detail(record.id)).rejects.toMatchObject({ status: 502, code: 'INVALID_RESPONSE' })
  await expect(api.detail(historicalBan.id)).rejects.toMatchObject({ status: 502, code: 'INVALID_RESPONSE' })
  await expect(api.decide(record.id, { version: 7, decision: 'ban', reason: 'Test denied action' }))
    .rejects.toMatchObject({ status: 503, code: 'BAN_UNAVAILABLE' })
})

it('renders literal historical evidence and unavailable controls without issuing their writes', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const url = new URL(String(input), 'http://testserver')
    if (init?.method === 'POST') throw new Error('Unexpected moderation write')
    if (url.pathname === `${base}/settings`) return Response.json(settings)
    if (url.pathname === `${base}/cases`) return page(url.searchParams.get('status') === 'banned'
      ? [historicalBan] : [record, historicalBan])
    if (url.pathname === `${base}/cases/${record.id}`) return Response.json(record)
    return Response.json(historicalBan)
  })
  await mount(fetch)
  expect(screen.getByText('不可用')).toBeTruthy()
  expect(screen.getByText(/历史设置：原配置启用/)).toBeTruthy()
  expect(screen.queryByText('已启用')).toBeNull()

  await click(button(`查看 ${record.id}`))
  expect(detail().getByText('未找到原账号')).toBeTruthy()
  expect(detail().getByText(record.text)).toBeTruthy()
  expect(detail().getByText(record.context)).toBeTruthy()
  expect(document.querySelector('img, script')).toBeNull()
  await act(async () => {
    fireEvent.change(detail().getByLabelText('人工审核理由'), { target: { value: 'Reviewed' } })
  })
  expect(button('驳回风险').disabled).toBe(false)
  for (const action of ['自动审查设置', '补扫历史', '重试 AI 审查', '封禁账号']) {
    expect(button(action).disabled).toBe(true)
    await click(button(action))
  }
  expect(fetch.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false)

  await act(async () => {
    fireEvent.change(screen.getByLabelText('审核状态'), { target: { value: 'banned' } })
  })
  expect(fetch.mock.calls.at(-1)?.[0]).toBe(`${base}/cases?page=1&limit=20&status=banned`)
  await click(button(`查看 ${historicalBan.id}`))
  expect(detail().getByText('账号已停用')).toBeTruthy()
  expect(detail().getByText('Historical admin decision')).toBeTruthy()
  expect(button('驳回风险').disabled).toBe(true)
})

it('refreshes a stale dismiss version without losing the reason and saves against the new version', async () => {
  let current = record
  const submitted: unknown[] = []
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const url = new URL(String(input), 'http://testserver')
    if (url.pathname === `${base}/settings`) return Response.json(legacySettings)
    if (url.pathname === `${base}/cases`) return page([current])
    if (url.pathname === `${base}/cases/${record.id}/decision` && init?.method === 'POST') {
      const payload = JSON.parse(String(init.body))
      submitted.push(payload)
      if (payload.version === 7) {
        current = { ...current, version: 8 }
        return Response.json({ error: { code: 'VERSION_CONFLICT', message: '记录已更新' } }, { status: 409 })
      }
      current = { ...current, version: 9, status: 'dismissed',
        decision: { decision: 'dismiss', reason: payload.reason, actorKey: 'school:root', decidedAt: at } }
    }
    return Response.json(current)
  })
  await mount(fetch)
  expect(screen.getByText('未确认可用')).toBeTruthy()
  await click(button(`查看 ${record.id}`))
  const reason = detail().getByLabelText<HTMLTextAreaElement>('人工审核理由')
  await act(async () => { fireEvent.change(reason, { target: { value: '  Manual rationale  ' } }) })
  await click(button('驳回风险'))
  expect(screen.getByRole('alert').textContent).toContain('VERSION_CONFLICT')
  expect(detail().getByText('版本 8')).toBeTruthy()
  expect(reason.value).toBe('  Manual rationale  ')
  await click(button('驳回风险'))
  expect(detail().getByText('版本 9')).toBeTruthy()
  expect(detail().getByText('Manual rationale', { selector: 'pre' })).toBeTruthy()
  expect(button('驳回风险').disabled).toBe(true)
  expect(submitted).toEqual([
    { version: 7, decision: 'dismiss', reason: 'Manual rationale' },
    { version: 8, decision: 'dismiss', reason: 'Manual rationale' },
  ])
})
