import { createHash, randomBytes } from 'node:crypto'
import { makeVisualCodeFrame } from './frames.mjs'
import { createPlaybackResponder, decodeBoundedBase64, MAX_BUNDLE_BYTES } from './runner.mjs'

const MAX_DEFINITION_BYTES = 2_000_000
const BINDING_KEYS = ['schemaVersion', 'jobId', 'attemptId', 'leaseEpoch', 'sourceSha256', 'bundleSha256', 'definitionSha256', 'framesSha256', 'nonce']
const parentOrigin = 'https://viewer.physicsos-validation.invalid'
const hostSuffix = 'visual-playback.invalid'
const sandbox = 'allow-scripts allow-same-origin'
const wide = { width: 760, height: 480 }
const compactSizes = [{ width: 390, height: 420 }, { width: 320, height: 360 }]
// Never reuse a screenshot rectangle: an older compositor submission must
// not contribute pixels to a new playback surface.
const wideSlot = { ...wide, x: 0, y: 0 }
const controlSlot = { ...wide, x: 0, y: wide.height }
const compactSlots = compactSizes.map((size, i) => ({ ...size, x: i ? compactSizes[0].width : 0, y: 2 * wide.height }))
const viewport = { width: wide.width, height: 2 * wide.height + compactSizes[0].height }
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const exactKeys = (value, keys) => record(value) && Object.keys(value).length === keys.length
  && keys.every((key) => Object.hasOwn(value, key))
const hex = (value, length) => typeof value === 'string' && value.length === length && !/[^0-9a-f]/.test(value)
const opaque = (value) => typeof value === 'string' && value.length >= 1 && value.length <= 190
  && /^[A-Za-z0-9_-]/.test(value) && !/[^A-Za-z0-9._:-]/.test(value)
const failures = new WeakMap()
function failure(status, code, stage, reason) {
  const error = Object.assign(new Error(status === 422 ? 'visual code rejected' : 'visual code validator unavailable'), { status, code })
  failures.set(error, Object.freeze({ status, code, stage, ...(reason ? { reason } : {}) }))
  return error
}
// Only verifier-created classifications, never fields from a browser exception.
export const visualCodeFailure = (error) => failures.get(error)
const invalid = (code = 'VISUAL_CODE_INVALID_CONTENT', stage = 'binding', reason) => failure(422, code, stage, reason)
const unavailable = (stage, code = 'VISUAL_CODE_VALIDATOR_UNAVAILABLE', reason) => failure(503, code, stage, reason)
const browserTimeout = (stage) => unavailable(stage, 'VISUAL_CODE_BROWSER_TIMEOUT')

// Preserve the original number spellings in Python's canonical JSON. The full
// JSON has already been parsed; this scan finds the raw top-level engine value.
function engineJson(text) {
  let offset = 0
  let depth = 0
  let engineStart = -1
  let engineEnd = -1
  let awaitingKey = false
  const skipSpace = () => { while (' \t\r\n'.includes(text[offset] ?? '\0')) offset++ }
  while (offset < text.length) {
    const ch = text[offset++]
    if (ch === '"') {
      const start = offset - 1
      while (offset < text.length) {
        const next = text[offset++]
        if (next === '"') break
        if (next === '\\') offset++
      }
      if (depth === 1 && awaitingKey) {
        awaitingKey = false
        if (JSON.parse(text.slice(start, offset)) === 'engine') {
          if (engineStart !== -1) throw invalid()
          skipSpace()
          if (text[offset++] !== ':') throw invalid()
          skipSpace()
          if (text[offset] !== '{') throw invalid()
          engineStart = offset
        }
      }
    } else if (ch === '{' || ch === '[') {
      if (++depth > 64) throw invalid()
      if (depth === 1) awaitingKey = true
    } else if (ch === '}' || ch === ']') {
      if (--depth === 1 && engineStart !== -1 && engineEnd === -1) engineEnd = offset
    } else if (ch === ',' && depth === 1) awaitingKey = true
  }
  if (engineEnd <= engineStart || engineStart === -1) throw invalid()
  return text.slice(engineStart, engineEnd)
}

