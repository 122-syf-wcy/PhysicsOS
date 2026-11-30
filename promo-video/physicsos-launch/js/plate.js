// Plates. A plate is a photograph of a real place with a switched-off screen in it (made by the image model the user
// named: tools/plate.mjs; its corners measured by tools/plate_prep.py). This module puts the film's page INTO that screen,
// the way the article puts a real interface into Seedance footage:
//   1. four inner corners of the glass                       → plates/<name>.json  quad
//   2. a perspective transform of the page onto those corners → CSS matrix3d, recomputed every frame with the camera
//   3. whatever stands in front of the screen goes back on top → plates/<name>_fg*.png   (#scene-fg)
//   4. `screen` blending, so the glass keeps its own reflections
//   5. a touch of softness, moving grain and light spilling off the screen, so the page sits in the photograph
// The camera is a quadrilateral of the plate that fills the frame. A rectangle is an ordinary framing; the screen's own
// quadrilateral is "inside the screen", where the page is exactly the frame and the photograph is gone.
import { clamp, lerp } from '/core/lib.js'

const $ = id => document.getElementById(id)
const world = $('world'), scene = $('scene'), img = $('scene-img'), bloom = $('scene-bloom'), black = $('scene-black'), fg = $('scene-fg'), grain = $('grain')
const FRAME = [[0, 0], [1920, 0], [1920, 1080], [0, 1080]], UNIT = [[0, 0], [1, 0], [1, 1], [0, 1]]

/* ───────────── 3×3 homographies, row-major flat arrays ───────────── */
function solve(A, b) {
  const n = b.length
  for (let i = 0; i < n; i++) {
    let p = i; for (let r = i + 1; r < n; r++) if (Math.abs(A[r][i]) > Math.abs(A[p][i])) p = r
    ;[A[i], A[p]] = [A[p], A[i]]; [b[i], b[p]] = [b[p], b[i]]
    for (let r = i + 1; r < n; r++) { const f = A[r][i] / A[i][i]; for (let c = i; c < n; c++) A[r][c] -= f * A[i][c]; b[r] -= f * b[i] }
  }
  const x = new Array(n)
  for (let i = n - 1; i >= 0; i--) { let s = b[i]; for (let c = i + 1; c < n; c++) s -= A[i][c] * x[c]; x[i] = s / A[i][i] }
  return x
}
/** The projective map that takes four points to four points. */
export function homography(src, dst) {
  const A = [], b = []
  for (let i = 0; i < 4; i++) { const [x, y] = src[i], [u, v] = dst[i]; A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u); A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v) }
  const h = solve(A, b); return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1]
}
export const mul = (A, B) => [0, 1, 2].flatMap(r => [0, 1, 2].map(c => A[3 * r] * B[c] + A[3 * r + 1] * B[3 + c] + A[3 * r + 2] * B[6 + c]))
export const apply = (H, [x, y]) => { const w = H[6] * x + H[7] * y + H[8]; return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w] }
const shift = (dx, dy) => [1, 0, dx, 0, 1, dy, 0, 0, 1]
const num = v => String(+v.toPrecision(12))
const css = H => { const [a, b, c, d, e, f, g, h] = H.map(v => v / H[8]); return `matrix3d(${num(a)},${num(d)},0,${num(g)},${num(b)},${num(e)},0,${num(h)},0,0,1,0,${num(c)},${num(f)},0,1)` }

