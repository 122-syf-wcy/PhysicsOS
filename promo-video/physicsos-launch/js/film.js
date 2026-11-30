// 《别背了，做一遍》. The selected readings set the cut; the product itself draws every experiment and page.
import { clamp, lerp, seg, eio, eo } from '/core/lib.js'
import * as engine from './engine.js'
import * as stage from './stage.js'
import * as pages from './pages.js'
import * as ov from './overlay.js'
import * as plate from './plate.js'
import * as browser from './browser.js'

export let DUR = 0, EV = []
let S, C
const world = document.getElementById('world')
const wallCanvas = document.getElementById('wall'), wallCtx = wallCanvas.getContext('2d')
const LENS_FRAME = { min: [-37, -15, -7], max: [37, 13, 7] }
const label = id => engine.templates.find(x => x.id === id)
const group = domain => pages.UI.t(`lab.template.group.${domain}`)
const round = x => Math.round(x * 100) / 100
const move = (t, a, b, from, to) => lerp(from, to, eio(seg(t, a, b)))
const centreOf = node => { const r = node.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } }
const SIDE = () => ({
  surface: 'lab',
  recent: ['convex-lens', 'spring-oscillator', 'buoyancy', 'collision-elastic', 'wave-travelling'].map((id, i) => ({ id, title: label(id).label, domain: label(id).domain, minutesAgo: [0, 6, 18, 41, 95][i] })),
  sessions: [],
})

function camera(z, cx = 960, cy = 540, height = 1080) {
  const x = clamp(960 - cx * z, 1920 - 1920 * z, 0), y = clamp(540 - cy * z, 1080 - height * z, 0)
  world.style.transform = `translate(${x.toFixed(3)}px,${y.toFixed(3)}px) scale(${z.toFixed(6)})`
  // Re-layout SVGs at this frame's scale, not the scale inherited from the previous seek.
  for (const svg of world.querySelectorAll('svg')) {
    const display = svg.style.display; svg.style.display = 'none'; void svg.getBoundingClientRect(); svg.style.display = display
  }
}

function lensSnapshot(key, u = 30, screen = 15) {
  return engine.snapshot(key, 'convex-lens', {
    params: { 'object-distance': round(u), 'screen-distance': round(screen), 'focal-length': 10, 'object-height': 3 },
    observables: { rays: true, image: true, guides: true },
    time: 0,
  })
}

function workspace(snap, { focused = true, checks = false, view = {}, sharp = 2 } = {}) {
  pages.showApp(true); pages.sidebar(SIDE())
  pages.workspace(snap, { id: 'convex-lens', focused, dataOpen: false, running: false, inspectorTab: checks ? 'checks' : 'properties' })
  stage.draw(snap, { yaw: -.48, pitch: .23, zoom: 1, pan: { x: 0, y: -.05 }, full: false, frameBounds: LENS_FRAME, ...view }, sharp)
  window.FILM_STATE = { ...window.FILM_STATE,
    readout: snap.view.overlay.readout, objects: snap.view.opticalObjects,
    images: snap.view.opticalImages, screens: snap.view.opticalScreens,
    rays: snap.view.opticalRays, inspector: snap.inspector,
  }
}

function subtitles(t) {
  const cue = S.subtitles.find(c => t >= c.t && t < c.end)
  if (cue) ov.subtitle(cue.text.replace(/[，。；]$/u, ''), { o: Math.min(1, seg(t, cue.t, cue.t + .08)), y: 974 })
}

/* ───────────── the desk: the notebook, then the real page inside the laptop ───────────── */
function desk(t) {
  workspace(lensSnapshot('desk'), { sharp: 2 })
  browser.show(100)
  const notebook = plate.rect(1160, 1500, 2100), wide = plate.rect(1920, 1080, 3840)
  const pulled = plate.mix(notebook, wide, eio(seg(t, 0, C.stop - .5)))
  const enter = eio(seg(t, C.enterStart, C.enterEnd))
  const view = plate.mix(pulled, plate.inside('desk'), enter)
  plate.show('desk', view, { on: eo(seg(t, C.screenOn, C.screenOn + .55)), enter, frame: Math.round(t * S.fps), grainAmount: .045 })
  const fade = 1 - seg(t, C.screenOn + .15, C.enterStart)
  if (t >= C.stop && fade > 0) ov.title([{ text: '别背了', u: seg(t, C.stop, C.stop + .32) }], 112, 254, { color: '#fffef9', o: fade })
}

/* ───────────── one optical bench; candle first, screen second ───────────── */
function lensState(t) {
  let u = move(t, C.candleStart, C.candleEnd, 30, 15)
  let screen = move(t, C.screenStart, C.screenEnd, 15, 30)
  if (t >= C.virtualStart) u = move(t, C.virtualStart, C.virtualEnd, 15, 6)
  const turning = eio(seg(t, C.turnStart, C.turnEnd))
  const settle = eio(seg(t, C.turnEnd + .12, C.smallStart + .75))
  const yaw = lerp(lerp(-.48, .48, turning), -.26, settle)
  const virtual = eio(seg(t, C.virtualStart, C.virtualEnd))
  return { u, screen, view: { yaw, pitch: lerp(.23, .18, virtual), zoom: lerp(1.03, 1.08, virtual), pan: { x: 0, y: lerp(-.05, -.04, virtual) }, full: false } }
}

