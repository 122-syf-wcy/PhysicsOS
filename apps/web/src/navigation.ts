import type { PhysicsSurfaceController, PhysicsSurfaceId } from '@product/surface-store.ts'
import { sceneRefOf } from '@product/surface-store.ts'
import { loadWorkspaceModule } from '@product/optional-modules.ts'
import { Cell } from './kernel/observable.ts'

export const PRODUCT_ROUTES: Readonly<Record<string, PhysicsSurfaceId>> = {
  '/': 'home', '/home': 'home', '/automations': 'automations', '/customizations': 'customizations',
  '/lab': 'lab', '/experiments': 'lab', '/canvases': 'canvas',
  '/whiteboards': 'whiteboard', '/courseware': 'courseware', '/projects': 'projects', '/record': 'record',
  '/paper': 'paper', '/library': 'lab', '/contribute': 'contribute', '/notice': 'notice', '/admin': 'admin',
}
const paths: Partial<Record<PhysicsSurfaceId, string>> = {
  home: '/', automations: '/automations', customizations: '/customizations',
  lab: '/experiments', canvas: '/canvases', whiteboard: '/whiteboards', courseware: '/courseware',
  projects: '/projects', record: '/record', paper: '/paper', contribute: '/contribute', notice: '/notice', admin: '/admin',
}
export function routeOf(hash: string): { path: string; id?: string; scene?: string; visualization?: string } {
  const url = new URL(hash.replace(/^#/, '') || '/', 'https://physicsos.invalid')
  const segments = url.pathname.split('/').filter(Boolean)
  const version = url.searchParams.get('visualization')
  return { path: `/${segments[0] ?? ''}`, ...(segments[1] ? { id: decodeURIComponent(segments[1]) } : {}), ...(url.searchParams.has('scene') ? { scene: url.searchParams.get('scene')! } : {}),
    ...(segments[0] === 'chat' && version && validVersion.test(version) ? { visualization: version } : {}) }
}

const validVersion = /^[A-Za-z0-9_][A-Za-z0-9._:-]{0,199}$/
type VisualizationRoute = { kind: 'projection'; versionId: string } | { kind: 'chat'; sessionId: string; versionId: string }
function visualizationOf(hash: string): VisualizationRoute | undefined {
  try {
    const route = routeOf(hash)
    if (route.path === '/visualizations' && route.id && validVersion.test(route.id)) return { kind: 'projection', versionId: route.id }
    if (route.path === '/chat' && route.id && route.visualization) return { kind: 'chat', sessionId: route.id, versionId: route.visualization }
  } catch { /* Invalid URLs never identify a private work. */ }
  return undefined
}

export const visualizationHref = (versionId: string, location: Pick<Location, 'origin' | 'pathname'> = window.location): string =>
  `${location.origin}${location.pathname}#/visualizations/${encodeURIComponent(versionId)}`

const chatPath = (id: string, version?: string): string => `/chat/${encodeURIComponent(id)}${version ? `?visualization=${encodeURIComponent(version)}` : ''}`

/** One navigation owner for ordinary pages, saved experiments, boards and browser history. */
export function installNavigation(surface: PhysicsSurfaceController, browser: Window, openSession: (id: string) => Promise<void>, error: (message: string) => void, selectedSession: () => string | undefined = () => undefined, clearSession: () => void = () => {}) {
  // Auth and account hydration publish a default home surface before the URL is read.
  // Do not replace the requested deep link with that temporary boot state.
  let disposed = false, initialized = false, routeReads = 0, applying = false, revision = 0
  const visualization = new Cell<VisualizationRoute | undefined>(visualizationOf(browser.location.hash))
  const apply = (action: () => void): void => { applying = true; try { action() } finally { applying = false } }
  const write = (path: string, replace = false, state: unknown = null): void => {
    const hash = `#${path}`
    if (browser.location.hash !== hash) browser.history[replace ? 'replaceState' : 'pushState'](state, '', `${browser.location.pathname}${browser.location.search}${hash}`)
  }
  const read = async (): Promise<void> => {
    if (disposed) return
    const ticket = ++revision
    initialized = true
    routeReads += 1
    try {
      const work = visualizationOf(browser.location.hash)
      visualization.set(work)
      if (work?.kind === 'projection') return
      const route = routeOf(browser.location.hash)
      if (route.path === '/chat' && route.id) { apply(() => surface.open('home')); await openSession(route.id); return }
      if (route.path === '/canvases') { apply(() => surface.openCanvas(route.id)); return }
      if (route.path === '/whiteboards') { apply(() => surface.openWhiteboard(route.id)); return }
      if (route.path === '/courseware') { apply(() => surface.openCourseware(route.id)); return }
      if (route.path === '/experiments' || route.path === '/lab') {
        const stored = route.scene ? surface.recent.getSnapshot().items.find(item => item.sceneId === route.scene) : undefined
        if (stored) { apply(() => surface.open('lab', sceneRefOf(stored))); return }
        if (route.id) {
          const { experimentCatalog } = await loadWorkspaceModule()
          if (disposed || revision !== ticket) return
          const ref = experimentCatalog.create(route.id)
          if (ref) { apply(() => { surface.open('lab', ref); if (route.scene) surface.setRouteNotice('这份实验记录已不可用，已打开初始实验条件。') }); return }
          error('没有找到这个实验，请从实验中心重新选择。')
        }
        apply(() => surface.openExperimentPicker()); return
      }
      const target = PRODUCT_ROUTES[route.path]
      if (target) apply(() => {
        if (target === 'home' && selectedSession() !== undefined) clearSession()
        surface.open(target)
      })
      else { apply(() => surface.open('home')); write('/', true); error('页面不存在，已返回首页。') }
    } catch (reason) { if (!disposed && revision === ticket) error(reason instanceof Error ? reason.message : '页面暂时无法打开。') }
    finally { routeReads -= 1; if (routeReads === 0 && revision === ticket) void sync() }
  }
  const sync = async (): Promise<void> => {
    if (disposed || !initialized || routeReads > 0 || applying) return
    const state = surface.store.getSnapshot(), ticket = ++revision
    const work = visualization.getSnapshot()
    if (work?.kind === 'projection') return
    if (work?.kind === 'chat') {
      if (state.surface === 'home' && selectedSession() === work.sessionId) return
      visualization.set(undefined)
    }
    if (state.surface === 'canvas') { write(`/canvases${state.canvasId ? `/${encodeURIComponent(state.canvasId)}` : ''}`); return }
    if (state.surface === 'whiteboard') { write(`/whiteboards${state.whiteboardId ? `/${encodeURIComponent(state.whiteboardId)}` : ''}`); return }
    if (state.surface === 'courseware') { write(`/courseware${state.coursewareId ? `/${encodeURIComponent(state.coursewareId)}` : ''}`); return }
    if (state.surface === 'lab' && state.sceneRef && !state.experimentPicker) {
      try {
        const { experimentCatalog } = await loadWorkspaceModule()
        if (disposed || revision !== ticket) return
        const id = experimentCatalog.idOf(state.sceneRef)
        write(`${id ? `/experiments/${encodeURIComponent(id)}` : '/lab'}?scene=${encodeURIComponent(state.sceneRef.sceneId)}`)
      } catch (reason) { error(reason instanceof Error ? reason.message : '实验目录暂时无法加载。') }
      return
    }
    const sessionId = state.surface === 'home' ? selectedSession() : undefined
    write(sessionId ? chatPath(sessionId) : paths[state.surface] ?? '/')
  }
  const navigate = (): void => { void read() }
  browser.addEventListener('hashchange', navigate); browser.addEventListener('popstate', navigate)
  const stop = surface.store.subscribe(() => { void sync() })
  return {
    read, visualization,
    session(id: string): void {
      initialized = true; ++revision
      const work = visualization.getSnapshot()
      if (work?.kind !== 'chat' || work.sessionId !== id) visualization.set(undefined)
      apply(() => surface.open('home'))
      write(chatPath(id, work?.kind === 'chat' && work.sessionId === id ? work.versionId : undefined))
    },
    inspectVisualization(sessionId: string, versionId: string): void {
      if (selectedSession() !== sessionId || !validVersion.test(versionId)) return
      initialized = true; ++revision
      const previous = visualization.getSnapshot()
      const path = chatPath(sessionId, versionId)
      if (previous?.kind === 'chat' && previous.sessionId === sessionId) {
        write(path, true, browser.history.state)
      } else {
        write(path, false, { physicsosReturnChat: sessionId })
      }
      visualization.set({ kind: 'chat', sessionId, versionId })
    },
    closeVisualization(): void {
      const work = visualization.getSnapshot()
      if (!work) return
      if (work.kind === 'chat' && browser.history.state?.physicsosReturnChat === work.sessionId) { browser.history.back(); return }
      visualization.set(undefined)
      apply(() => surface.open('home'))
      write(selectedSession() ? chatPath(selectedSession()!) : '/', true)
    },
    dispose(): void { disposed = true; ++revision; stop(); browser.removeEventListener('hashchange', navigate); browser.removeEventListener('popstate', navigate) },
  }
}
