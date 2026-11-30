// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { HomeBrand } from '../../../packages/product-ui/src/client/HomeBrand.tsx'
import { zh } from '../../../packages/product-ui/src/client/locales.ts'
import { installNavigation, PRODUCT_ROUTES, routeOf, visualizationHref } from '../src/navigation.ts'
import { createPhysicsSurfaceController } from '@product/surface-store.ts'
import { createMechanicsScene } from '@physicsos/physics-scene'
import { QuestionCodeCanvas } from '@product/experiments/QuestionCodeCanvas.tsx'
import { questionCodeGenerationStatus, questionCodeValidationPassed, type QuestionCodeJobView } from '@product/experiments/question-code-api.ts'
import type { CodeExperimentRef, CodeVisualizationState } from '@product/physics-code-types.ts'

/** Source composition checks complement the server's real-browser acceptance; they do not claim end-to-end success. */
describe('independent product presentation', () => {
  it('renders the actual product brand without any Harness context or plugin loader', () => {
    const html = renderToStaticMarkup(createElement(HomeBrand, { t: key => zh[key] }))
    expect(html).toContain('/physicsos/brand/physicsos-mark-128.png')
    expect(html).toContain('让好奇发生')
  })
  it('retains saved experiment and authored-document identities in routes', () => {
    expect(routeOf('#/experiments/convex-lens?scene=saved%2Fone')).toEqual({ path: '/experiments', id: 'convex-lens', scene: 'saved/one' })
    expect(routeOf('#/whiteboards/board-a')).toEqual({ path: '/whiteboards', id: 'board-a' })
    expect(routeOf('#/courseware/deck-a')).toEqual({ path: '/courseware', id: 'deck-a' })
  })
  it('assembles the retained private-experiment component without a Harness context', () => {
    const scene = createMechanicsScene({ sceneId: 'standalone-scene', model: 'projectile_motion' })
    const html = renderToStaticMarkup(createElement(QuestionCodeCanvas, { scene }))
    expect(html).toContain('data-question-code-status="historical"')
    expect(html).toContain('当前场景演示')
    expect(html).not.toContain('<iframe')
  })
})

describe('product route ownership', () => {
  it('keeps private version routes independent of the session and never copies preview tickets or queries', async () => {
    const original = window.location.href
    window.history.replaceState(null, '', '/app?ticket=discard#/visualizations/v1')
    const surface = createPhysicsSurfaceController(), opened: string[] = []
    const nav = installNavigation(surface, window, async id => { opened.push(id) }, message => { throw new Error(message) })
    try {
      await nav.read(); surface.open('home')
      expect(nav.visualization.getSnapshot()).toEqual({ kind: 'projection', versionId: 'v1' })
      expect(window.location.hash).toBe('#/visualizations/v1'); expect(opened).toEqual([])
      expect(visualizationHref('v1')).toBe(`${location.origin}/app#/visualizations/v1`)
      nav.closeVisualization(); expect(nav.visualization.getSnapshot()).toBeUndefined(); expect(window.location.hash).toBe('#/')
    } finally { nav.dispose(); window.history.replaceState(null, '', original) }
  })
  it('uses one split history entry when changing versions and restores the same chat on Back/Forward', async () => {
    const original = window.location.href
    window.history.replaceState(null, '', '/#/chat/s1')
    const surface = createPhysicsSurfaceController(), nav = installNavigation(surface, window, async () => {}, message => { throw new Error(message) }, () => 's1')
    try {
      await nav.read(); const before = history.length
      nav.inspectVisualization('other', 'unrelated'); expect(nav.visualization.getSnapshot()).toBeUndefined()
      nav.inspectVisualization('s1', 'v1'); nav.inspectVisualization('s1', 'v2'); surface.open('home')
      expect(history.length).toBe(before + 1); expect(window.location.hash).toBe('#/chat/s1?visualization=v2')
      const back = new Promise<void>(ok => window.addEventListener('hashchange', () => ok(), { once: true }))
      nav.closeVisualization(); await back; expect(nav.visualization.getSnapshot()).toBeUndefined(); expect(location.hash).toBe('#/chat/s1')
      const forward = new Promise<void>(ok => window.addEventListener('hashchange', () => ok(), { once: true }))
      history.forward(); await forward; expect(nav.visualization.getSnapshot()).toEqual({ kind: 'chat', versionId: 'v2', sessionId: 's1' })
    } finally { nav.dispose(); window.history.replaceState(null, '', original) }
  })
  it.each([
    ['/whiteboards/board-a', 'whiteboard', { whiteboardId: 'board-a' }],
    ['/courseware/deck-a', 'courseware', { coursewareId: 'deck-a' }],
    ['/canvases/canvas-a', 'canvas', { canvasId: 'canvas-a' }],
    ['/record', 'record', {}], ['/paper', 'paper', {}], ['/admin', 'admin', {}],
  ] as const)('preserves %s through authenticated account hydration', async (path, surfaceId, identity) => {
    const original = window.location.href
    window.history.replaceState(null, '', `/#${path}`)
    let account: { key: string } | undefined
    const surface = createPhysicsSurfaceController(undefined, undefined, undefined, { account: () => account })
    const navigation = installNavigation(surface, window, async () => {}, message => { throw new Error(message) })
    try {
      account = { key: 'school|alice' }; surface.refreshAccount()
      expect(window.location.hash).toBe(`#${path}`)
      await navigation.read()
      expect(surface.store.getSnapshot()).toMatchObject({ surface: surfaceId, ...identity })
      expect(window.location.hash).toBe(`#${path}`)
    } finally { navigation.dispose(); window.history.replaceState(null, '', original) }
  })
  it('does not replace an asynchronous deep link during account hydration', async () => {
    const original = window.location.href
    window.history.replaceState(null, '', '/#/chat/session-a')
    let account: { key: string } | undefined, finishOpen!: () => void
    const surface = createPhysicsSurfaceController(undefined, undefined, undefined, { account: () => account })
    const navigation = installNavigation(surface, window, () => new Promise<void>(resolve => { finishOpen = resolve }), message => { throw new Error(message) }, () => 'session-a')
    try {
      const reading = navigation.read()
      account = { key: 'school|alice' }; surface.refreshAccount()
      expect(window.location.hash).toBe('#/chat/session-a')
      finishOpen(); await reading
      expect(window.location.hash).toBe('#/chat/session-a')
    } finally { navigation.dispose(); window.history.replaceState(null, '', original) }
  })
  it('keeps the selected chat URL when a streamed scene updates its surface', async () => {
    const original = window.location.href
    window.history.replaceState(null, '', '/#/chat/session-a')
    const surface = createPhysicsSurfaceController(), opened: string[] = []
    const navigation = installNavigation(surface, window, async id => { opened.push(id) }, message => { throw new Error(message) }, () => 'session-a')
    try {
      await navigation.read()
      const scene = createMechanicsScene({ sceneId: 'streamed', model: 'projectile_motion' })
      surface.openTransient('home', { sceneId: scene.id, scene })
      expect(opened).toEqual(['session-a'])
      expect(window.location.hash).toBe('#/chat/session-a')
      expect(PRODUCT_ROUTES).toMatchObject({ '/record': 'record', '/paper': 'paper', '/admin': 'admin', '/courseware': 'courseware', '/whiteboards': 'whiteboard' })
    } finally { navigation.dispose(); window.history.replaceState(null, '', original) }
  })
})