function parsePayload(payload) {
  try {
    if (!exactKeys(payload, ['binding', 'bundleBase64', 'definitionBase64'])) throw invalid()
    const { binding } = payload
    if (!exactKeys(binding, BINDING_KEYS) || binding.schemaVersion !== 1
      || !opaque(binding.jobId) || !opaque(binding.attemptId)
      || !Number.isSafeInteger(binding.leaseEpoch) || binding.leaseEpoch < 1
      || !hex(binding.nonce, 32)
      || !['sourceSha256', 'bundleSha256', 'definitionSha256', 'framesSha256'].every((key) => hex(binding[key], 64))) throw invalid()
    const bundle = decodeBoundedBase64(payload.bundleBase64, MAX_BUNDLE_BYTES)
    const definition = decodeBoundedBase64(payload.definitionBase64, MAX_DEFINITION_BYTES)
    if (sha(bundle) !== binding.bundleSha256 || sha(definition) !== binding.definitionSha256) throw invalid()
    const text = new TextDecoder('utf-8', { fatal: true }).decode(definition)
    const lesson = JSON.parse(text)
    if (!record(lesson) || !record(lesson.engine) || sha(engineJson(text)) !== binding.framesSha256) throw invalid()
    return {
      binding: Object.fromEntries(BINDING_KEYS.map((key) => [key, binding[key]])), lesson,
      artifact: { bundleBase64: payload.bundleBase64, bundleSha256: binding.bundleSha256 },
    }
  } catch { throw invalid('VISUAL_CODE_INVALID_BINDING') }
}

const delta = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
const relativeDelta = (a, b) => delta(a, b) / Math.max(Math.hypot(...a), Math.hypot(...b), 1e-35)
function changeScore(a, b, motion) {
  let score = 0
  for (const [i, left] of a.objects.entries()) {
    const right = b.objects[i]
    if (motion && left.role !== 'body') continue
    score = Math.max(score, delta(left.position, right.position) / Math.max(...left.size, ...right.size, 1e-35))
    if (!motion) score = Math.max(score, relativeDelta(left.size, right.size), delta(left.rotation, right.rotation),
      left.vector && right.vector ? relativeDelta(left.vector, right.vector) : 0,
      left.direction && right.direction ? relativeDelta(left.direction, right.direction) : 0)
  }
  return score
}

