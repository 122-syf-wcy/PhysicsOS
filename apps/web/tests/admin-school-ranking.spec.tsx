// @vitest-environment jsdom
import { fireEvent, screen, within } from '@testing-library/react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { AdminSchoolRanking } from '@product/AdminSchoolRanking.tsx'
import { createActivityApi, type ActivitySchoolRanking, type ActivitySchoolRow } from '@product/activity-api.ts'
import { AVATAR_CATALOG, avatarUrlForId } from '@product/avatar-catalog.ts'

const at = '2026-11-30T00:00:00Z'
const counts = { visits: 7, opens: 5, uses: 3, activeUsers: 2 }
const school: ActivitySchoolRow = {
  rank: 1, schoolId: 'qinghe', schoolName: '青河中学', ...counts,
  avatars: { asOf: at, eligibleUsers: 2, adoptedUsers: 0, otherUsers: 2, distribution: [] },
}

function rankingResponse(rows: readonly ActivitySchoolRow[], extra: Partial<ActivitySchoolRanking> = {}): Response {
  return Response.json({
    version: 1, timezone: 'Asia/Shanghai', from: '2026-11-24', to: '2026-11-30', collectionStartedAt: at, updatedAt: at,
    integrity: { state: 'complete', codes: [], pendingReceipts: 0, sources: [] }, rankingExclusions: { schoolIds: [], accounts: [] },
    scope: 'platform', total: rows.length, page: 1, pageSize: 20, sort: 'uses', order: 'desc',
    overview: { schools: rows.length, ...counts, adoptedUsers: 0 }, rows, ...extra,
  } satisfies ActivitySchoolRanking)
}

let root: Root | undefined
const click = (element: HTMLElement) => act(async () => { fireEvent.click(element) })
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const table = () => within(screen.getByRole('table', { name: '学校使用量排序表' }))
const snapshot = () => screen.getByRole('region', { name: `${school.schoolName} 当前头像分布` })

async function mount(fetch: typeof globalThis.fetch) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  root = createRoot(document.body.appendChild(document.createElement('div')))
  const api = createActivityApi({ fetch })
  await act(async () => { root!.render(<AdminSchoolRanking api={api} isSuper />) })
}

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = undefined
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

it('shows school names and IDs, with initials for missing, external, or failed logos', async () => {
  const logoPath = '/school-logos/qinghe.webp'
  const rows = [
    { ...school, schoolLogoUrl: logoPath },
    { ...school, schoolId: 'yunshan', schoolName: '云山中学' },
    { ...school, schoolId: 'xinghai', schoolName: '星海中学', schoolLogoUrl: 'https://images.example.invalid/school.webp' },
  ]
  await mount(vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(rankingResponse(rows)))

  for (const row of rows) {
    const identity = table().getByRole('rowheader', { name: new RegExp(row.schoolName) })
    expect(within(identity).getByText(row.schoolName)).toBeTruthy()
    expect(within(identity).getByText(row.schoolId)).toBeTruthy()
    if (row.schoolId === school.schoolId) {
      const logo = identity.querySelector('img')!
      expect(logo.getAttribute('src')).toBe(logoPath)
      await act(async () => { fireEvent.error(logo) })
    }
    expect(identity.querySelector('img')).toBeNull()
    expect(within(identity).getByText(row.schoolName[0]!)).toBeTruthy()
  }
})

