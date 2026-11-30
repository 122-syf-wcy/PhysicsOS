// 《不用想象》— the film. One function of time: render(t) puts the real experiments and the real pages where the cut wants them.
import { clamp, lerp, seg, eio, eo, monotone } from '/core/lib.js'
import * as engine from './engine.js'
import * as stage from './stage.js'
import * as pages from './pages.js'
import * as ov from './overlay.js'

/* ───────────── the beat grid: 120 BPM, bars of 2 s, bar 1 starts at 0.5 s ───────────── */
export const BEAT = 0.5, BAR = 2, T0 = 0.5
export const bar = (b, k = 1) => T0 + (b - 1) * BAR + (k - 1) * BEAT
export const DUR = bar(26) + 1                  // 51.5 s: the end card holds one more second than the last bar

const CUT = { lens: bar(6), spin: bar(8), tune: bar(9), run: bar(10), float: bar(11), spring: bar(12), bench: bar(13), centre: bar(19), end: bar(22) }
const IMPACT = bar(4)                           // the two balls meet on the downbeat of bar 4
const COMMIT = bar(15)                          // Enter on the new spring constant
let HIT = 1.086, PLAY = IMPACT - HIT            // set in boot() from the engine's own collision instant

let VO = []                                     // narration schedule (vo/schedule.json): [{ id, t, dur, text }]
const world = document.getElementById('world')
const label = id => engine.templates.find(x => x.id === id)
const group = domain => pages.UI.t(`lab.template.group.${domain}`)
const SUBJECT_ALL = { mechanics: '#2f9e5a', electric: '#2563eb', magnetic: '#7c3aed', circuit: '#0d9488', composite: '#ea580c', optics: '#ca8a04', acoustics: '#0284c7', fluid: '#0891b2', thermal: '#dc2626', induction: '#4338ca', wave: '#db2777', modern: '#475f8a' }   // the product's subject hues (chrome.ts)
const SUBJECT = SUBJECT_ALL
const clean = s => String(s).replace(/\\(?:mathrm|text)\{([^}]+)\}/g, '$1').replace(/[{}_]/g, '')
const round = (x, n = 0) => Math.round(x * 10 ** n) / 10 ** n
/** A derived reading of the snapshot, found by the start of its label (labels carry their symbol: "二次电压 U₂"). */
const reading = (snap, name) => snap.inspector.flatMap(s => s.derived ?? []).find(d => d.label.startsWith(name))

/* ───────────── page camera: page point (cx, cy) at the centre of the frame, magnified z ───────────── */
function camera(z, cx, cy, pageHeight = 1080) {
  const x = clamp(960 - cx * z, 1920 - 1920 * z, 0), y = clamp(540 - cy * z, 1080 - pageHeight * z, 0)
  world.style.transform = `translate(${x.toFixed(2)}px, ${y.toFixed(2)}px) scale(${z.toFixed(5)})`
  // Chrome sizes SVG text for the scale it had when the text was laid out; lay the graphs' text out again under this
  // frame's scale, or a frame would depend on which frame was drawn before it
  for (const svg of world.querySelectorAll('svg')) if (svg.querySelector('text')) { const d = svg.style.display; svg.style.display = 'none'; void svg.getBoundingClientRect(); svg.style.display = d }
}
const sharpFor = z => Math.min(2.5, Math.ceil(Math.max(1, z) * 4) / 4)      // canvas pixels per page pixel, in quarter steps
/** A rectangle of the page, in page pixels (camera taken out). */
function pageRect(node) {
  const m = new DOMMatrix(getComputedStyle(world).transform), r = node.getBoundingClientRect()
  return { x: (r.left - m.e) / m.a, y: (r.top - m.f) / m.d, w: r.width / m.a, h: r.height / m.d }
}
const frameCentre = node => { const r = node.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } }
const track = keys => { const fs = keys[0].slice(1).map((_, j) => monotone(keys.map(k => [k[0], k[j + 1]]))); return t => fs.map(f => f(t)) }