function lens(t) {
  const state = lensState(t), snap = lensSnapshot('lesson', state.u, state.screen)
  workspace(snap, { view: state.view })
  const close = eio(seg(t, C.enterEnd, C.enterEnd + 1.2))
  camera(lerp(1, 1.16, close), lerp(960, 1098, close), lerp(540, 480, close))

  const turn = seg(t, C.turnStart, C.turnEnd)
  if (t >= C.turnStart - .15 && t < C.turnEnd + .25) {
    const r = stage.canvasRect(), u = eio(turn)
    ov.pointer(lerp(r.left + r.width * .67, r.left + r.width * .41, u), r.top + r.height * (.6 + .04 * Math.sin(u * Math.PI)),
      { kind: 'grab', o: Math.min(seg(t, C.turnStart - .15, C.turnStart), 1 - seg(t, C.turnEnd, C.turnEnd + .25)) })
  }
  for (const [a, b, p] of [
    [C.candleStart, C.candleEnd, { x: -state.u, y: -3 }],
    [C.screenStart, C.screenEnd, { x: state.screen, y: -5 }],
    [C.virtualStart, C.virtualEnd, { x: -state.u, y: -3 }],
  ]) if (t >= a - .12 && t < b + .22) {
    const point = stage.locate(p)
    if (point) ov.pointer(point.x, point.y, { kind: 'grab', o: Math.min(seg(t, a - .12, a), 1 - seg(t, b, b + .22)) })
  }
  if (t >= C.smallStart) {
    const read = snap.view.opticalImages[0]?.nature === 'virtual'
      ? [snap.view.overlay.readout[1], snap.view.overlay.readout[3]] : snap.view.overlay.readout.slice(1, 3)
    ov.experiment('光学', '凸透镜成像规律', read, 92, 202, seg(t, C.smallStart, C.smallStart + .3))
  }
}

/* The mnemonic now has a picture behind it. No new physics or fabricated validation badges. */
function recap(t) {
  const restore = eio(seg(t, C.recap, C.recap + .65))
  workspace(lensSnapshot('recap', lerp(6, 15, restore), 30), { view: { yaw: -.26, pitch: .18, zoom: .91, pan: { x: 0, y: -.12 } } })
  camera(1.12, 1080, 490)
  ov.textbook('一倍焦距分虚实，二倍焦距分大小。', 390, 202, {
    tag: '亲眼看见', o: seg(t, C.recap, C.recap + .25) * (1 - seg(t, C.checks - .2, C.checks)), shown: 99,
  })
}

function checks(t) {
  const snap = lensSnapshot('checks', 15, 30)
  workspace(snap, { focused: false, checks: true, view: { yaw: -.26, pitch: .18, zoom: 1 }, sharp: 2.25 })
  const u = eio(seg(t, C.checks, C.checks + .65))
  camera(lerp(1.25, 2.15, u), lerp(1200, 1530, u), lerp(475, 328, u))
  const tab = pages.$$(`.${pages.UI.classes.lab.inspectorTab}`)[2]
  if (tab) {
    const p = centreOf(tab)
    ov.pointer(p.x + 10, p.y + 7, { o: 1 - seg(t, C.checks + .65, C.checks + .95), press: Math.max(0, 1 - Math.abs(t - C.checks) / .09) })
    ov.click(p.x, p.y, seg(t, C.checks, C.checks + .4))
  }
}

/* ───────────── a real catalogue, and four real experiments for 力、热、光、电 ───────────── */
function catalogue(t, count = false) {
  pages.showApp(true); pages.sidebar(SIDE()); pages.picker({ recent: SIDE().recent.slice(0, 1), tall: 2500 })
  const all = pages.$$(`.${pages.UI.classes.picker.tab}`)[0]
  if (all && all.getAttribute('aria-selected') !== 'true') pages.UI.act(() => all.click())
  pages.covers()
  if (count) {
    camera(1, 960, 540, 2500)
    const node = pages.$(`.${pages.UI.classes.picker.headerCount}`)
    camera(1.75, 1470, 308, 2500)
    if (node) {
      const r = node.getBoundingClientRect()
      ov.mark(r.left - 16, r.top - 8, r.width + 32, r.height + 16, .7 * seg(t, C.count - .1, C.count + .2))
    }
  } else {
    const u = eio(seg(t, C.centre, C.wallStart))
    camera(lerp(1, 1.16, u), 1090, lerp(540, 700, u), 2500)
  }
}