it('toggles school and adoption sorts, resets pagination, and keeps header focus while loading', async () => {
  let finishLoad!: (value: Response) => void
  const pending = new Promise<Response>(resolve => { finishLoad = resolve })
  const result = (sort: ActivitySchoolRanking['sort'], order: ActivitySchoolRanking['order'], page = 1) =>
    rankingResponse([school], { total: 21, page, sort, order })
  const transport = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(result('uses', 'desc'))
    .mockResolvedValueOnce(result('uses', 'desc', 2))
    .mockReturnValueOnce(pending)
    .mockResolvedValueOnce(result('schoolName', 'asc', 2))
    .mockResolvedValueOnce(result('schoolName', 'desc'))
    .mockResolvedValueOnce(result('adoptedUsers', 'desc'))
    .mockResolvedValueOnce(result('adoptedUsers', 'asc'))
  await mount(transport)

  const expectSort = (name: string, direction: 'ascending' | 'descending') => {
    expect(table().getAllByRole('columnheader').filter(header => header.hasAttribute('aria-sort'))).toHaveLength(1)
    expect(table().getByRole('columnheader', { name }).getAttribute('aria-sort')).toBe(direction)
  }
  expectSort('有效使用', 'descending')
  await click(button('下一页'))
  expect(button('上一页').disabled).toBe(false)

  const nameSort = button('学校')
  const ranking = screen.getByRole('region', { name: '学校用量排行' })
  nameSort.focus()
  await click(nameSort)
  expect(ranking.getAttribute('aria-busy')).toBe('true')
  expectSort('学校', 'ascending')
  expect(document.activeElement).toBe(nameSort)
  await act(async () => { finishLoad(result('schoolName', 'asc')) })
  expect(ranking.getAttribute('aria-busy')).toBe('false')
  expect(document.activeElement).toBe(nameSort)
  expect(button('上一页').disabled).toBe(true)

  await click(button('下一页'))
  await click(button('学校'))
  expectSort('学校', 'descending')
  expect(button('上一页').disabled).toBe(true)
  await click(button('当前头像采用'))
  expectSort('当前头像采用', 'descending')
  await click(button('当前头像采用'))
  expectSort('当前头像采用', 'ascending')

  expect(transport.mock.calls.map(([request]) => {
    const { pathname, searchParams } = new URL(String(request), 'http://localhost')
    expect(pathname).toBe('/physicsos/admin/activity/v1/schools')
    return ['sort', 'order', 'page'].map(key => searchParams.get(key))
  })).toEqual([
    ['uses', 'desc', '1'], ['uses', 'desc', '2'], ['schoolName', 'asc', '1'], ['schoolName', 'asc', '2'],
    ['schoolName', 'desc', '1'], ['adoptedUsers', 'desc', '1'], ['adoptedUsers', 'asc', '1'],
  ])
})

it('shows all 12 allowed thumbnails and keeps equal-count entries in snapshot order in both directions', async () => {
  const users = [2, 9, 0, 9, 6, 4, 6, 1, 2, 4, 1, 0]
  const distribution = AVATAR_CATALOG.map(({ id, name }, index) => ({ id, label: name, path: avatarUrlForId(id), users: users[index]! }))
  const avatars = { ...school.avatars, eligibleUsers: 48, adoptedUsers: 44, otherUsers: 4, distribution }
  const transport = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(rankingResponse([{ ...school, avatars }]))
  await mount(transport)

  const identity = table().getByRole('rowheader', { name: new RegExp(school.schoolName) })
  const expand = within(identity).getByRole('button', { name: '查看头像' })
  expect(expand.getAttribute('aria-expanded')).toBe('false')
  await click(expand)
  const panel = snapshot()
  expect(expand.getAttribute('aria-expanded')).toBe('true')
  expect(expand.getAttribute('aria-controls')).toBe(panel.id)
  const order = within(panel).getByRole<HTMLSelectElement>('combobox', { name: '头像人数排序' })
  const expectThumbnails = (indices: number[]) => {
    const tiles = within(panel).getAllByRole('listitem')
    expect(tiles).toHaveLength(12)
    indices.forEach((index, position) => {
      const avatar = distribution[index]!, tile = tiles[position]!
      expect(tile.querySelector('img')?.getAttribute('src')).toBe(avatar.path)
      expect(within(tile).getByText(avatar.label)).toBeTruthy()
      expect(within(tile).getByText(`${avatar.users} 人`)).toBeTruthy()
    })
  }
  expect(order.value).toBe('desc')
  expectThumbnails([1, 3, 4, 6, 5, 9, 0, 8, 7, 10, 2, 11])
  await act(async () => { fireEvent.change(order, { target: { value: 'asc' } }) })
  expectThumbnails([2, 11, 7, 10, 0, 8, 5, 9, 4, 6, 1, 3])
  expect(transport).toHaveBeenCalledTimes(1)
})

it('shows the empty snapshot fallback without a thumbnail list or sort control', async () => {
  await mount(vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(rankingResponse([school])))
  await click(button('查看头像'))
  const panel = within(snapshot())
  expect(panel.getByText('暂无头像分布。')).toBeTruthy()
  expect(panel.queryByRole('list')).toBeNull()
  expect(panel.queryByRole('combobox', { name: '头像人数排序' })).toBeNull()
})