const SIDE = () => ({
  surface: 'lab',
  recent: ['spring-oscillator', 'convex-lens', 'transformer', 'collision-elastic', 'wave-travelling'].map((id, i) => ({ id, title: label(id).label, domain: label(id).domain, minutesAgo: [0, 6, 18, 41, 95][i] })),
  // the three questions the product's own home page suggests
  sessions: ['为什么洛伦兹力不做功？', '比较不同角度的平抛轨迹', '正电粒子垂直进入匀强磁场'].map((title, i) => ({ title, minutesAgo: [130, 1500, 3000][i] })),
})

function heroMode() { pages.showApp(false); world.style.transform = 'none'; stage.placeFree({ ui: 2 }); stage.quiet(false) }

/* ───────────── subtitles ───────────── */
const SPLIT = { v08: ['从力学到近代物理，十二个领域，', '七十六个实验，打开网页就能做。'] }   // long line: two cards, cut at its pause
const SPLIT_AT = { v08: 3.0 }
const SILENT = new Set(['v01', 'v04a', 'v04b', 'v04c', 'v09'])                   // these are on screen as designed text already
function subtitles(t, y) {
  for (const line of VO) {
    if (SILENT.has(line.id)) continue
    const a = line.t - 0.08, b = line.id === 'v02' ? Math.min(line.t + line.dur + 0.35, IMPACT - 0.03) : line.t + line.dur + 0.35
    if (t < a || t > b) continue
    let text = line.text
    if (SPLIT[line.id]) text = SPLIT[line.id][t < line.t + SPLIT_AT[line.id] ? 0 : 1]
    ov.subtitle(text.replace(/[，。]$/u, ''), { o: Math.min(seg(t, a, a + 0.12), 1 - seg(t, b - 0.15, b)), y })
  }
}

/* ═════════════ 1 · the hook: a textbook sentence, then press play ═════════════ */
const hookZoom = monotone([[0, 0], [5.2, 0.09], [IMPACT, 0.42], [IMPACT + 1.4, 0.37], [CUT.lens, 0.39]])     // ln z
function hook(t) {
  const running = t >= PLAY, time = Math.max(0, t - PLAY)
  const snap = engine.snapshot('hook', 'collision-elastic', { time })
  pages.showApp(true); pages.sidebar(SIDE())
  pages.workspace(snap, { id: 'collision-elastic', focused: true, dataOpen: false, running })
  const z = Math.exp(hookZoom(t))
  const yaw = t < PLAY ? lerp(-0.8, -0.52, eo(seg(t, 0, PLAY))) : lerp(-0.52, -0.42, seg(t, PLAY, CUT.lens))     // the bench is turned in the hand while the sentence is read
  stage.draw(snap, { full: true, yaw, pitch: 0.25, zoom: 1.2, pan: { x: 0.02, y: -0.1 } }, sharpFor(z))

  // camera: from the whole page to the bench, steering so the two balls meet right of centre, below the title
  camera(1, 960, 540)
  const canvas = pageRect(document.getElementById('canvas'))
  const a = snap.view.bodies[0], b = snap.view.bodies[1]
  const mid = stage.locate({ x: (a.at.x + b.at.x) / 2, y: a.at.y + a.size * 0.5 })     // page pixels while the camera is at rest
  const w = clamp(Math.log(z) / 0.42)
  const meet = stage.locate({ x: 0.27, y: a.at.y + a.size * 0.5 })
  const cx = lerp(960, meet.x - 90 / z, eio(w)), cy = lerp(540, meet.y - 150 / z, eio(w))
  camera(z, cx, cy)

  // the sentence from the textbook, typed as it is read, crossed out when the narrator has had enough
  const sentence = '两小球相向运动，发生弹性碰撞。'
  const v1 = VO.find(l => l.id === 'v01'), v2 = VO.find(l => l.id === 'v02')
  const shown = seg(t, v1.t - 0.05, v1.t + v1.dur - 0.25) * sentence.length + 0.5
  const leave = seg(t, PLAY - 0.42, PLAY - 0.05)
  ov.textbook(sentence, 330, 196, { o: seg(t, 0.05, 0.3) * (1 - leave), dy: -30 * eio(leave), shown, strike: eo(seg(t, v2.t + 0.1, v2.t + 0.5)) })

  // the pointer goes to ▶ and presses it on "运行起来"
  const play = frameCentre(pages.$('[data-film="play"]'))
  const pa = seg(t, PLAY - 1.25, PLAY - 0.2), from = { x: 1010, y: 700 }
  const px = lerp(from.x, play.x + 3, eio(pa)), py = lerp(from.y, play.y + 5, eio(pa))
  ov.pointer(px, py, { o: seg(t, PLAY - 1.3, PLAY - 1.1) * (1 - seg(t, PLAY + 0.5, PLAY + 0.8)), press: Math.max(0, 1 - Math.abs(t - PLAY) / 0.09) })
  ov.click(play.x, play.y, seg(t, PLAY, PLAY + 0.4))

  // the meeting itself
  const hit = stage.locate({ x: (a.at.x + b.at.x) / 2, y: a.at.y })
  ov.impact(hit.x, hit.y, seg(t, IMPACT - 0.02, IMPACT + 0.5), { size: 120 * z })
  ov.title([{ text: '不用', u: seg(t, IMPACT, IMPACT + 0.26) }, { text: '想象', u: seg(t, IMPACT + BEAT, IMPACT + BEAT + 0.26) }], 110, 150)
  subtitles(t, 884)
  void mid
}

