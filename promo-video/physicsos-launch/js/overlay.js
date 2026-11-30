// The film's own graphics, above everything else: captions, titles, subtitles, pointer, end card.
// Immediate mode: reset() hides everything, then a shot shows what it needs for this frame.
import { clamp } from '/core/lib.js'

const root = document.getElementById('overlay')
const make = (cls, html = '') => { const d = document.createElement('div'); d.className = cls; d.innerHTML = html; d.style.display = 'none'; root.append(d); return d }
const chars = text => [...text].map(c => `<span>${c === ' ' ? '&nbsp;' : c}</span>`).join('')

/** The curve of cubic-bezier(0.22, 1, 0.36, 1): fast in, long settle. */
export const out = u => 1 - Math.pow(1 - clamp(u), 4)
/** An entrance: rise 36 px, sharpen from a 16 px blur, fade in. u = 0…1. Returns the css pieces. */
const enter = (u, rise = 36) => { const e = out(u); return { o: clamp(u * 2.2), y: (1 - e) * rise, blur: (1 - e) * 16 } }
const place = (node, x, y, { o = 1, dy = 0, blur = 0, scale = 1 } = {}) => {
  node.style.display = o <= 0.002 ? 'none' : ''
  node.style.opacity = String(clamp(o))
  node.style.transform = `translate(${x}px, ${y + dy}px) scale(${scale})`
  node.style.filter = blur > 0.05 ? `blur(${blur.toFixed(2)}px)` : ''
}

const slip = make('slip', '<div class="slip-tag">例题</div><div class="slip-text"></div>')
const punch = make('punch'), punchSub = make('punch-sub')
const kw = make('kw'), xp = make('xp', '<div class="xp-name"></div><div class="xp-read"></div>')
const sub = make('sub')
const sheet = make('sheet')
const end = make('end', `<div class="end-brand"><svg width="84" height="84" viewBox="0 0 32 32" aria-hidden="true">
  <defs><linearGradient id="end-a" x1="4" y1="28" x2="28" y2="4" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#1ec8f7"/><stop offset=".55" stop-color="#2f7bff"/><stop offset="1" stop-color="#2a5cf0"/></linearGradient>
  <linearGradient id="end-b" x1="4" y1="4" x2="28" y2="28" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#2f86ff"/><stop offset=".5" stop-color="#1f49d8"/><stop offset="1" stop-color="#173aa8"/></linearGradient></defs>
  <g fill="none" stroke-width="4.1" stroke-linecap="round"><ellipse cx="16" cy="16" rx="13.2" ry="6.9" transform="rotate(45 16 16)" stroke="url(#end-b)"/><ellipse cx="16" cy="16" rx="13.2" ry="6.9" transform="rotate(-45 16 16)" stroke="url(#end-a)"/><path d="M 22.7 13.1 A 13.2 6.9 45 0 1 25.33 25.33" stroke="url(#end-b)"/></g></svg><span>PhysicsOS</span></div>
  <div class="end-line"></div><div class="end-meta"><span>开源</span><i></i><span>公益</span><i></i><span>初高中物理实验与学习平台</span></div><div class="end-url">physics.dongsiwei.com</div>`)
const burst = make('burst', '<svg width="400" height="400" viewBox="-200 -200 400 400"></svg>')
const pulse = make('pulse', '<i></i>')
const cursor = make('cursor', `<svg data-kind="arrow" width="38" height="38" viewBox="0 0 28 28"><path d="M4 2.5v20.2l5.3-4.9 3.6 8 3.4-1.5-3.6-7.8h7.2z" fill="#151a17" stroke="#fff" stroke-width="1.7" stroke-linejoin="round"/></svg>
  <svg data-kind="grab" width="46" height="46" viewBox="0 0 46 46" style="margin:-23px 0 0 -23px"><circle cx="23" cy="23" r="15" fill="rgba(34,48,42,.28)" stroke="#fff" stroke-width="3"/><circle cx="23" cy="23" r="5" fill="#22302a"/></svg>`)

const selection = make('selection'), bar = make('caret')
const marks = [make('mark'), make('mark'), make('mark'), make('mark')]; let marksUsed = 0

const tags = Array.from({ length: 12 }, () => make('tag')); let tagsUsed = 0

