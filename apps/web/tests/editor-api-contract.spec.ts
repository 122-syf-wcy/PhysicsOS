import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCanvasApi } from '@product/canvas/api.ts'
import { coursewareCoverUrl, createCoursewareHttpApi, type CoursewareApi } from '@product/courseware/api.ts'
import { createCoursewareController } from '@product/courseware/controller.ts'
import type { CoursewareRecord, CoursewareVersion } from '@product/courseware/types.ts'
import { createWhiteboardHttpApi } from '@product/whiteboard/persistence.ts'

const owner = { schoolId: 'school-a', username: 'teacher1' }
const manifestDigest = 'a'.repeat(64)
const head = {
  id: 'canvas-1', title: '力学画布', version: 1, generation: 1, changeSeq: 1,
  manifestDigest, createdAt: '2026-11-24T10:00:00Z', updatedAt: '2026-11-24T10:00:00Z',
}
const manifest = {
  schemaVersion: 1 as const, id: head.id, title: head.title, createdAt: head.createdAt, updatedAt: head.updatedAt,
  viewport: { x: 0, y: 0, zoom: 1 }, nodes: [], edges: [], instances: [], snapshots: [], comparisons: [],
}

afterEach(() => vi.unstubAllGlobals())

describe('Python editor endpoints match their strict client contracts', () => {
  it('accepts empty and populated canvas change feeds with numeric cursors', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ changes: [], cursor: 0, hasMore: false }))
      .mockResolvedValueOnce(Response.json({ changes: [{ seq: 1, head, operation: 'create', mutationId: 'mutation-1' }], cursor: 1, hasMore: false }))
    const api = createCanvasApi(fetcher, owner)

    await expect(api.changes(0)).resolves.toEqual({ changes: [], cursor: 0, hasMore: false })
    await expect(api.changes(0)).resolves.toMatchObject({
      changes: [{ seq: 1, operation: 'create', mutationId: 'mutation-1', head }], cursor: 1, hasMore: false,
    })
  })

  it('accepts the server workbench policy and created manifest response', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ schemaVersion: 1, limits: {
        maxBytes: 64 * 1024 * 1024, maxJsonNodes: 2_000_000, maxDepth: 256, maxObjects: 50_000,
        maxReferences: 250_000, maxReferencesPerObject: 16_384, maxIssues: 128,
      } }))
      .mockResolvedValueOnce(Response.json({ head, manifest, replayed: false }))
      .mockResolvedValueOnce(Response.json({ digest: manifestDigest, kind: 'manifest', bytes: 1, byteLength: 1, existed: false }))
    const api = createCanvasApi(fetcher, owner)

    await expect(api.resourcePolicy()).resolves.toMatchObject({ schemaVersion: 1, limits: { maxBytes: 64 * 1024 * 1024 } })
    await expect(api.create({ id: head.id, title: head.title, mutationId: 'mutation-1' })).resolves.toMatchObject({ head, manifest })
    await expect(api.putObject(head.id, manifestDigest, manifest)).resolves.toMatchObject({ digest: manifestDigest, kind: 'manifest' })
    expect(fetcher.mock.calls[2]?.[1]?.headers).toMatchObject({ 'x-physicsos-object-kind': 'manifest' })
  })

  it('accepts bare whiteboard summaries, complete records, image metadata and generation jobs', async () => {
    const timestamp = '2026-11-24T10:00:00Z'
    const document = {
      schemaVersion: 1, id: 'board-1', title: '力学板书', scene: { elements: [], appState: {} },
      sourceImages: [], appliedGenerationIds: [],
    }
    const source = {
      id: 'image-1', mimeType: 'image/png', width: 1, height: 1, viewBox: { x: 0, y: 0, width: 1, height: 1 },
      byteLength: 1, sha256: manifestDigest, createdAt: timestamp,
    }
    const generation = {
      id: 'job-1', whiteboardId: document.id, imageId: source.id, generation: 1,
      status: 'error', error: 'Image recognition is not configured.',
    }
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json([{ id: document.id, title: document.title, revision: 1, generation: 1, updatedAt: timestamp }]))
      .mockResolvedValueOnce(Response.json({ document, revision: 1, generation: 1, updatedAt: timestamp }))
      .mockResolvedValueOnce(Response.json(source))
      .mockResolvedValueOnce(Response.json({ source, base64: 'AQ==' }))
      .mockResolvedValueOnce(Response.json(generation))
      .mockResolvedValueOnce(Response.json(generation))
      .mockResolvedValueOnce(Response.json({ ...generation, status: 'cancelled' }))
    vi.stubGlobal('fetch', fetcher)
    const api = createWhiteboardHttpApi({ owner: () => owner })

    await expect(api.list({})).resolves.toMatchObject([{ id: document.id, revision: 1, generation: 1 }])
    await expect(api.read({ id: document.id })).resolves.toMatchObject({ document, revision: 1, generation: 1 })
    await expect(api.uploadImage({ whiteboardId: document.id, file: new File([Uint8Array.of(1)], 'image.png', { type: 'image/png' }), operationId: 'upload-1' }))
      .resolves.toMatchObject({ id: source.id, width: 1, height: 1, viewBox: source.viewBox })
    await expect(api.readImage({ whiteboardId: document.id, imageId: source.id }))
      .resolves.toMatchObject({ source, blob: expect.any(Blob) })
    const request = { whiteboardId: document.id, imageId: source.id, expectedRevision: 1, expectedGeneration: 1, operationId: 'generate-1' }
    await expect(api.startGeneration(request)).resolves.toEqual(generation)
    await expect(api.readGeneration({ whiteboardId: document.id, jobId: generation.id })).resolves.toEqual(generation)
    await expect(api.cancelGeneration({ ...request, jobId: generation.id })).resolves.toMatchObject({ status: 'cancelled' })
  })
})