/* ═════════════ 2 · hero experiments, full frame ═════════════ */
function caption(snap, id, readings, t, a, { keyword, y = 92 } = {}) {
  const u = seg(t, a + 0.06, a + 0.36), meta = label(id)
  if (keyword) {
    const w = ov.keyword(keyword, 104, 84, seg(t, a, a + 0.24))
    ov.experiment(group(meta.domain), meta.label, readings, 104 + w + 44, 104, seg(t, a + 0.12, a + 0.4), { color: SUBJECT[meta.domain] })
  }
  else ov.experiment(group(meta.domain), meta.label, readings, 104, y, u, { color: SUBJECT[meta.domain] })
}

// 凸透镜成像规律: slide the candle in, move the screen to where the image is sharp; then take the bench in the hand and turn it
function lens(t) {
  heroMode()
  const f = 10, u = round(lerp(30, 16, eio(seg(t, CUT.lens + 0.5, CUT.spin - 0.5))), 1), v = round(u * f / (u - f), 1)
  const snap = engine.snapshot('lens', 'convex-lens', { params: { 'object-distance': u, 'screen-distance': v } })
  const turning = t >= CUT.spin, e = eio(seg(t, CUT.spin + 0.12, CUT.spin + 1.62))
  const yaw = turning ? lerp(-0.5, 0.56, e) : lerp(-0.62, -0.5, seg(t, CUT.lens, CUT.spin))
  stage.draw(snap, { yaw, pitch: turning ? lerp(0.23, 0.33, e) : 0.23, zoom: lerp(0.93, 1.0, seg(t, CUT.lens, CUT.tune)), pan: { x: 0.05, y: lerp(-0.07, -0.15, eio(seg(t, CUT.spin - 0.1, CUT.spin + 0.4))) } }, 2)
  const read = snap.view.overlay.readout.slice(1).map(clean)
  caption(snap, 'convex-lens', read, t, turning ? CUT.spin : CUT.lens, turning ? { keyword: '能旋转' } : {})
  if (turning) {
    // the product turns the view 0.003 rad per pixel dragged; the pointer here travels exactly that far
    const x = 1300 - (yaw + 0.5) / 0.003 * 2 * 0.62, y = 690 + (lerp(0.23, 0.33, e) - 0.23) / 0.003 * 2 * 0.62
    ov.pointer(x, y, { kind: 'grab', o: seg(t, CUT.spin, CUT.spin + 0.12) * (1 - seg(t, CUT.tune - 0.25, CUT.tune - 0.1)) })
  }
  subtitles(t)
}