// Optional image evidence for the handwritten incline's front-on, orthographic
// force view. Do not infer physical accuracy for visuals with other cameras or colors.
function inclineAnchors(frame) {
  const panels = []
  for (const { objects } of frame.panels) {
    const bodies = objects.filter((o) => o.role === 'body')
    const ramps = objects.filter((o) => o.role === 'apparatus' && o.kind === 'plane' && o.id.endsWith(':surface'))
    if (bodies.length !== 1 || bodies[0].kind !== 'box' || ramps.length !== 1) return []
    const [body] = bodies, [ramp] = ramps
    if (ramp.rotation[0] !== 0 || ramp.rotation[1] !== 0 || Math.abs(ramp.rotation[2]) < 0.005) return []
    const forces = objects.filter((o) => o.role === 'force' && o.id.startsWith(`${body.id}:force:`))
    const prefix = `${body.id}:force:${ramp.id.slice(0, -':surface'.length)}`
    const normal = forces.find((o) => o.id === `${prefix}:normal`)
    const friction = forces.find((o) => o.id === `${prefix}:friction`)
    const weight = forces.find((o) => o !== normal && o !== friction)
    if (forces.length !== 3 || !normal || !friction || !weight || !(weight.vector[1] < 0)
      || weight.vector[0] !== 0 || weight.vector[2] !== 0) return []
    panels.push({ body, ramp, arrows: [[normal, [42, 120, 214]], [weight, [235, 104, 52]], [friction, [25, 158, 112]]] })
  }
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity]
  for (const { ramp: { size, position, rotation } } of panels) {
    const s = Math.abs(Math.sin(rotation[2])), c = Math.abs(Math.cos(rotation[2]))
    const half = [(c * size[0] + s * size[1]) / 2, (s * size[0] + c * size[1]) / 2, size[2] / 2]
    for (let axis = 0; axis < 3; axis++) {
      low[axis] = Math.min(low[axis], position[axis] - half[axis])
      high[axis] = Math.max(high[axis], position[axis] + half[axis])
    }
  }
  const span = high.map((value, axis) => value - low[axis])
  const center = high.map((value, axis) => (value + low[axis]) / 2)
  const scale = Math.max(...span, 1e-9)
  // This probe uses the wide, two-panel force view, with a fixed 2 px gutter.
  const split = Math.floor((frame.width - 2) / 2)
  const unit = Math.max((span[0] + 0.28 * scale) / split, (span[1] + 0.36 * scale) / frame.height)
  const magnitude = Math.max(0, ...panels.flatMap(({ arrows }) => arrows.map(([arrow]) => Math.hypot(...arrow.vector))))
  if (magnitude === 0) return []
  const lengthScale = 0.20 * scale / magnitude
  return panels.flatMap(({ body, arrows }, i) => {
    const left = i === 0 ? 0 : split + 2
    const right = i === 0 ? split : frame.width
    const at = (point) => [(left + right) / 2 + (point[0] - center[0]) / unit,
      frame.height / 2 - (point[1] - center[1]) / unit]
    const marks = [{ left, right, origin: at(body.position), color: [149, 83, 108] }]
    for (const [arrow, color] of arrows) {
      const ray = [arrow.vector[0] * lengthScale / unit, -arrow.vector[1] * lengthScale / unit]
      if (Math.hypot(...ray) >= 6) marks.push({ left, right, origin: at(arrow.position), ray, color })
    }
    return marks
  })
}

function plan(lesson) {
  try {
    const sample = (time, ids, settings = wide, view = 'scene') => makeVisualCodeFrame(lesson, time, ids, { ...settings, view })
    const start = sample(0, ['default'])
    const variants = lesson.engine.variants
    const base = variants.find((variant) => variant.id === 'default')
    const parameters = lesson.parameters
    if (!Array.isArray(parameters) || parameters.length < 1 || parameters.length > 3 || !record(base.values)) throw invalid()
    const keys = parameters.map(({ id, values, default: initial }) => {
      if (!opaque(id) || !Array.isArray(values) || values.length < 2 || values.length > 5
        || !values.every(Number.isFinite) || !values.includes(initial) || !Object.hasOwn(base.values, id)
        || base.values[id] !== initial) throw invalid()
      return id
    })
    if (new Set(keys).size !== keys.length) throw invalid()
    const alternatives = variants.filter((variant) => {
      if (!record(variant.values) || !parameters.every((p) => Object.hasOwn(variant.values, p.id) && p.values.includes(variant.values[p.id]))) throw invalid()
      return keys.filter((key) => variant.values[key] !== base.values[key]).length === 1
    })
    // Sample the shared engine grid, so each A/B observation differs in one parameter only.
    const indices = new Set([0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => Math.round((base.frames.length - 1) * i / 8)))
    let motion, edit
    for (const i of indices) {
      const t = base.frames[i].t
      const current = sample(t, ['default'])
      const displacement = changeScore(start.panels[0], current.panels[0], true)
      if (displacement > (motion?.strength ?? 1e-7)) motion = { strength: displacement, time: t }
      for (const alternative of alternatives) {
        const alt = sample(t, [alternative.id])
        const strength = changeScore(current.panels[0], alt.panels[0], false)
        if (strength > (edit?.strength ?? 1e-7)) {
          edit = { strength, time: t, variantId: alternative.id }
        }
      }
    }
    if (!motion || !edit) throw invalid()
    const pair = ['default', edit.variantId]
    const incline = sample(0, pair, wide, 'forces')
    const marks = inclineAnchors(incline)
    return {
      first: sample(0, pair), motion: sample(motion.time, pair),
      beforeEdit: sample(edit.time, ['default', 'default'], wide, 'forces'),
      afterEdit: sample(edit.time, pair, wide, 'forces'),
      compact: compactSizes.map((size) => sample(motion.time, pair, size)),
      incline: marks.length > 0 ? { frame: incline, marks } : undefined,
    }
  } catch { throw invalid('VISUAL_CODE_INVALID_FRAME_PLAN', 'frame-plan') }
}