const texts = []   // what window.TEXTS reports this frame
const note = (id, node, text, pass) => { if (node.style.display === 'none' || (node.style.opacity !== '' && Number(node.style.opacity) < 0.9)) return; const r = node.getBoundingClientRect(); texts.push({ id, text, x0: r.left, y0: r.top, x1: r.right, y1: r.bottom, ...(pass ? { pass: true } : {}) }) }
export const TEXTS = () => texts.slice()

export function reset() {
  for (const node of root.children) node.style.display = 'none'
  texts.length = 0; marksUsed = 0; tagsUsed = 0
}

/** Selected text in a field (the browser's own selection needs keyboard focus, which a rendered frame does not have). */
export function select(x, y, w, h) { selection.style.width = `${w}px`; selection.style.height = `${h}px`; place(selection, x, y) }
/** The text caret. */
export function caret(x, y, h) { bar.style.height = `${h}px`; place(bar, x, y) }
/** A soft mark behind something that just changed. o = 0…1. */
export function mark(x, y, w, h, o) { const m = marks[marksUsed++]; if (!m) return; m.style.width = `${w}px`; m.style.height = `${h}px`; place(m, x, y, { o }) }

/** The textbook sentence on its slip. shown = how many characters are typed (may be fractional), strike = 0…1 crossed out. */
export function textbook(text, x, y, { o = 1, shown = 99, strike = 0, dy = 0, tag = '例题' } = {}) {
  const body = slip.children[1]
  slip.style.display = ''   // measured below: must be laid out
  if (body.dataset.text !== text) { body.dataset.text = text; body.innerHTML = chars(text) + '<div class="slip-strike"></div>' }
  slip.children[0].lastChild.textContent = tag
  const spans = body.querySelectorAll('span')
  spans.forEach((s, i) => { const u = clamp(shown - i); s.style.opacity = String(u); s.style.transform = `translateY(${(1 - out(u)) * 10}px)` })
  body.lastChild.style.width = `${strike * (body.scrollWidth + 16)}px`
  place(slip, x, y, { o, dy })
  note('textbook', slip, text)
}

/** The punchline: words arrive one at a time. words = [{ text, u }], u = 0…1 entrance of that word. */
export function title(words, x, y, { o = 1, sub: subText, subU = 0, color } = {}) {
  const key = words.map(w => w.text).join('|')
  if (punch.dataset.key !== key) { punch.dataset.key = key; punch.innerHTML = words.map(w => `<span>${w.text}</span>`).join('') }
  ;[...punch.children].forEach((s, i) => { const e = enter(words[i].u, 44); s.style.opacity = String(e.o); s.style.transform = `translateY(${e.y}px)`; s.style.filter = e.blur > 0.05 ? `blur(${e.blur.toFixed(2)}px)` : '' })
  punch.style.color = color ?? ''
  place(punch, x, y, { o })
  if (words.every(w => w.u >= 1)) note('title', punch, words.map(w => w.text).join(''))
  if (subText) { punchSub.textContent = subText; const e = enter(subU, 28); place(punchSub, x + 8, y + punch.offsetHeight + 18, { o: o * e.o, dy: e.y, blur: e.blur }); if (subU >= 1) note('title-sub', punchSub, subText) }
}

/** One big word for a hero shot. */
export function keyword(text, x, y, u, { o = 1 } = {}) {
  kw.textContent = text; kw.style.display = ''
  const e = enter(u, 40); place(kw, x, y, { o: o * e.o, dy: e.y, blur: e.blur })
  if (u >= 1) note('kw:' + text, kw, text)
  return kw.offsetWidth
}

/** The experiment's name and its live readings. */
export function experiment(domain, name, readings, x, y, u, { o = 1, color = '#497357' } = {}) {
  xp.children[0].innerHTML = `<i style="background:${color}"></i><span>${name}</span><em>${domain}</em>`
  xp.children[1].innerHTML = readings.map(r => `<span>${r}</span>`).join('')
  xp.children[1].style.display = readings.length ? '' : 'none'
  const e = enter(u, 24); place(xp, x, y, { o: o * e.o, dy: e.y, blur: e.blur })
  if (u >= 1) note('xp:' + name, xp.children[0], name + domain, true)
}

export function subtitle(text, { o = 1, y = 962 } = {}) {
  sub.textContent = text
  sub.style.display = ''
  place(sub, 960 - sub.offsetWidth / 2, y, { o })
  note('subtitle:' + text, sub, text)
}