// 变压器: wind more turns on the secondary and the voltage follows
function transformer(t) {
  heroMode()
  const n = round(lerp(200, 1000, eio(seg(t, CUT.tune + 0.15, CUT.run - 0.35))) / 20) * 20
  const snap = engine.snapshot('transformer', 'transformer', { params: { 'secondary-turns': n } })
  stage.draw(snap, { yaw: lerp(-0.52, -0.4, seg(t, CUT.tune, CUT.run)), pitch: 0.24, zoom: 1.0, pan: { x: 0.1, y: -0.17 } }, 2)
  caption(snap, 'transformer', [`副线圈匝数 N₂ = ${n}`, `二次电压 U₂ = ${reading(snap, '二次电压').value} V`], t, CUT.tune, { keyword: '能调节' })
  subtitles(t)
}

// 绳上的简谐横波: just let it run
function wave(t) {
  heroMode()
  const snap = engine.snapshot('wave', 'wave-travelling', { params: { frequency: 1, 'wave-speed': 0.5 }, time: (t - CUT.run) % 1 })
  stage.draw(snap, { yaw: lerp(-0.5, -0.42, seg(t, CUT.run, CUT.float)), pitch: 0.25, zoom: 0.94, pan: { x: 0.03, y: -0.24 } }, 2)
  caption(snap, 'wave-travelling', snap.view.overlay.readout.slice(1, 3).map(clean), t, CUT.run, { keyword: '能运行' })
  subtitles(t)
}

// 探究浮力的大小: lower the block, watch the spring balance
function buoyancy(t) {
  heroMode()
  const snap = engine.snapshot('buoyancy', 'buoyancy', { time: clamp(0.15 + (t - CUT.float) * 2, 0, 5) })   // the product's 2x playback
  stage.draw(snap, { yaw: lerp(-0.56, -0.44, seg(t, CUT.float, CUT.spring)), pitch: 0.2, zoom: 1.34, pan: { x: 0.16, y: -0.1 } }, 2)
  // the live readings of this instant, as the product's reading strip words them: "F_示 = 2.25 N · F_浮 = 0.392 N"
  const live = snap.view.overlay.readout[2].split(' · ').map(x => clean(x).replace('F示', '测力计读数').replace('F浮', '浮力'))
  caption(snap, 'buoyancy', live, t, CUT.float)
  subtitles(t)
}

/* ═════════════ 3 · 弹簧振子: full frame, then the page it lives in ═════════════ */
const springK = t => (t < COMMIT ? 50 : 200)
function springSnap(t) {
  const k = springK(t), period = 2 * Math.PI * Math.sqrt(1 / k), total = 2 * period
  return engine.snapshot('spring', 'spring-oscillator', { params: { springConstant: k }, time: (t - CUT.spring) % total })
}
function springHero(t) {
  heroMode()
  const snap = springSnap(t)
  stage.draw(snap, { yaw: lerp(-0.52, -0.48, seg(t, CUT.spring, CUT.bench)), pitch: 0.23, zoom: 1.12 }, 2)
  caption(snap, 'spring-oscillator', snap.view.overlay.readout.slice(1).map(clean), t, CUT.spring)
  subtitles(t)
}