describe('courseware cover contract', () => {
  const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  const cover = new Blob([Uint8Array.from(atob(pngBase64), char => char.charCodeAt(0))], { type: 'image/png' })
  const html = '<!doctype html><title>Courseware</title>'
  const file = new Blob([html], { type: 'text/html' })

  it('sends complete PNG bytes when supplied and omits the field for HTML-only imports', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({}))
    const api = createCoursewareHttpApi({ owner: () => owner, fetch: fetcher })
    const input = { title: 'Courseware', description: '', operationId: 'import-1' }
    const expected = { ...input, htmlBase64: btoa(html) }

    await api.importFile({ ...input, file })
    await api.importFile({ ...input, file, cover })
    await api.importFile({ ...input, file, cover, deckId: 'deck-a', expectedActiveId: 'v1' })

    expect(fetcher.mock.calls.map(([url, init]) => [url, init?.method, JSON.parse(String(init?.body))])).toEqual([
      ['/physicsos/courseware', 'POST', expected],
      ['/physicsos/courseware', 'POST', { ...expected, coverBase64: pngBase64 }],
      ['/physicsos/courseware/deck-a/versions', 'POST', { ...expected, coverBase64: pngBase64, expectedActiveId: 'v1' }],
    ])
    expect(coursewareCoverUrl('deck/a', 'v2?#')).toBe('/physicsos/courseware/deck%2Fa/cover/v2%3F%23')
  })

  it('forwards replacement covers and refreshes the card when rolling back to a coverless version', async () => {
    const timestamp = '2026-11-24T10:00:00Z'
    const version = (id: string, number: number): CoursewareVersion => ({
      id, number, createdAt: timestamp, mode: 'document', adapterVersion: 'document-v1', slideIds: ['document'], width: 1920, height: 1080,
      source: { digest: manifestDigest, bytes: file.size }, content: { digest: manifestDigest, bytes: file.size }, csp: '', securityVersion: 1,
    })
    const initial: CoursewareRecord = {
      deck: { id: 'deck-a', title: 'Courseware', description: '', lifecycle: 'active', sharing: 'private', activeVersionId: 'v1', versionCount: 1, revision: 1, updatedAt: timestamp, mine: true, canManage: true, canTeach: true, schoolId: owner.schoolId },
      versions: [version('v1', 1)],
    }
    const updated: CoursewareRecord = { deck: { ...initial.deck, activeVersionId: 'v2', versionCount: 2, revision: 2, cover: { width: 1, height: 1 } }, versions: [version('v2', 2), ...initial.versions] }
    const reverted: CoursewareRecord = { ...updated, deck: { ...initial.deck, versionCount: 2, revision: 3 } }
    const other = { ...initial.deck, id: 'deck-b' }
    let record = initial
    const importFile = vi.fn<CoursewareApi['importFile']>(async () => { record = updated; return record })
    const api: CoursewareApi = {
      ...createCoursewareHttpApi({ owner: () => owner }),
      capabilities: async () => ({ capability: 'courseware-v1', schemaVersion: 1, enabled: true, canImport: true, canTeach: true, writesEnabled: true, limits: { maxCoverBytes: 2 * 1024 * 1024, maxFileBytes: 16 * 1024 * 1024, maxAnnotationBytes: 1024, maxVersionsPerDeck: 10 } }),
      list: async ({ cursor }) => cursor ? { items: [other], nextCursor: 'last' } : { items: [record.deck], nextCursor: 'next' },
      read: async () => record,
      activate: async () => { record = reverted; return record },
      ticket: async () => ({ wrapperUrl: '/ticket', nonce: 'nonce', expiresAt: timestamp, presentation: record.versions[0]! }),
      lessons: async () => [],
      importFile,
    }
    const controller = createCoursewareController({ api, getNamespace: () => 'courseware-test', cache: { activate: async () => {}, read: async () => undefined, write: async () => true } })

    await controller.initialize()
    await controller.open(initial.deck.id)
    await expect(controller.importFile(file, initial.deck.title, '', true, cover)).resolves.toBe(initial.deck.id)
    expect(importFile).toHaveBeenCalledWith(expect.objectContaining({ file, cover, deckId: initial.deck.id, expectedActiveId: 'v1' }))
    expect(controller.getSnapshot().items[0]).toEqual(updated.deck)
    await controller.list(undefined, true)

    await controller.activateVersion('v1')
    controller.close()
    expect(controller.getSnapshot().items).toEqual([reverted.deck, other])
    expect(controller.getSnapshot().nextCursor).toBe('last')
    controller.dispose()
  })
})