// A trusted reference catches browser, compositor and sandbox setup failures
// independently of any candidate ACK. Both Workers use the same real shell.
const control = Buffer.from(`'use strict';
let canvas, gl;
self.onmessage = ({data}) => {
  if (data.type === 'init') {
    canvas = data.canvas;
    gl = canvas.getContext('webgl2', {alpha: false});
    if (!gl || gl.isContextLost()) throw Error('webgl2 unavailable');
    self.postMessage({type:'ready'});
  } else if (data.type === 'render') {
    const {width, height} = data.frame;
    canvas.width = width;
    canvas.height = height;
    gl.disable(gl.SCISSOR_TEST);
    gl.clearColor(0.94, 0.91, 0.86, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(width >> 2, height >> 2, width >> 1, height >> 1);
    gl.clearColor(0.1, 0.37, 0.61, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.finish();
    self.postMessage({type:'painted',seq:data.seq});
  }
};`)
const controlArtifact = { bundleBase64: control.toString('base64'), bundleSha256: sha(control) }
const newTarget = (artifact) => {
  const host = `${randomBytes(16).toString('hex')}.${hostSuffix}`
  const ticket = randomBytes(24).toString('hex')
  return { host, ticket, artifact, origin: `https://${host}`, path: `/v1/${ticket}/`, shellSeen: false, workSeen: false }
}

function within(promise, ms, onTimeout) {
  let timer
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(onTimeout()), ms) }),
  ]).finally(() => clearTimeout(timer))
}

function connect(page, target, slot) {
  return page.evaluate(async ({ url, origin, sandbox, slot }) => {
    const readyDeadline = performance.now() + 9_750
    const frame = document.createElement('iframe')
    frame.setAttribute('sandbox', sandbox)
    frame.style.position = 'absolute'
    frame.style.left = `${slot.x}px`
    frame.style.top = `${slot.y}px`
    frame.style.width = `${slot.width}px`
    frame.style.height = `${slot.height}px`
    frame.src = url
    const loaded = new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), 4_000)
      frame.addEventListener('load', () => { clearTimeout(timer); resolve(true) }, { once: true })
    })
    document.body.append(frame)
    if (!await loaded) return { type: 'timeout' }
    const { port1, port2 } = new MessageChannel()
    let wait, dead
    const stop = (reason = 'shell-error') => {
      dead ??= { type: 'unavailable', reason }
      wait?.(dead)
    }
    port1.onmessage = ({ data, ports }) => {
      for (const port of ports) port.close()
      if (ports.length || !data || typeof data !== 'object' || dead) { stop(); return }
      const keys = Object.keys(data).length
      if (data.type === 'unavailable' && keys === 2) {
        if (data.reason === 'worker-timeout') stop('worker-timeout')
        else if (data.reason === 'worker-error') stop('worker-error')
        else if (data.reason === 'worker-protocol') stop('worker-protocol')
        else stop()
      } else if (wait && data.type === 'ready' && keys === 1) wait({ type: 'ready' })
      else if (wait && data.type === 'painted' && keys === 2 && Number.isInteger(data.seq)) {
        wait({ type: 'painted', seq: data.seq })
      } else stop()
    }
    port1.onmessageerror = () => stop()
    function exchange(send, limit) {
      return new Promise((resolve) => {
        if (dead) { resolve(dead); return }
        const timer = setTimeout(() => { wait = undefined; resolve({ type: 'timeout' }) }, limit)
        wait = (message) => { clearTimeout(timer); wait = undefined; resolve(message) }
        send()
      })
    }
    globalThis.__visualCodeDriver = {
      render: (seq, frame) => exchange(() => port1.postMessage({ type: 'render', seq, frame }),
        seq === 1 ? 5_250 : 2_000),
      close: () => { port1.close(); frame.remove(); return dead },
    }
    return exchange(() => frame.contentWindow.postMessage({ type: 'visual-code-connect' }, origin, [port2]),
      Math.max(1, readyDeadline - performance.now()))
  }, { url: target.origin + target.path, origin: target.origin, sandbox, slot })
}