// camera keys for the bench: [t, ln z, cx, cy]. Interface text is never the subject below ~24 px on screen.
const benchCam = track([
  [CUT.bench, Math.log(1.66), 1066, 420],               // on the bench, as the hero shot left it
  [CUT.bench + 1.5, 0, 960, 540], [bar(14), 0, 960, 540],                 // the whole page
  [bar(14) + 0.8, Math.log(1.9), 1415, 434], [COMMIT + 1.2, Math.log(1.9), 1415, 440],     // inspector: type the new constant
  [COMMIT + 2.2, Math.log(1.5), 1068, 700], [bar(16) + 1.7, Math.log(1.5), 1068, 700],     // bench and graphs: the faster motion
  [bar(17) + 0.4, Math.log(2.2), 1500, 240], [bar(18) + 0.7, Math.log(2.2), 1500, 240],    // the checks, and the badge they light
  [bar(18) + 1.7, 0, 960, 540],
])
const TYPED = [[bar(14, 3), '2'], [bar(14, 3) + BEAT / 2, '20'], [bar(14, 4), '200']]     // keys on the eighth notes
function bench(t) {
  const snap = springSnap(t)
  pages.showApp(true); pages.sidebar(SIDE())
  pages.workspace(snap, { id: 'spring-oscillator', running: true, dataTab: 'charts', inspectorTab: t < bar(17, 2) ? 'properties' : 'checks' })
  const [lz, cx, cy] = benchCam(t), z = Math.exp(lz)
  stage.draw(snap, { yaw: -0.48, pitch: 0.23, zoom: 1 }, sharpFor(z))
  camera(z, cx, cy)

  // typing the new spring constant: click the field (it selects its content), type 200, Enter
  const input = pages.$('input[aria-label="劲度系数"]'), click1 = bar(14, 2)
  if (input) {
    const typed = [...TYPED].reverse().find(([at]) => t >= at)?.[1]
    const editing = t >= click1 && t < COMMIT
    if (editing) {
      input.value = typed ?? '50'
      input.parentElement.style.borderColor = '#5e8a6c'; input.parentElement.style.outline = '2px solid rgba(94,138,108,.16)'   // the product's :focus-within look
      input.style.caretColor = 'transparent'
      const r = input.getBoundingClientRect(), font = getComputedStyle(input), pad = parseFloat(font.paddingLeft) * (r.width / input.offsetWidth)
      const probe = document.createElement('canvas').getContext('2d'); probe.font = `${font.fontWeight} ${font.fontSize} ${font.fontFamily}`
      const width = probe.measureText(input.value).width * (r.width / input.offsetWidth)
      if (typed === undefined) ov.select(r.left + pad - 2, r.top + r.height * 0.2, width + 4, r.height * 0.6)        // the old value, selected
      else ov.caret(r.left + pad + width + 1, r.top + r.height * 0.22, r.height * 0.56)
    } else { input.parentElement.style.borderColor = ''; input.parentElement.style.outline = '' }
  }
  // what the new constant changed: a soft mark on the readings for a moment
  if (t >= COMMIT && t < COMMIT + 1.6) for (const row of pages.$$(`.${pages.UI.classes.lab.derivedValue}`).slice(0, 2)) {
    const r = row.getBoundingClientRect(); ov.mark(r.left - 8, r.top - 4, r.width + 16, r.height + 8, (1 - seg(t, COMMIT, COMMIT + 1.6)) ** 1.5)
  }

  // pointer path: field → 校验 tab → the 实验中心 crumb
  const at = sel => { const n = typeof sel === 'string' ? pages.$(sel) : sel; return n ? frameCentre(n) : { x: 960, y: 540 } }
  const tabs = pages.$$(`.${pages.UI.classes.lab.inspectorTab}`)
  const stops = [
    { t: bar(13, 4), p: { x: 1180, y: 760 } },
    { t: click1, p: input ? { x: at(input).x - 30 * z, y: at(input).y + 4 } : at('body'), click: true },
    { t: COMMIT + 0.4, p: input ? { x: at(input).x - 30 * z, y: at(input).y + 4 } : at('body') },
    { t: bar(17, 2), p: at(tabs[2]), click: true },
    { t: bar(18, 3), p: at(tabs[2]) },
    { t: CUT.centre, p: at(`.${pages.UI.classes.lab.crumb}`), click: true },
  ]
  let i = stops.findIndex(s => t < s.t); if (i < 0) i = stops.length - 1
  const s0 = stops[Math.max(0, i - 1)], s1 = stops[i], e = i === 0 ? 1 : eio(seg(t, Math.max(s0.t, s1.t - 0.75), s1.t - 0.06))
  const press = Math.max(0, ...stops.filter(s => s.click).map(s => 1 - Math.abs(t - s.t) / 0.09))
  ov.pointer(lerp(s0.p.x, s1.p.x, e), lerp(s0.p.y, s1.p.y, e), { o: seg(t, bar(13, 4), bar(13, 4) + 0.2), press })
  for (const s of stops) if (s.click) ov.click(s.p.x, s.p.y, seg(t, s.t, s.t + 0.4))
  subtitles(t)
}