describe('migrated private-experiment lifecycle', () => {
  const ref: CodeExperimentRef = { status: 'ready', rendererKind: 'independent', artifactId: 'artifact-a', ownerSessionId: 'owner-a',
    sceneId: 'scene-a', sceneRevision: 3, sceneSha256: 'a'.repeat(64), experimentId: 'projectile-horizontal', sha256: 'b'.repeat(64),
    title: '本题实验', childSessionId: 'child-a', createdAt: '2026-11-20T00:00:00Z' }
  const job: QuestionCodeJobView = { jobId: 'job-a', status: 'ready', sceneId: ref.sceneId, sceneRevision: ref.sceneRevision,
    sceneSha256: ref.sceneSha256, resultSha256: ref.sha256, attempts: [], updatedAt: ref.createdAt, validation: { passed: true, checks: [] } }

  it('requires the published scene reference after a job finishes and preserves the owner/revision binding', () => {
    const marker: CodeVisualizationState = { status: 'generating', jobId: job.jobId, ownerSessionId: ref.ownerSessionId,
      sceneId: ref.sceneId, sceneRevision: ref.sceneRevision, deadlineAt: 200 }
    const scene = { id: ref.sceneId, revision: ref.sceneRevision }
    expect(questionCodeGenerationStatus(marker, scene, ref.ownerSessionId, 100, job)).toBe('publishing')
    expect(questionCodeGenerationStatus(marker, scene, 'another-owner', 100, job)).toBe('owner-mismatch')
    expect(questionCodeGenerationStatus(marker, { ...scene, revision: 4 }, ref.ownerSessionId, 100, job)).toBe('stale')
    expect(marker.status).toBe('generating')
  })
  it('accepts isolation only for the current job and exact scene/source identities', () => {
    expect(questionCodeValidationPassed(job, ref, job.jobId)).toBe(true)
    for (const patch of [{ jobId: 'old-job' }, { sceneId: 'old-scene' }, { sceneRevision: 2 },
      { sceneSha256: 'c'.repeat(64) }, { resultSha256: 'c'.repeat(64) }, { status: 'candidate' as const }, { validation: { passed: false, checks: [] } }]) {
      expect(questionCodeValidationPassed({ ...job, ...patch }, ref, job.jobId)).toBe(false)
    }
  })
})
