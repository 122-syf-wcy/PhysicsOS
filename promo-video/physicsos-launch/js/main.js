// Film entry: window.render(t) draws the frame for time t and nothing else decides what is on screen.
import * as engine from './engine.js'
import * as stage from './stage.js'

const q = new URLSearchParams(location.search)
const pairs = (s, num) => Object.fromEntries((s || '').split(',').filter(Boolean).map(kv => { const i = kv.indexOf(':'); const v = kv.slice(i + 1); return [kv.slice(0, i), num ? Number(v) : v] }))

if (q.has('probe')) {
  // ?probe=<experiment>&p=a:1,b:2&c=choice:value&o=velocity:0&yaw=&pitch=&zoom=&full=1&ui=2&sweep=param:from:to&T=<seconds per sweep>
  const id = q.get('probe'), params = pairs(q.get('p'), true), choices = pairs(q.get('c')), observables = Object.fromEntries(Object.entries(pairs(q.get('o'))).map(([k, v]) => [k, v === '1']))
  const view = {}; for (const k of ['yaw', 'pitch', 'zoom']) if (q.has(k)) view[k] = Number(q.get(k)); if (q.has('full')) view.full = q.get('full') === '1'
  if (q.has('pan')) { const [x, y] = q.get('pan').split(':').map(Number); view.pan = { x, y } }
  const ui = Number(q.get('ui') || 2), sweep = q.get('sweep')?.split(':'), T = Number(q.get('T') || 1)
  window.DUR = 60
  window.render = t => {
    const p = { ...params }; let time = t
    if (sweep) { p[sweep[0]] = Number(sweep[1]) + (Number(sweep[2]) - Number(sweep[1])) * Math.min(1, t / T); time = Number(q.get('time') || 0) }
    stage.placeFree({ ui })
    stage.draw(engine.snapshot('probe', id, { params: p, choices, observables, time }), view, ui)
  }
  window.render(0)
  window.READY = true
} else if (q.has('page')) {
  // ?page=lab&exp=<experiment>&p=..&tab=checks&data=charts   or   ?page=picker   (one product page, t = experiment clock)
  const pages = await import('./pages.js'); pages.boot()
  const id = q.get('exp') || 'spring-oscillator', params = pairs(q.get('p'), true)
  const label = Object.fromEntries(engine.templates.map(x => [x.id, x]))
  const recent = ['spring-oscillator', 'convex-lens', 'buoyancy', 'collision-elastic', 'wave-travelling'].map((x, i) => ({ id: x, title: label[x].label, domain: label[x].domain, minutesAgo: [0, 6, 18, 41, 95][i] }))
  const sessions = ['为什么洛伦兹力不做功？', '比较不同角度的平抛轨迹', '正电粒子垂直进入匀强磁场'].map((title, i) => ({ title, minutesAgo: [130, 1500, 3000][i] }))
  // &plate=desk&chrome=100&view=wide|in|cx:cy:w&u=0…1 (towards inside the screen)&on=1&enter=0 : the page in a plate's screen
  const plate = q.has('plate') ? await import('./plate.js') : null, browser = await import('./browser.js')
  const P = plate ? await plate.load(q.get('plate'), { chrome: Number(q.get('chrome') || 0) }) : null
  window.DUR = 60
  window.render = t => {
    plate?.hide()
    pages.sidebar({ surface: 'lab', recent, sessions })
    if (q.get('page') === 'picker') { pages.picker({ recent }); pages.covers() }
    else {
      const snap = engine.snapshot('page', id, { params, time: t })
      pages.workspace(snap, { id, inspectorTab: q.get('tab') || 'properties', dataTab: q.get('data') || 'charts', focused: q.get('focus') === '1', dataOpen: q.get('open') !== '0', running: q.get('run') !== '0' })
      stage.draw(snap, { full: q.get('full') === '1' }, plate ? Number(q.get('sharp') || 1) : 2)
    }
    if (plate) {
      const name = q.get('plate'), [W, H] = P.meta.size, v = q.get('view') || 'wide'
      const view = v === 'wide' ? plate.rect(W / 2, H / 2, W) : v === 'in' ? plate.inside(name) : plate.rect(...v.split(':').map(Number))
      const u = Number(q.get('u') || 0)
      browser.show(P.chrome)
      plate.show(name, u ? plate.mix(view, plate.inside(name), u) : view, { on: Number(q.get('on') ?? 1), enter: Number(q.get('enter') || 0), frame: Math.round(t * 30) })
    }
  }
  window.render(0)
  window.READY = true
} else {
  const film = await import('./film.js')
  await film.boot()
  window.DUR = film.DUR
  window.render = film.render
  window.EV = film.EV
  window.TEXTS = film.TEXTS
  window.render(0)
  window.READY = true
}