/* ═════════════ 4 · 实验中心: the whole catalogue ═════════════ */
// three subject chips pressed on the beat; twelve subjects running at once; then down the wall of all 76
const CHIPS = [['mechanics', bar(19, 2)], ['optics', bar(19, 3)], ['induction', bar(19, 4)]]
const WALL = [bar(20), bar(21)]
const centreCam = track([
  [CUT.centre, 0, 960, 540], [CUT.centre + 0.15, 0, 960, 540],
  [CUT.centre + 0.8, Math.log(1.5), 1099, 1010], [WALL[0], Math.log(1.5), 1099, 1010],
  [WALL[1], Math.log(1.36), 1099, 1180], [CUT.end, Math.log(1.36), 1099, 2240],
])
function centre(t) {
  if (t >= WALL[0] && t < WALL[1]) return wall(t)
  wallCanvas.style.display = 'none'
  pages.showApp(true); pages.sidebar(SIDE())
  pages.picker({ recent: SIDE().recent.slice(0, 1), tall: 3300 })
  const want = t >= WALL[1] ? 'all' : [...CHIPS].reverse().find(([, at]) => t >= at)?.[0] ?? 'all'
  const chips = pages.$$(`.${pages.UI.classes.picker.tab}`), order = ['all', ...pages.UI.catalog.groups.map(g => g.id)]
  const chip = id => chips[order.indexOf(id)]
  if (chip(want) && chip(want).getAttribute('aria-selected') !== 'true') pages.UI.act(() => chip(want).click())     // the picker keeps its own filter, as in the product
  pages.covers()
  const [lz, cx, cy] = centreCam(t), z = Math.exp(lz)
  camera(z, cx, cy, 3300)

  const count = pages.$(`.${pages.UI.classes.picker.headerCount}`)
  if (count) { const c = frameCentre(count); ov.click(c.x, c.y, seg(t, CUT.centre + 0.08, CUT.centre + 0.7)) }
  // pointer: from the crumb it just pressed, along the chips
  if (t < WALL[0]) {
    const at = node => { const r = node.getBoundingClientRect(); return { x: r.left + r.width * 0.62, y: r.top + r.height * 0.6 } }
    const crumb = { x: 353.5, y: 31 }      // where the pointer pressed 实验中心 on the page before the cut
    ov.click(crumb.x, crumb.y, seg(t, CUT.centre, CUT.centre + 0.4))
    const stops = [{ t: CUT.centre, p: crumb }, ...CHIPS.map(([id, time]) => ({ t: time, p: at(chip(id)), click: true })), { t: WALL[0] + 0.1, p: at(chip('induction')) }]
    let i = stops.findIndex(s => t < s.t); if (i < 0) i = stops.length - 1
    const s0 = stops[Math.max(0, i - 1)], s1 = stops[i], e = i === 0 ? 1 : eio(seg(t, Math.max(s0.t, s1.t - (i === 1 ? 0.46 : 0.36)), s1.t - 0.05))
    const press = Math.max(0, ...stops.filter(s => s.click).map(s => 1 - Math.abs(t - s.t) / 0.08))
    ov.pointer(lerp(s0.p.x, s1.p.x, e), lerp(s0.p.y, s1.p.y, e), { press })
    for (const s of stops) if (s.click) ov.click(s.p.x, s.p.y, seg(t, s.t, s.t + 0.35))
  }
  ov.paper(seg(t, CUT.end - 0.2, CUT.end - 0.02))      // leaving: the page gives way to paper
  subtitles(t)
}