/* ───────────── cameras: quadrilaterals of the plate ───────────── */
/** A 16:9 framing: centre (cx, cy) and width w, in plate pixels. */
export const rect = (cx, cy, w) => { const h = w * 9 / 16; return [[cx - w / 2, cy - h / 2], [cx + w / 2, cy - h / 2], [cx + w / 2, cy + h / 2], [cx - w / 2, cy + h / 2]] }
const centre = q => [(q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4, (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4]
const width = q => (Math.hypot(q[1][0] - q[0][0], q[1][1] - q[0][1]) + Math.hypot(q[2][0] - q[3][0], q[2][1] - q[3][1])) / 2
/** Between two cameras, u = 0…1. The size goes geometrically (a steady push), the centre follows the size, and whatever
    makes B not a rectangle (the screen's perspective) comes in with u. */
export function mix(A, B, u) {
  const wa = width(A), wb = width(B), w = wa * Math.pow(wb / wa, u)
  const k = Math.abs(wb - wa) < 1e-6 ? u : (w - wa) / (wb - wa)             // how far the centre has come: tied to the size, so the target never drifts off-frame
  const ca = centre(A), cb = centre(B), c = [lerp(ca[0], cb[0], k), lerp(ca[1], cb[1], k)]
  const ra = rect(ca[0], ca[1], wa), rb = rect(cb[0], cb[1], wb), r = rect(c[0], c[1], w)
  return r.map((p, i) => [p[0] + lerp(A[i][0] - ra[i][0], 0, u) * (w / wa) + lerp(0, B[i][0] - rb[i][0], u) * (w / wb), p[1] + lerp(A[i][1] - ra[i][1], 0, u) * (w / wa) + lerp(0, B[i][1] - rb[i][1], u) * (w / wb)])
}
/** A camera turned by a (radians) about its centre and moved by (dx, dy) frame pixels: a hand holding it. */
export function nudge(view, a, dx, dy) {
  const [cx, cy] = centre(view), k = width(view) / 1920, c = Math.cos(a), s = Math.sin(a)
  return view.map(([x, y]) => [cx + (x - cx) * c - (y - cy) * s + dx * k, cy + (x - cx) * s + (y - cy) * c + dy * k])
}

/* ───────────── plates ───────────── */
const plates = new Map()
/** Load a plate: its picture, its measurements, its foreground cut-outs. chrome = height of the browser bar above the page. */
export async function load(name, { chrome = 0 } = {}) {
  const meta = await (await fetch(`plates/${name}.json`)).json()
  const picture = new Image(); picture.src = `plates/${name}.jpg`; await picture.decode()
  // the page (1920 wide, 1080 + chrome tall) inside the glass: centred, the little that does not fit stays black bezel
  const want = 1920 / (1080 + chrome), k = meta.aspect / want, S0 = homography(UNIT, meta.quad)
  const ix = k > 1 ? (1 - 1 / k) / 2 : 0, iy = k < 1 ? (1 - k) / 2 : 0
  const quad = [[ix, iy], [1 - ix, iy], [1 - ix, 1 - iy], [ix, 1 - iy]].map(p => apply(S0, p))
  const box = homography([[0, 0], [1920, 0], [1920, 1080 + chrome], [0, 1080 + chrome]], quad)     // the glass as a 1920-wide box → plate
  const page = mul(box, shift(0, chrome))                                                          // page pixels → plate
  const cutouts = []
  for (const c of meta.fg ?? []) { const el = new Image(); el.src = `plates/${c.file}`; await el.decode(); el.style.cssText = `position:absolute;left:${c.x}px;top:${c.y}px;width:${c.w}px;height:${c.h}px`; cutouts.push(el) }
  plates.set(name, { name, meta, picture, chrome, quad, box, page, cutouts, glows: [] })
  return plates.get(name)
}
export const get = name => plates.get(name)
/** The camera that is inside the screen: the page fills the frame. */
export const inside = name => FRAME.map(p => apply(plates.get(name).page, p))
/** A page point → plate pixels. */
export const onPlate = (name, p) => apply(plates.get(name).page, p)

/** Light the screen throws on what is around it: a polygon of the plate (plate pixels) with a soft gradient.
    from → to: where the light is strongest and where it has gone. */
export function glow(name, { poly, from, to, color = '236,240,232', a = 0.2, blur = 0 }) {
  const P = plates.get(name), el = document.createElement('div')
  const xs = poly.map(p => p[0]), ys = poly.map(p => p[1]), x0 = Math.min(...xs), y0 = Math.min(...ys), w = Math.max(...xs) - x0, h = Math.max(...ys) - y0
  const ang = Math.atan2(to[0] - from[0], -(to[1] - from[1])) * 180 / Math.PI
  el.style.cssText = `position:absolute;left:${x0}px;top:${y0}px;width:${w}px;height:${h}px;clip-path:polygon(${poly.map(p => `${p[0] - x0}px ${p[1] - y0}px`).join(',')});background:linear-gradient(${ang}deg, rgba(${color},${a}), rgba(${color},0));${blur ? `filter:blur(${blur}px);` : ''}`
  P.glows.push(el); return el
}

let shown = null
/** Show a plate through the camera `view` (a quadrilateral of the plate), with the page in its screen.
    on    0…1  the screen coming on
    enter 0…1  going into the screen: the glass's own reflections, the grain and the softness leave
    soft  px   softness of the page in the photograph (frame pixels, at the page's scale) */
export function show(name, view, { on = 1, enter = 0, soft = 0.5, grainAmount = 0.07, frame = 0 } = {}) {
  const P = plates.get(name), G = homography(view, FRAME), uiH = 1080 + P.chrome
  if (shown !== name) { img.src = P.picture.src; fg.replaceChildren(...P.cutouts, ...P.glows); shown = name }
  scene.style.display = 'block'; img.style.transform = css(G)
  const M = mul(G, P.page), B = css(mul(G, P.box))
  world.style.transform = css(M)
  world.style.mixBlendMode = enter >= 1 ? '' : 'screen'
  world.style.opacity = String(clamp(on))
  world.style.clipPath = `inset(${-P.chrome}px 0 0 0 round ${(P.meta.radius * 1920 || 9).toFixed(1)}px)`
  const s = Math.max(0, soft * (1 - enter))
  world.style.filter = s > 0.05 ? `blur(${(s / scaleOf(M)).toFixed(2)}px)` : ''
  // light off the screen: a halo around the glass, and the glows on what is near it
  bloom.style.display = on > 0.01 && enter < 1 ? 'block' : 'none'
  bloom.style.height = `${uiH}px`; bloom.style.transform = B; bloom.style.opacity = String(clamp(on) * (1 - enter))
  black.style.display = enter > 0.001 ? 'block' : 'none'
  black.style.height = `${uiH}px`; black.style.transform = B; black.style.opacity = String(clamp(enter))
  fg.style.display = enter >= 1 ? 'none' : 'block'; fg.style.transform = css(G)
  for (const el of P.glows) el.style.opacity = String(clamp(on))
  drawGrain(frame, grainAmount * (1 - enter))
  return { G, M }
}
/** Back to a plain page: no photograph, no blending. */
export function hide() {
  scene.style.display = 'none'; bloom.style.display = 'none'; black.style.display = 'none'; fg.style.display = 'none'; grain.style.display = 'none'
  world.style.mixBlendMode = ''; world.style.opacity = ''; world.style.clipPath = ''; world.style.filter = ''; world.style.transform = 'none'
}
/** How much a transform magnifies at the middle of the page (frame pixels per page pixel). */
export function scaleOf(M) { const a = apply(M, [960, 540]), b = apply(M, [961, 540]), c = apply(M, [960, 541]); return (Math.hypot(b[0] - a[0], b[1] - a[1]) + Math.hypot(c[0] - a[0], c[1] - a[1])) / 2 }

/* moving grain: a still photograph has still grain, and that is what gives it away. One noise field per frame, from the
   frame number alone. */
const gctx = grain.getContext('2d'), gimg = gctx.createImageData(960, 540)
let grainFrame = -1
function drawGrain(frame, amount) {
  if (amount < 0.004) { grain.style.display = 'none'; return }
  grain.style.display = 'block'; grain.style.opacity = String(amount)
  if (frame === grainFrame) return
  grainFrame = frame
  let s = (frame * 2654435761 + 12345) >>> 0
  const d = gimg.data
  for (let i = 0; i < d.length; i += 4) { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; const v = 128 + ((s & 255) - 128) * 0.9; d[i] = d[i + 1] = d[i + 2] = v; d[i + 3] = 255 }
  gctx.putImageData(gimg, 0, 0)
}
