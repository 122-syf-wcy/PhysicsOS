// Product pages. js/ui.js is the product's own React components and stylesheet (tools/compile-ui.mjs); this module mounts
// them into the film page and re-renders them, synchronously, with whatever state a frame asks for.
import * as UI from './ui.js'
import * as stage from './stage.js'
import * as engine from './engine.js'

export { UI }
export const SIDEBAR = 278            // the product's default sidebar width, as measured on the live site at 1920 wide
export const NOW = Date.UTC(2026, 10, 12, 12, 0, 0)   // the film's "now": relative times in the sidebar never depend on the render day

let app, sidebarRoot, mainRoot, mainKind = null
const CREDIT = 'PhysicsOS · v2.2.1'    // experiment-packages/lab-collection, current version

export function boot() {
  Date.now = () => NOW
  UI.mountPhysicsOSChrome()
  app = document.createElement('div'); app.id = 'app'
  app.innerHTML = '<aside id="app-sidebar"></aside><main id="app-main"><div id="app-main-root"></div></main>'
  document.getElementById('pages').append(app)
  sidebarRoot = UI.mount(app.querySelector('#app-sidebar'))
  mainRoot = UI.mount(app.querySelector('#app-main-root'))
}

const USER = { displayName: '同学', username: 'student', schoolName: 'PhysicsOS 开放学校', role: 'STUDENT' }
const minutes = n => NOW - n * 60000

/** Left column. `recent` = [{ id, title, domain, minutesAgo }], `sessions` = [{ title, minutesAgo }]. */
export function sidebar({ surface = 'lab', recent = [], sessions = [] } = {}) {
  UI.show(sidebarRoot, UI.h(UI.Sidebar, {
    t: UI.t, surface, user: USER, width: SIDEBAR,
    recent: recent.map(r => ({ sceneId: `${r.id}-film`, title: r.title, domain: r.domain, kind: 'experiment', updatedAt: new Date(minutes(r.minutesAgo)).toISOString() })),
    sessions: sessions.map((s, i) => ({ id: `session-${i}`, displayTitle: s.title, updatedAt: minutes(s.minutesAgo) })),
  }))
}

/** 实验工作台 for one runtime snapshot. Returns the element the 3D stage was put in. */
const setMainHeight = h => { const main = app.querySelector('#app-main'); if (main.dataset.h !== String(h)) { main.dataset.h = String(h); main.style.height = `${h}px`; app.style.height = `${h}px` } }

export function workspace(snapshot, { id, running = true, dataTab = 'charts', dataOpen = true, selected = 'scene', inspectorTab = 'properties', focused = false } = {}) {
  if (mainKind !== 'lab:' + id) { stage.placeFree(); mainKind = 'lab:' + id; UI.show(mainRoot, null) }   // a different experiment: start from a fresh page
  setMainHeight(1080)
  UI.show(mainRoot, UI.h(UI.Workspace, { key: id, snapshot, t: UI.t, running, dataTab, dataOpen, selected, focused, experimentMeta: UI.experimentMetaOf(id), credit: CREDIT }))
  // the inspector keeps its own tab state, like in the product: click the tab if it is not the one this frame wants
  const tabs = [...app.querySelectorAll(`.${UI.classes.lab.inspectorTab}`)]
  const want = tabs[['properties', 'readings', 'checks'].indexOf(inspectorTab)]
  if (want && want.getAttribute('aria-selected') !== 'true') UI.act(() => want.click())
  const slot = app.querySelector('[data-film-stage-slot]')
  stage.placeIn(slot)
  return slot
}

/** 实验中心. */
export function picker({ recent = [], tall = 1080 } = {}) {
  if (mainKind !== 'picker') { stage.placeFree(); stage.hide(); mainKind = 'picker'; UI.show(mainRoot, null) }
  setMainHeight(tall)   // a taller window shows more shelves at once; the camera then travels down them
  UI.show(mainRoot, UI.h(UI.Picker, { key: 'picker', t: UI.t, recent: recent.map(r => ({ sceneId: `${r.id}-film`, title: r.title, domain: r.domain, kind: 'experiment', updatedAt: new Date(minutes(r.minutesAgo)).toISOString() })) }))
  return app.querySelector('#app-main-root')
}

export function showApp(on) { app.style.display = on ? '' : 'none' }
export const $ = sel => app.querySelector(sel)
export const $$ = sel => [...app.querySelectorAll(sel)]

/* Card covers. The product's covers are generated picture plates; here every cover is the experiment itself, drawn once by
   the product's 3D renderer (a little way into its run) and copied into the card. */
const coverCache = new Map()
function coverOf(id) {
  if (!coverCache.has(id)) {
    const total = engine.snapshot('cover:' + id, id, {}).clock.total
    const snap = engine.snapshot('cover:' + id, id, { time: total * 0.4 })
    stage.placeFree({ w: 640, h: 400, ui: 1 }); stage.draw(snap, {}, 2)
    const copy = document.createElement('canvas'); copy.width = 1280; copy.height = 800
    copy.getContext('2d').drawImage(document.querySelector('#canvas canvas'), 0, 0, 1280, 800)
    coverCache.set(id, copy); engine.drop('cover:' + id)
  }
  return coverCache.get(id)
}
export function covers() {
  const seats = $$('canvas[data-film-art]').filter(seat => seat.dataset.painted !== '1')
  if (seats.length === 0) return
  for (const seat of seats) {
    const id = seat.dataset.template, w = Math.max(1, seat.clientWidth), h = Math.max(1, seat.clientHeight)
    seat.width = Math.round(w * 2.5); seat.height = Math.round(h * 2.5); seat.dataset.painted = '1'
    if (!id) continue
    const source = coverOf(id), scale = Math.max(seat.width / source.width, seat.height / source.height)
    const sw = seat.width / scale, sh = seat.height / scale
    seat.getContext('2d').drawImage(source, (source.width - sw) / 2, (source.height - sh) / 2, sw, sh, 0, 0, seat.width, seat.height)
  }
  stage.placeFree(); stage.hide()
}