// Twelve subjects, twelve experiments, all running: each tile is the product's renderer drawing one of them this instant.
// [experiment, how its clock or a quantity moves over the two seconds (u = 0…1, s = seconds), view]
const TILES = [
  ['simple-pendulum', (u, s) => ({ time: s }), { zoom: 1.12, pan: { x: 0, y: 0.12 } }],
  ['pinhole', () => ({}), { zoom: 1.0, pan: { x: 0, y: 0.08 } }],
  ['echo-ranging', (u, s) => ({ time: s % 2 }), { zoom: 1.3, pan: { x: 0, y: 0.1 } }],
  ['wave-standing', (u, s) => ({ time: (s * 0.5) % 1 }), { zoom: 1.0, pan: { x: 0, y: 0.1 } }],
  ['liquid-pressure', () => ({}), { zoom: 1.0, pan: { x: 0, y: 0.08 } }],
  ['heat-capacity-comparison', u => ({ time: 20 + 380 * u }), { zoom: 1.05, pan: { x: 0, y: 0.1 } }],                    // the timeline dragged through seven minutes of heating
  ['multi-point-charge', () => ({}), { zoom: 1.2, pan: { x: 0, y: 0.06 } }],
  ['motor', u => ({ params: { 'rotor-angle': Math.round(-90 + 270 * u) } }), { zoom: 1.2, pan: { x: 0, y: 0.08 } }],
  ['bulb-power', (u, s) => ({ time: 0.4 + s * 2 }), { zoom: 1.05, pan: { x: 0, y: 0.1 } }],
  ['cyclotron', u => ({ time: 2e-7 * (0.08 + 0.9 * u) }), { zoom: 1.0, pan: { x: 0, y: 0.1 } }],
  ['induction-double-bar-momentum', (u, s) => ({ time: 0.2 + s * 1.8 }), { zoom: 1.15, pan: { x: 0, y: 0.1 } }],
  ['photoelectric-effect', () => ({}), { zoom: 1.0, pan: { x: 0, y: 0.1 } }],
]
const wallCanvas = document.getElementById('wall'), wallCtx = wallCanvas.getContext('2d')
function wall(t) {
  pages.showApp(false); world.style.transform = 'none'
  const G = 8, BAND = 118, W = (1920 - 5 * G) / 4, H = (1080 - BAND - 4 * G) / 3, s = t - WALL[0], u = clamp(s / (WALL[1] - WALL[0]))     // BAND: room for the subtitle
  stage.placeFree({ w: W, h: H, ui: 1 }); stage.quiet(false)
  wallCanvas.style.display = 'block'
  wallCtx.fillStyle = '#f4f3ec'; wallCtx.fillRect(0, 0, 1920, 1080)
  TILES.forEach(([id, move, view], i) => {
    const col = i % 4, row = Math.floor(i / 4), x = G + col * (W + G), y = G + row * (H + G)
    const enter = seg(s, 0.035 * i - 0.13, 0.035 * i + 0.1), e = ov.out(enter)     // the first row is already arriving on the cut's first frame
    if (enter <= 0) return
    const snap = engine.snapshot('wall:' + id, id, move(u, s))
    stage.draw(snap, { yaw: -0.5 + 0.1 * u, pitch: 0.24, ...view }, 2)
    const k = 0.94 + 0.06 * e
    wallCtx.save(); wallCtx.beginPath(); wallCtx.roundRect(x + W * (1 - k) / 2, y + H * (1 - k) / 2, W * k, H * k, 18); wallCtx.clip()
    stage.copyTo(wallCtx, x + W * (1 - k) / 2, y + H * (1 - k) / 2, W * k, H * k, Math.min(1, enter * 1.6)); wallCtx.restore()
    const meta = label(id)
    ov.tag(group(meta.domain), meta.label, SUBJECT_ALL[meta.domain], x + 12, y + H - 56, seg(s, 0.035 * i + 0.02, 0.035 * i + 0.26))
  })
  stage.hide()
  subtitles(t, 978)
}

