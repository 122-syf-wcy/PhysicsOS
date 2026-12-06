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

it('renders literal evidence and operates settings, scan, retry and confirmed ban writes', async () => {
  const writes: Array<{ path: string; payload: unknown }> = []
  let settingsState: ModerationSettings = {
    ...legacySettings,
    capabilities: { automaticReview: true, retry: true, backfill: true, ban: true },
  }
  let current = record
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const url = new URL(String(input), 'http://testserver')
    const path = url.pathname
    if (init?.method === 'POST') {
      const payload = JSON.parse(String(init.body || '{}'))
      writes.push({ path, payload })
      if (path === `${base}/settings`) {
        settingsState = { ...settingsState, enabled: payload.enabled, version: settingsState.version + 1 }
        return Response.json(settingsState)
      }
      if (path === `${base}/scan`) return Response.json({ scanned: 3, captured: 2 })
      if (path === `${base}/cases/${record.id}/retry`) {
        const { review: _review, error: _error, ...withoutReview } = current
        current = { ...withoutReview, status: 'pending', version: current.version + 1 }
        return Response.json(current)
      }
      if (path === `${base}/cases/${record.id}/decision`) {
        current = { ...current, status: 'banned', accountStatus: 'disabled', version: current.version + 1,
          decision: { decision: 'ban', reason: payload.reason, actorKey: 'school:root', decidedAt: at } }
        return Response.json(current)
      }
      return Response.json({ error: { code: 'UNEXPECTED', message: 'Unexpected write' } }, { status: 500 })
    }
    if (path === `${base}/settings`) return Response.json(settingsState)
    if (path === `${base}/cases`) {
      const status = url.searchParams.get('status')
      const rows = [current, historicalBan].filter(row => status === null || row.status === status)
      return page(rows)
    }
    if (path === `${base}/cases/${record.id}`) return Response.json(current)
    if (path === `${base}/cases/${historicalBan.id}`) return Response.json(historicalBan)
    return Response.json({ error: { code: 'NOT_FOUND', message: 'Not found' } }, { status: 404 })
  })
  await mount(fetch)
  expect(screen.getByText('已启用')).toBeTruthy()
  expect(screen.getByText(/接收失败累计：2/)).toBeTruthy()

  await click(button(`查看 ${record.id}`))
  expect(detail().getByText('未找到原账号')).toBeTruthy()
  expect(detail().getByText(record.text)).toBeTruthy()
  expect(detail().getByText(record.context)).toBeTruthy()
  expect(document.querySelector('img, script')).toBeNull()
  await act(async () => {
    fireEvent.change(detail().getByLabelText('人工审核理由'), { target: { value: '  Manual rationale  ' } })
  })
  expect(button('驳回风险').disabled).toBe(false)
  expect(button('重试 AI 审查').disabled).toBe(false)
  expect(button('封禁账号').disabled).toBe(false)

  await click(button('暂停自动审查'))
  expect(screen.getByText('已暂停')).toBeTruthy()
  expect(writes.at(-1)).toEqual({ path: `${base}/settings`, payload: { version: 8, enabled: false } })

  await click(button('补扫历史（最多 20 条）'))
  expect(screen.getByText('本次扫描 3 条，新增记录 2 条。')).toBeTruthy()
  expect(writes.at(-1)).toEqual({ path: `${base}/scan`, payload: {} })

  await click(button('重试 AI 审查'))
  expect(detail().getByText(/等待审查/)).toBeTruthy()
  expect(detail().getByText('版本 8')).toBeTruthy()
  expect(writes.at(-1)).toEqual({ path: `${base}/cases/${record.id}/retry`, payload: { version: 7 } })
  expect(detail().queryByText('Historical suggestion')).toBeNull()

  await click(button('封禁账号'))
  expect(screen.getByRole('alertdialog', { name: '确认封禁账号' })).toBeTruthy()
  await click(button('确认封禁'))
  expect(detail().getByText('版本 9')).toBeTruthy()
  expect(detail().getByText('账号已停用')).toBeTruthy()
  expect(detail().getByText('Manual rationale', { selector: 'pre' })).toBeTruthy()
  expect(writes.at(-1)).toEqual({
    path: `${base}/cases/${record.id}/decision`,
    payload: { version: 8, decision: 'ban', reason: 'Manual rationale' },
  })
  expect(button('驳回风险').disabled).toBe(true)
  expect(button('重试 AI 审查').disabled).toBe(true)

  await act(async () => {
    fireEvent.change(screen.getByLabelText('审核状态'), { target: { value: 'banned' } })
  })
  expect(fetch.mock.calls.at(-1)?.[0]).toBe(`${base}/cases?page=1&limit=20&status=banned`)
  await click(button(`查看 ${historicalBan.id}`))
  expect(detail().getByText('Historical admin decision')).toBeTruthy()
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
  expect(screen.getByText('已启用')).toBeTruthy()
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
