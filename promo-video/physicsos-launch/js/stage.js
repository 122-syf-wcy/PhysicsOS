// The 3D stage: the product's experiment renderer (lab/src, copied from experiment-packages/lab-collection) drawing into
// one <canvas>. The film decides where the stage sits in the frame and how big its interface is drawn.
import { renderFrame, setView, projectPoint } from '../lab/src/renderer.js'

const box = document.getElementById('stagebox')
const home = box.parentNode, after = box.nextSibling   // the free stage sits above the pages and under the film's overlay

/** Put the stage in the frame as a free rectangle (hero shots). `ui` = how many frame pixels one stage pixel covers. */
export function placeFree({ x = 0, y = 0, w = 1920, h = 1080, ui = 2, radius = 0 } = {}) {
  if (box.parentNode !== home) home.insertBefore(box, after)
  box.dataset.mode = 'free'
  box.style.cssText = `position:absolute;left:0;top:0;width:${w / ui}px;height:${h / ui}px;transform-origin:0 0;transform:translate(${x}px,${y}px) scale(${ui});border-radius:${radius / ui}px;overflow:hidden`
  return ui
}

/** Put the stage inside a slot of a product page (the page lays it out; the page camera scales it). */
export function placeIn(slot) {
  if (box.parentNode !== slot) slot.prepend(box)
  box.dataset.mode = 'slot'
  box.style.cssText = 'position:relative;width:100%;height:100%;min-height:0;overflow:hidden'
}

export function hide() { box.style.display = 'none' }

/** Draw one product snapshot. view = { yaw, pitch, zoom, pan:{x,y}, full }, sharp = canvas pixels per stage pixel. */
export function draw(snapshot, view = {}, sharp = 2) {
  box.style.display = ''
  setView({ yaw: -0.48, pitch: 0.23, zoom: 1, pan: { x: 0, y: 0 }, full: false, frameBounds: null, ...view, pixelRatio: sharp })
  renderFrame(snapshot)
}

/** Where a point of the experiment's world is in the film frame (pixels), after the last draw. */
export function locate(p) {
  const q = projectPoint(p); if (!q) return undefined
  const host = document.getElementById('canvas'), r = host.getBoundingClientRect()
  return { x: r.left + q.x * r.width / host.clientWidth, y: r.top + q.y * r.height / host.clientHeight }
}
export const canvasRect = () => document.getElementById('canvas').getBoundingClientRect()

/** Hide the stage's label chips (the end card keeps only the motion). */
export function quiet(on) { if (on) box.dataset.quiet = '1'; else delete box.dataset.quiet }

/** Copy what the stage shows right now into a 2D canvas (the wall of live experiments is built from such copies). */
export function copyTo(ctx, x, y, w, h, alpha = 1) {
  const gl = document.querySelector('#canvas canvas'); if (!gl) return
  ctx.globalAlpha = alpha; ctx.drawImage(gl, 0, 0, gl.width, gl.height, x, y, w, h); ctx.globalAlpha = 1
}