/** A paper sheet over the picture (o = 1 hides it all). */
export function paper(o) { place(sheet, 0, 0, { o }) }

/** Pointer. kind = 'arrow' | 'grab'; press = 0…1 squeezes it a little. */
export function pointer(x, y, { kind = 'arrow', o = 1, press = 0 } = {}) {
  for (const svg of cursor.children) svg.style.display = svg.dataset.kind === kind ? 'block' : 'none'
  place(cursor, x, y, { o, scale: 1 - 0.12 * press })
}

/** A click: one ring opening out. u = 0…1. */
export function click(x, y, u) {
  if (u <= 0 || u >= 1) return
  const r = 14 + 34 * out(u), ring = pulse.firstChild
  ring.style.width = ring.style.height = `${2 * r}px`; ring.style.opacity = String((1 - u) * 0.9); ring.style.borderWidth = `${3 - 2 * u}px`
  place(pulse, x, y)
}

/** The collision: a ring and a few short rays from the point of contact. u = 0…1. */
export function impact(x, y, u, { color = '#22302a', size = 150 } = {}) {
  if (u <= 0 || u >= 1) return
  const svg = burst.firstChild, e = out(u), r0 = size * (0.25 + 0.75 * e), fade = (1 - u) ** 1.4
  let d = ''
  for (let i = 0; i < 10; i++) { const a = i / 10 * Math.PI * 2 + 0.3, r1 = r0 * 1.12, r2 = r0 * (1.3 + 0.25 * (1 - e)); d += `M${(Math.cos(a) * r1).toFixed(1)} ${(Math.sin(a) * r1).toFixed(1)}L${(Math.cos(a) * r2).toFixed(1)} ${(Math.sin(a) * r2).toFixed(1)}` }
  svg.innerHTML = `<circle r="${r0.toFixed(1)}" fill="none" stroke="${color}" stroke-width="${(5 * fade + 1).toFixed(2)}" opacity="${fade.toFixed(3)}"/><path d="${d}" stroke="${color}" stroke-width="${(4 * fade + 1).toFixed(2)}" stroke-linecap="round" opacity="${fade.toFixed(3)}"/>`
  place(burst, x, y)
}

/** End card. The mark arrives large in the middle, then makes room: brandMove 0 → 1 takes it up to its place over the line. */
export function endCard(o, line, wordU, { brandU = 1, brandMove = 1, metaU = 1, urlU = 1 } = {}) {
  const [brand, lineNode, meta, url] = end.children
  place(end, 0, 0, { o })
  if (o <= 0.002) return
  const key = line.join('|')
  if (lineNode.dataset.key !== key) { lineNode.dataset.key = key; lineNode.innerHTML = line.map(w => `<span>${w}</span>`).join('') }
  ;[...lineNode.children].forEach((s, i) => { const e = enter(wordU[i], 44); s.style.opacity = String(e.o); s.style.transform = `translateY(${e.y}px)`; s.style.filter = e.blur > 0.05 ? `blur(${e.blur.toFixed(2)}px)` : '' })
  const centre = (node, y, u, rise = 26, scale = 1) => { const e = enter(u, rise); node.style.opacity = String(e.o); node.style.transformOrigin = '50% 50%'; node.style.transform = `translate(${960 - node.offsetWidth / 2}px, ${y + e.y}px) scale(${scale})`; node.style.filter = e.blur > 0.05 ? `blur(${e.blur.toFixed(2)}px)` : '' }
  centre(brand, 396 - 160 * brandMove, brandU, 26, 1.7 - 0.7 * brandMove)
  lineNode.style.transform = `translate(${960 - lineNode.offsetWidth / 2}px, 366px)`; centre(meta, 560, metaU); centre(url, 672, urlU)
  if (wordU.every(u => u >= 1)) note('end-line', lineNode, line.join(''))
  if (urlU >= 1) note('end-url', url, 'physics.dongsiwei.com')
  if (metaU >= 1) note('end-meta', meta, '开源公益初高中物理实验与学习平台', true)
}

/** A small name tag (a subject over its live experiment). u = 0…1 entrance. */
export function tag(text, small, color, x, y, u) {
  const node = tags[tagsUsed++]; if (!node) return
  node.innerHTML = `<i style="background:${color}"></i><span>${text}</span><em>${small}</em>`
  const e = enter(u, 14); place(node, x, y, { o: e.o, dy: e.y, blur: e.blur * .5 })
}