const TILES = [
  ['simple-pendulum', '力', '#2f9e5a', s => ({ time: s }), { zoom: 1.1, pan: { x: 0, y: .1 } }],
  ['heat-capacity-comparison', '热', '#dc2626', s => ({ time: 40 + s * 80 }), { zoom: 1.0, pan: { x: 0, y: .1 } }],
  ['convex-lens', '光', '#ca8a04', () => ({ params: { 'object-distance': 15, 'screen-distance': 30 } }), { zoom: .94, pan: { x: 0, y: .02 } }],
  ['bulb-power', '电', '#0d9488', s => ({ time: .4 + s }), { zoom: 1.03, pan: { x: 0, y: .1 } }],
]
function subjects(t) {
  pages.showApp(false)
  const G = 18, W = (1920 - G * 3) / 2, H = (958 - G * 3) / 2, s = t - C.wallStart
  stage.placeFree({ w: W, h: H, ui: 1 }); wallCanvas.style.display = 'block'
  wallCtx.fillStyle = '#f4f3ec'; wallCtx.fillRect(0, 0, 1920, 1080)
  TILES.forEach(([id, word, color, state, view], i) => {
    const x = G + (i % 2) * (W + G), y = G + Math.floor(i / 2) * (H + G)
    const enter = seg(s, i * .07 - .1, i * .07 + .22), k = lerp(.97, 1, eo(enter))
    if (enter <= 0) return
    const snap = engine.snapshot('subjects:' + id, id, state(s))
    stage.draw(snap, { yaw: -.48 + .04 * s, pitch: .23, ...view }, 1.5)
    wallCtx.save(); wallCtx.beginPath(); wallCtx.roundRect(x, y, W, H, 16); wallCtx.clip()
    stage.copyTo(wallCtx, x + W * (1 - k) / 2, y + H * (1 - k) / 2, W * k, H * k, enter); wallCtx.restore()
    ov.tag(word, label(id).label, color, x + 18, y + H - 64, seg(t, C.subjects[i].t - .12, C.subjects[i].t + .12))
  })
  stage.hide()
}

/* ───────────── the same bench in class, then back home ───────────── */
function classroom(t) {
  workspace(lensSnapshot('classroom', 15, 30), { view: { yaw: -.26, pitch: .18, zoom: 1 }, sharp: 2 })
  const u = eio(seg(t, C.classroom, C.home - .18))
  const full = plate.rect(2050, 1080, 3520)
  plate.show('classroom', plate.mix(plate.inside('classroom'), full, u), { enter: 1 - u, on: 1, frame: Math.round(t * S.fps), grainAmount: .04 })
}
function home(t) {
  workspace(lensSnapshot('home', 15, 30), { view: { yaw: -.26, pitch: .18, zoom: 1 }, sharp: 2 })
  browser.show(100)
  const u = eio(seg(t, C.home, C.end))
  const view = plate.mix(plate.rect(2180, 1050, 3230), plate.rect(1920, 1080, 3840), u)
  plate.show('desk2', view, { on: 1, enter: 0, frame: Math.round(t * S.fps), grainAmount: .04 })
  ov.paper(seg(t, C.end - .25, C.end))
}
function endCard(t) {
  pages.showApp(false); stage.hide()
  ov.endCard(1, ['打开浏览器，', '就能做。'], [seg(t, C.cta, C.cta + .3), seg(t, C.ctaDone, C.ctaDone + .3)], {
    brandU: seg(t, C.end, C.brand + .25),
    brandMove: eio(seg(t, C.openSource - .35, C.openSource + .25)),
    metaU: seg(t, C.openSource, C.publicGood + .25),
    urlU: seg(t, C.url, C.url + .3),
  })
}

const DRAW = { desk, lens, recap, checks, catalogue, subjects, count: t => catalogue(t, true), classroom, home, end: endCard }
export function render(t) {
  t = clamp(t, 0, DUR - 1 / S.fps)
  ov.reset(); plate.hide(); browser.show(0); stage.quiet(false); wallCanvas.style.display = 'none'
  const shot = [...S.shots].reverse().find(s => t >= s.t) ?? S.shots[0]
  window.FILM_STATE = { t, shot: shot.name }
  DRAW[shot.name](t)
  subtitles(t)
}
export const TEXTS = () => ov.TEXTS()

export async function boot() {
  const response = await fetch('vo/schedule.json')
  if (!response.ok) throw new Error('Generate the v3 schedule with tools/schedule.py first')
  S = await response.json(); C = S.cues; DUR = S.duration; EV = S.events
  if (!S.vo || S.vo.length !== 12 || S.bpm !== 100) throw new Error('This film needs the v3 narration schedule')
  pages.boot()
  await Promise.all([plate.load('desk', { chrome: 100 }), plate.load('desk2', { chrome: 100 }), plate.load('classroom')])
  await Promise.all([...document.querySelectorAll('link[rel=stylesheet]')].map(l => l.sheet ? null : new Promise((done, fail) => {
    l.addEventListener('load', done); l.addEventListener('error', () => fail(new Error(`Stylesheet failed: ${l.href}`)))
  })))
  await Promise.all([...document.fonts].map(face => face.load()))
  await document.fonts.load('500 60px "Songti SC"', '一倍焦距分虚实，二倍焦距分大小。')
  await document.fonts.ready
  window.FILM_SCHEDULE = S
}