async function release(page, stage) {
  const workers = page.workers()
  const closed = workers.map((worker) => new Promise((resolve) => worker.once('close', resolve)))
  const failed = await page.evaluate(() => globalThis.__visualCodeDriver.close())
  await within(Promise.all(closed), 2_000, () => browserTimeout(stage))
  return { workers: workers.length, failed }
}

async function canvasClip(page, slot) {
  const canvas = page.frameLocator('iframe').locator('canvas')
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  const box = await canvas.boundingBox()
  if (box?.x !== slot.x || box.y !== slot.y || box.width !== slot.width || box.height !== slot.height) {
    throw Error('unexpected canvas layout')
  }
  return { ...box, scale: 1 }
}

async function canvasShot(page, session, clip) {
  // The trusted shell owns CSS geometry. Wait a compositor tick and capture
  // only the attested clip, not the surrounding page or its readouts.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)))
  const { data } = await session.send('Page.captureScreenshot', {
    format: 'png', clip, captureBeyondViewport: false, fromSurface: true, optimizeForSpeed: true,
  })
  return { encoded: data, fingerprint: sha(Buffer.from(data, 'base64')) }
}

async function picture(page, shot, frame, label, compareTo, marks = []) {
  const evidence = await page.evaluate(async ({ encoded, width, height, label, compareTo, marks }) => {
    const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0))
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
    if (bitmap.width !== width || bitmap.height !== height) throw Error('unexpected canvas dimensions')
    const ctx = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })
    ctx.drawImage(bitmap, 0, 0)
    bitmap.close()
    const pixels = ctx.getImageData(0, 0, width, height).data
    const store = globalThis.__visualCodePixels ??= new Map()
    const ref = store.get(compareTo)
    if (compareTo !== undefined && ref?.length !== pixels.length) throw Error('unexpected comparison dimensions')
    store.set(label, pixels)
    const count = new Uint32Array(4096)
    for (let i = 0; i < pixels.length; i += 4) count[(pixels[i] >> 4) * 256 + (pixels[i + 1] >> 4) * 16 + (pixels[i + 2] >> 4)]++
    let mode = 0
    for (let i = 1; i < count.length; i++) if (count[i] > count[mode]) mode = i
    const background = [(mode >> 8) * 16 + 8, ((mode >> 4) & 15) * 16 + 8, (mode & 15) * 16 + 8]
    const distance = (left, i, right, j) => Math.max(
      Math.abs(left[i] - right[j]), Math.abs(left[i + 1] - right[j + 1]), Math.abs(left[i + 2] - right[j + 2]),
    )
    let inkPixels = 0, edgePixels = 0, changedPixels = 0
    for (let i = 0; i < pixels.length; i += 4) {
      if (distance(pixels, i, background, 0) >= 32) inkPixels++
      if ((i % (width * 4) !== 0 && distance(pixels, i, pixels, i - 4) >= 20)
        || (i >= width * 4 && distance(pixels, i, pixels, i - width * 4) >= 20)) edgePixels++
      if (ref && distance(pixels, i, ref, i) >= 18) changedPixels++
    }
    let anchorMatches = 0, anchorInk = 0
    for (const { left, right, origin, ray, color } of marks) {
      const len = ray ? Math.hypot(...ray) : 0
      const radius = Math.max(4, Math.min(9, len * 0.19))
      let total = 0, sumX = 0, sumY = 0, onRay = 0, atTip = 0
      for (let y = 0; y < height; y++) for (let x = left; x < right; x++) {
        const i = 4 * (y * width + x)
        if (distance(pixels, i, color, 0) > 7) continue
        total++
        const dx = x + 0.5 - origin[0], dy = y + 0.5 - origin[1]
        sumX += dx; sumY += dy
        if (ray) {
          const progress = (dx * ray[0] + dy * ray[1]) / (len * len)
          if (progress >= -0.12 && progress <= 1.2 && Math.abs(dx * ray[1] - dy * ray[0]) / len <= radius) {
            onRay++
            if (progress >= 0.64) atTip++
          }
        }
      }
      const matched = ray ? onRay >= 8 && onRay >= 0.7 * total && atTip >= 3
        : total >= 12 && Math.hypot(sumX / total, sumY / total) <= 6
      if (matched) { anchorMatches++; anchorInk += ray ? onRay : total }
    }
    return { inkPixels, edgePixels, changedPixels, anchorMatches, anchorInk }
  }, { encoded: shot.encoded, width: frame.width, height: frame.height, label, compareTo, marks })
  return { ...evidence, width: frame.width, height: frame.height }
}

