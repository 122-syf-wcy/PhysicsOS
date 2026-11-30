// @vitest-environment jsdom
import { fireEvent, screen } from '@testing-library/react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { PlatformNoticeDialog } from '@product/PlatformNoticeDialog.tsx'
import type { AuthState } from '@product/auth-store.ts'
import { zh } from '@product/locales.ts'
import { createNoticeApi } from '@product/notice-api.ts'
import { bindSource, Cell } from '../src/kernel/observable.ts'

const path = '/physicsos/notice/platform-notice'
const account = (id: string): AuthState => ({
  status: 'authed', user: { id, schoolId: 'school', schoolName: 'School', username: id, displayName: id, role: 'TEACHER' },
})
const response = (version: number, acknowledgedVersion: number | null) => Response.json({
  notice: { title: `Announcement ${version}`, body: 'Fixture notice body', enabled: true, version, updatedAt: '', updatedBy: '' },
  acknowledgedVersion,
})

let root: Root | undefined

async function visit(auth = new Cell<AuthState>(account('first'))) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  await act(async () => { root?.unmount() })
  const host = document.createElement('div')
  document.body.replaceChildren(host)
  root = createRoot(host)
  const api = createNoticeApi(), useAuth = bindSource(auth)
  const open = async (openRequest = 0) => {
    await act(async () => { root!.render(<PlatformNoticeDialog api={api} useAuth={useAuth} t={key => zh[key]} openRequest={openRequest} />) })
  }
  await open()
  return open
}

const click = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })) })
const dialog = () => screen.queryByRole('dialog')
const close = zh['platformNotice.close'], read = zh['platformNotice.read']

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = undefined
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

it('closes for the current visit only, including Escape, and rereads on a restored visit', async () => {
  const fetch = vi.fn(() => Promise.resolve(response(5, null)))
  vi.stubGlobal('fetch', fetch)
  await visit()
  expect(dialog()).toBeTruthy()
  await click(close)
  expect(dialog()).toBeNull()
  expect(fetch).toHaveBeenCalledTimes(1)

  await visit()
  expect(dialog()).toBeTruthy()
  await act(async () => { fireEvent.keyDown(document, { key: 'Escape' }) })
  expect(dialog()).toBeNull()
  await act(async () => {
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
  })
  expect(dialog()).toBeTruthy()
  expect(fetch).toHaveBeenCalledTimes(3)
  expect(fetch.mock.calls).toEqual(Array.from({ length: 3 }, () => [path, expect.objectContaining({ cache: 'no-store' })]))
})

it('marks exactly the displayed version and shows the next one', async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(response(5, 4))
    .mockResolvedValueOnce(Response.json({ acknowledgedVersion: 5 }))
    .mockResolvedValueOnce(response(5, 5))
    .mockResolvedValueOnce(response(6, 5))
  vi.stubGlobal('fetch', fetch)
  await visit()
  await click(read)
  expect(dialog()).toBeNull()
  expect(fetch.mock.calls[1]).toEqual([`${path}/ack`, expect.objectContaining({ method: 'POST', body: '{"version":5}' })])

  await visit()
  expect(dialog()).toBeNull()
  await visit()
  expect(screen.getByRole('dialog', { name: 'Announcement 6' })).toBeTruthy()
})

it('keeps acknowledgement failures separate from closing', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(response(5, null)).mockRejectedValueOnce(new Error('Offline'))
  vi.stubGlobal('fetch', fetch)
  await visit()
  await click(read)
  expect(screen.getByRole('alert').textContent).toBe('Offline')
  await click(close)
  expect(dialog()).toBeNull()
  expect(fetch).toHaveBeenCalledTimes(2)
})

it('does not fetch for guests or carry a dismissal to another account', async () => {
  const auth = new Cell<AuthState>({ status: 'guest' })
  const fetch = vi.fn(() => Promise.resolve(response(5, null)))
  vi.stubGlobal('fetch', fetch)
  await visit(auth)
  expect(fetch).not.toHaveBeenCalled()
  await act(async () => auth.set(account('first')))
  await click(close)
  await act(async () => auth.set(account('second')))
  expect(dialog()).toBeTruthy()
})

it('manually reopens the current read notice without writing another receipt', async () => {
  const fetch = vi.fn(() => Promise.resolve(response(5, 5)))
  vi.stubGlobal('fetch', fetch)
  const auth = new Cell<AuthState>(account('first'))
  const open = await visit(auth)
  expect(dialog()).toBeNull()

  await open(1)
  expect(screen.getByRole('dialog', { name: 'Announcement 5' })).toBeTruthy()
  expect(screen.getByText(/平台公告.*已阅读/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: read })).toBeNull()
  await click(close)
  expect(fetch.mock.calls).toEqual(Array.from({ length: 2 }, () => [path, expect.objectContaining({ cache: 'no-store' })]))

  await act(async () => auth.set(account('second')))
  expect(dialog()).toBeNull()
  await open(2)
  expect(dialog()).toBeTruthy()
})

it('lets a failed manual load retry and keeps a closed pending load dismissed', async () => {
  let finishLoad!: (value: Response) => void
  const pending = new Promise<Response>(resolve => { finishLoad = resolve })
  const fetch = vi.fn().mockResolvedValueOnce(response(5, 5))
    .mockRejectedValueOnce(new Error('Offline')).mockReturnValueOnce(pending)
    .mockResolvedValueOnce(Response.json({ notice: { enabled: false } }))
  vi.stubGlobal('fetch', fetch)
  const open = await visit()
  await open(1)
  expect(screen.getByRole('alert').textContent).toBe(zh['platformNotice.loadError'])
  await click(zh['platformNotice.retry'])
  await click(close)
  await act(async () => finishLoad(response(5, null)))
  expect(dialog()).toBeNull()

  await open(2)
  expect(screen.getByRole('status').textContent).toBe(zh['platformNotice.empty'])
})