/* ═════════════ 5 · end card: the line, over a wave that keeps running ═════════════ */
function endCard(t) {
  heroMode(); stage.quiet(true)
  const snap = engine.snapshot('wave-end', 'wave-travelling', { params: { amplitude: 1.4, frequency: 0.5, 'wave-speed': 0.5 }, observables: { waveSpeed: false }, time: ((t - CUT.end) % 2) })
  stage.draw(snap, { yaw: lerp(-0.3, -0.2, seg(t, CUT.end, DUR)), pitch: 0.3, zoom: 1.12, pan: { x: 0.0, y: -0.8 } }, 2)
  const v9 = VO.find(l => l.id === 'v09'), s = v9.t
  const words = ['让', '看不见的', '物理，', '被看见。'], at = [s + 1.86, s + 2.1, s + 2.92, s + 4.0]      // where the voice says them
  ov.paper(1 - seg(t, CUT.end, CUT.end + 0.45))
  ov.endCard(1, words, at.map(a => seg(t, a, a + 0.32)), { brandU: seg(t, CUT.end + 0.25, CUT.end + 0.6), brandMove: eio(seg(t, at[0] - 0.55, at[0] - 0.08)),
    metaU: seg(t, at[2] + 0.28, at[2] + 0.6), urlU: seg(t, at[2] + 0.42, at[2] + 0.74) })     // the last thing to arrive is 被看见
}

/* ───────────── the cut ───────────── */
const SHOTS = [
  ['hook', 0, hook], ['lens', CUT.lens, lens], ['transformer', CUT.tune, transformer], ['wave', CUT.run, wave], ['buoyancy', CUT.float, buoyancy],
  ['spring', CUT.spring, springHero], ['bench', CUT.bench, bench], ['centre', CUT.centre, centre], ['end', CUT.end, endCard],
]
export function render(t) {
  t = clamp(t, 0, DUR)
  ov.reset(); wallCanvas.style.display = 'none'
  let k = SHOTS.length - 1; while (k > 0 && t < SHOTS[k][1]) k--
  SHOTS[k][2](t)
}
export const TEXTS = () => ov.TEXTS()

/* sound cues, read by sound.py: [{ t, type, … }] */
export let EV = []

export async function boot() {
  VO = await (await fetch('vo/schedule.json')).json()
  pages.boot()
  // every web font this page declares (the film's face and KaTeX's) is in memory before the first frame: a font arriving
  // half-way through would shift text by a pixel between two renders of the same frame
  await Promise.all([...document.querySelectorAll('link[rel=stylesheet]')].map(l => l.sheet ? null : new Promise(done => { l.addEventListener('load', done); l.addEventListener('error', done) })))
  await Promise.all([...document.fonts].map(face => face.load().catch(() => {})))
  await document.fonts.load('500 60px "Songti SC"', '两小球相向运动，发生弹性碰撞。')
  await document.fonts.ready
  HIT = engine.snapshot('hook', 'collision-elastic', {}).events.find(e => e.kind === 'impact').time
  PLAY = IMPACT - HIT
  const v = id => VO.find(l => l.id === id).t
  EV = [
    { t: PLAY, type: 'click' }, { t: PLAY, type: 'roll', dur: HIT }, { t: IMPACT, type: 'impact' },
    { t: IMPACT + BEAT, type: 'word' },
    ...Object.entries(CUT).map(([name, t]) => ({ t, type: 'cut', name })),
    { t: CUT.spin + 0.12, type: 'turn', dur: 1.5 }, { t: CUT.tune + 0.15, type: 'wind', dur: CUT.run - 0.35 - (CUT.tune + 0.15) },
    { t: bar(14, 2), type: 'click' }, ...TYPED.map(([t]) => ({ t, type: 'key' })), { t: COMMIT, type: 'enter' },
    { t: bar(17, 2), type: 'click' }, { t: CUT.centre, type: 'click' },
    ...CHIPS.map(([, t]) => ({ t, type: 'click' })), { t: WALL[0], type: 'wall', n: 12, step: 0.035 }, { t: WALL[1], type: 'cut', name: 'catalogue' }, { t: WALL[1], type: 'scroll', dur: CUT.end - WALL[1] },
    { t: v('v09') + 1.86, type: 'word', soft: true }, { t: v('v09') + 4.0, type: 'bell' },
  ].sort((a, b) => a.t - b.t)
}