const painted = (sample) => sample.inkPixels >= Math.max(80, Math.floor(sample.width * sample.height * 0.00075)) && sample.edgePixels >= 36

async function observe(context, artifact, frames, setStage) {
  setStage('browser-setup')
  const reference = newTarget(controlArtifact), candidate = newTarget(artifact)
  const compactTargets = compactSlots.map(() => newTarget(artifact))
  const probes = [reference, candidate, ...compactTargets]
  const targets = new Map(probes.map((target) => [target.host, target]))
  const frameOrigins = probes.map((target) => target.origin).join(' ')
  const respond = createPlaybackResponder({ parentOrigin, hostSuffix }, async ({ host, ticket }) => {
    const target = targets.get(host)
    return target?.ticket === ticket ? target.artifact : null
  })
  let blocked = 0
  await context.routeWebSocket('**/*', async (route) => { blocked++; await route.close() })
  await context.route('**/*', async (route) => {
    const request = route.request(), url = new URL(request.url())
    if (request.method() === 'GET' && request.isNavigationRequest() && url.href === `${parentOrigin}/`) {
      await route.fulfill({
        contentType: 'text/html; charset=utf-8',
        headers: { 'content-security-policy': `default-src 'none'; img-src data:; style-src 'unsafe-inline'; frame-src ${frameOrigins}; frame-ancestors 'none'` },
        body: '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="icon" href="data:,"><style>html,body,iframe{width:100%;height:100%;margin:0;display:block;border:0;overflow:hidden}</style>',
      })
      return
    }
    const target = targets.get(url.host)
    if (target?.origin === url.origin && !url.search && !url.hash
      && [target.path, target.path + 'shell.js', target.path + 'work.js'].includes(url.pathname)) {
      const response = await respond({ method: request.method(), host: url.host, path: url.pathname,
        destination: request.headers()['sec-fetch-dest'] })
      await route.fulfill(response)
      if (response.status === 200) {
        if (url.pathname.endsWith('/work.js')) target.workSeen = true
        if (url.pathname.endsWith('/shell.js')) target.shellSeen = true
      }
      return
    }
    blocked++
    await route.abort('blockedbyclient')
  })
  const page = await context.newPage()
  const session = await context.newCDPSession(page)
  let crashed = false
  page.on('crash', () => { crashed = true })
  page.setDefaultTimeout(4_000)
  await page.goto(parentOrigin, { waitUntil: 'load' })
  let seq = 0
  let clip
  let presented
  function shellFailure(reply, stage, fixture, contentCode) {
    if (!crashed && (reply?.reason === 'worker-error' || reply?.reason === 'worker-protocol')) {
      return fixture ? unavailable(stage, undefined, reply.reason) : invalid(contentCode, stage, reply.reason)
    }
    if (reply?.reason === 'worker-timeout') return unavailable(stage, 'VISUAL_CODE_WORKER_TIMEOUT')
    if (reply?.type === 'timeout') return unavailable(stage, 'VISUAL_CODE_CHANNEL_TIMEOUT')
    return unavailable(stage)
  }
  const start = async (target, slot, stage, fixture) => {
    setStage(stage)
    const reply = await connect(page, target, slot)
    const assetsMissing = !target.shellSeen || !target.workSeen
    if (crashed || assetsMissing || reply?.type !== 'ready') {
      throw shellFailure(reply, stage, fixture || assetsMissing, 'VISUAL_CODE_START_FAILED')
    }
    seq = 0
    presented = undefined
    const current = `${stage}-layout`
    setStage(current)
    clip = await within(canvasClip(page, slot), 3_600, () => browserTimeout(current))
  }
  const capture = async (stage) => {
    const deadline = performance.now() + 3_600
    const current = `${stage}-capture`
    setStage(current)
    const shot = await within(canvasShot(page, session, clip), 3_000, () => browserTimeout(current))
    return { ...shot, deadline }
  }
  const measure = (shot, frame, stage, compareTo, marks) => {
    const current = `${stage}-measure`
    setStage(current)
    return within(picture(page, shot, frame, stage, compareTo, marks),
      Math.max(0, shot.deadline - performance.now()), () => browserTimeout(current))
  }
  const baseline = async (stage) => (await capture(`${stage}-baseline`)).fingerprint
  const render = async (frame, stage, { compareTo, change, fixture, marks, fresh = false } = {}) => {
    setStage(`${stage}-ack`)
    const expected = ++seq
    const ack = await page.evaluate(({ seq, frame }) => globalThis.__visualCodeDriver.render(seq, frame), { seq: expected, frame })
    if (crashed || ack?.type !== 'painted' || ack.seq !== expected) {
      throw shellFailure(ack, stage, fixture, 'VISUAL_CODE_RENDER_FAILED')
    }
    // ACK is not compositor evidence. Confirm new pixels on consecutive
    // captures before decoding them. Only back off if the surface is unchanged.
    const settleUntil = performance.now() + (expected === 1 ? 2_200 : 1_500)
    let previous, measured, sample, code, stable, stale
    do {
      const shot = await capture(stage)
      stable = shot.fingerprint === previous
      stale = shot.fingerprint === presented
      previous = shot.fingerprint
      if (stable && !(fresh && stale)) {
        if (measured !== shot.fingerprint) {
          sample = await measure(shot, frame, stage, compareTo, marks)
          measured = shot.fingerprint
          code = !painted(sample) ? 'VISUAL_CODE_PAINT_REJECTED'
            : change === 'different' && sample.changedPixels < 60 ? 'VISUAL_CODE_CHANGE_UNRESOLVED'
              : change === 'same' && sample.changedPixels > 60 ? 'VISUAL_CODE_REPLAY_REJECTED' : undefined
        }
        if (!code && !stale) break
      }
      if (stable && performance.now() < settleUntil) {
        setStage(`${stage}-settle`)
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
    } while (performance.now() < settleUntil)
    if (crashed) throw unavailable(stage)
    if (!stable || (stale && (fresh || code))) throw unavailable(stage, 'VISUAL_CODE_PAINT_UNOBSERVED')
    if (code) throw fixture ? unavailable(stage, code) : invalid(code, stage)
    presented = previous
    return sample
  }
  const finish = async (stage, fixture) => {
    setStage(stage)
    const result = await release(page, stage)
    if (result.failed) throw shellFailure(result.failed, stage, fixture, 'VISUAL_CODE_RENDER_FAILED')
    if (result.workers !== 1 || crashed) throw unavailable(stage)
    return result.workers
  }
  await start(reference, controlSlot, 'reference-start', true)
  const controlFrame = await render(frames.first, 'reference-paint', { fixture: true })
  await finish('reference-release', true)
  if (blocked) throw unavailable('reference-release', 'VISUAL_CODE_REQUEST_BLOCKED')

  await start(candidate, wideSlot, 'candidate-start')
  presented = await baseline('first-paint')
  const first = await render(frames.first, 'first-paint', { fresh: true })
  const motion = await render(frames.motion, 'motion', { compareTo: 'first-paint', change: 'different' })
  // Inspect the same paused surface without sending an additional render request.
  setStage('pause')
  await new Promise((resolve) => setTimeout(resolve, 160))
  const pauseShot = await capture('pause')
  const pause = await measure(pauseShot, frames.motion, 'pause', 'motion')
  if (crashed) throw unavailable('pause')
  if (pause.changedPixels > 30) throw invalid('VISUAL_CODE_PAUSE_REJECTED', 'pause')
  presented = pauseShot.fingerprint
  const seek = await render(frames.first, 'seek', { compareTo: 'first-paint', change: 'same', fresh: true })
  const beforeEdit = await render(frames.beforeEdit, 'parameter-before', { fresh: true })
  const afterEdit = await render(frames.afterEdit, 'parameter-after', { compareTo: 'parameter-before', change: 'different' })
  const restoredEdit = await render(frames.beforeEdit, 'parameter-reset', { compareTo: 'parameter-before', change: 'same', fresh: true })
  const arc = frames.incline ? await render(frames.incline.frame, 'incline', { marks: frames.incline.marks }) : undefined
  const releasedWorkers = await finish('candidate-release')
  const compact = []
  for (const [i, frame] of frames.compact.entries()) {
    const stage = i === 0 ? 'compact-390' : 'compact-320'
    await start(compactTargets[i], compactSlots[i], `${stage}-start`)
    presented = await baseline(stage)
    compact.push(await render(frame, stage, { fresh: true }))
    await finish(`${stage}-release`)
  }
  const wideSamples = [first, motion, seek, beforeEdit, afterEdit, restoredEdit, ...(arc ? [arc] : [])]
  if (blocked) throw invalid('VISUAL_CODE_REQUEST_BLOCKED', 'request-policy')
  return {
    motionPixels: motion.changedPixels, parameterPixels: afterEdit.changedPixels,
    wideInkPixels: Math.min(...wideSamples.map((sample) => sample.inkPixels)),
    compactInkPixels: Math.min(...compact.map((sample) => sample.inkPixels)),
    wideEdgePixels: Math.min(...wideSamples.map((sample) => sample.edgePixels)),
    compactEdgePixels: Math.min(...compact.map((sample) => sample.edgePixels)),
    compact390InkPixels: compact[0].inkPixels, compact320InkPixels: compact[1].inkPixels,
    pausedChangedPixels: pause.changedPixels, seekChangedPixels: seek.changedPixels,
    parameterResetChangedPixels: restoredEdit.changedPixels,
    motionTimeMs: Math.round(frames.motion.time * 1000), parameterTimeMs: Math.round(frames.afterEdit.time * 1000),
    webglControlInkPixels: controlFrame.inkPixels, releasedWorkers,
    ...(arc ? { inclineAnchorsExpected: frames.incline.marks.length, inclineAnchorsMatched: arc.anchorMatches,
      inclineAnchorInkPixels: arc.anchorInk } : {}),
  }
}

/** Run a frozen candidate with a caller-owned, sandboxed Chromium. */
export async function validateVisualCode(browser, payload) {
  const { binding, lesson, artifact } = parsePayload(payload)
  const frames = plan(lesson)
  let context, expired = false, stage = 'browser-context'
  try {
    const checks = await within((async () => {
      context = await browser.newContext({
        viewport, deviceScaleFactor: 1, offline: true, serviceWorkers: 'block', acceptDownloads: false, hasTouch: true,
      })
      if (expired) { await context.close(); throw browserTimeout(stage) }
      return observe(context, artifact, frames, (current) => { stage = current })
    })(), 26_000, () => browserTimeout(stage)) // Leave 2 s of the browser budget for cleanup.
    return { binding, passed: true, checks }
  } catch (error) {
    if (visualCodeFailure(error) && browser.isConnected()) throw error
    throw unavailable(stage)
  } finally {
    expired = true
    if (context) await within(context.close(), 2_000, () => browserTimeout('context-close')).catch((error) => {
      throw visualCodeFailure(error) ? error : unavailable('context-close')
    })
  }
}
