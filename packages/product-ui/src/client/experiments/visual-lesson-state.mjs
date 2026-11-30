// This module consumes server-solved samples. It never runs an authored expression or fetches an asset.
const kinds = new Set(['box', 'sphere', 'cylinder', 'plane', 'field', 'arrow', 'trajectory'])
const roles = new Set(['body', 'apparatus', 'field', 'force', 'velocity', 'trajectory'])
const quantities = new Set(['position', 'velocity', 'force', 'netForce', 'trajectory'])
const bad = (message) => { throw new TypeError(`作品数据无效：${message}`) }
const record = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const list = (v, max, min = 0) => Array.isArray(v) && v.length >= min && v.length <= max
const text = (v, limit = 160) => typeof v === 'string' && v.trim().length > 0 && v.length <= limit
const key = (v) => text(v) && !['__proto__', 'constructor', 'prototype'].includes(v)
const vec = (v) => list(v, 3, 3) && v.every(Number.isFinite)
const length = (v) => Math.hypot(...v)
const own = (v, k) => Object.hasOwn(v, k)
function index(items, label) {
  const out = new Map()
  for (const item of items) {
    if (!record(item) || !key(item.id) || out.has(item.id)) bad(`${label}标识缺失或重复`)
    out.set(item.id, item)
  }
  return out
}

export function prepareVisualLesson(input) {
  if (!record(input) || input.schemaVersion !== 1 || !text(input.title, 512)) bad('不支持的作品格式')
  const { durationSeconds: duration, objects, parameters, steps, frameBindings, engine } = input
  if (!Number.isFinite(duration) || duration <= 0 || !list(objects, 96, 1) || !list(steps, 64, 1)
    || !list(parameters, 16) || !list(frameBindings, 128, 1) || !list(engine?.variants, 128, 1)) bad('缺少场景、时间轴或求解结果')
  const byObject = index(objects, '对象'), byVariant = index(engine.variants, '参数组合')
  const byParameter = index(parameters, '参数'), bindings = new Map(), requiredBodies = new Set()
  if (!byVariant.has('default')) bad('缺少默认求解结果')
  for (const o of objects) {
    if (!kinds.has(o.kind) || !roles.has(o.role) || !text(o.label) || !/^#[\da-f]{6}$/i.test(o.color)
      || !vec(o.position) || !vec(o.rotation) || !vec(o.size) || o.size.some((n) => n <= 0)) bad(`不支持的基元 ${o.id}`)
  }
  for (const p of parameters) {
    if (!text(p.label) || !list(p.values, 128, 1) || !p.values.every(Number.isFinite)
      || new Set(p.values).size !== p.values.length || !p.values.includes(p.default)) bad(`参数 ${p.id} 的档位无效`)
  }
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i]
    if (!record(s) || !text(s.title, 512) || !text(s.text, 1024) || !Number.isFinite(s.at) || s.at < 0 || s.at > duration
      || (i === 0 ? s.at !== 0 : s.at <= steps[i - 1].at)) bad('教学步骤时间无效')
  }
  for (const b of frameBindings) {
    const o = byObject.get(b?.objectId)
    if (!o || bindings.has(o.id) || !key(b.bodyId) || !quantities.has(b.quantity)
      || (b.quantity === 'force' && !key(b.forceId))
      || ((b.quantity === 'trajectory') !== (o.kind === 'trajectory')) || (o.kind === 'arrow' && b.quantity === 'position')
      || (['force', 'netForce', 'velocity'].includes(b.quantity) && o.kind !== 'arrow')) bad('帧绑定无效')
    bindings.set(o.id, b); requiredBodies.add(b.bodyId)
  }
  if (objects.some((o) => ['body', 'force', 'velocity', 'trajectory'].includes(o.role) && !bindings.has(o.id))) bad('缺少物理绑定')

  const combinations = new Map()
  const combinationKey = (values) => JSON.stringify(parameters.map((p) => values[p.id]))
  let totalSamples = 0
  for (const v of engine.variants) {
    if (!record(v.values) || !list(v.frames, 10000, 2) || !parameters.every((p) => own(v.values, p.id) && p.values.includes(v.values[p.id]))
      || (v.id === 'default' && !parameters.every((p) => v.values[p.id] === p.default))) bad('参数组合未经求解')
    const combination = combinationKey(v.values)
    if (combinations.has(combination)) bad('重复的参数组合')
    combinations.set(combination, v.id)
    if (v.apparatus != null && !record(v.apparatus)) bad('装置姿态无效')
    for (const [id, a] of Object.entries(v.apparatus ?? {})) {
      if (!byObject.has(id) || !record(a) || ['position', 'rotation', 'size', 'direction'].some((k) => a[k] !== undefined && !vec(a[k]))
        || a.size?.some((n) => n <= 0)) bad('装置姿态无效')
    }
    totalSamples += v.frames.length * requiredBodies.size
    if (totalSamples > 1000000) bad('帧数量过多')
    let lastT = -1
    for (const f of v.frames) {
      if (!record(f) || !Number.isFinite(f.t) || f.t <= lastT || f.t < 0 || !record(f.bodies)) bad('求解帧时间无效')
      lastT = f.t
      for (const id of requiredBodies) {
        const body = f.bodies[id]
        if (!own(f.bodies, id) || !record(body) || !vec(body.position) || !vec(body.velocity) || !vec(body.netForce)
          || !record(body.forces)) bad(`缺少物体 ${id} 的求解样本`)
      }
      for (const b of bindings.values()) if (b.quantity === 'force' && !vec(f.bodies[b.bodyId].forces[b.forceId])) bad('缺少力矢量')
    }
    if (v.frames[0].t !== 0 || Math.abs(lastT - duration) > 1e-10 * duration) bad('求解帧未覆盖完整时间轴')
  }
  if (parameters.reduce((n, p) => n * p.values.length, 1) !== combinations.size) bad('参数组合不完整')
  return { input, duration, objects, parameters, steps, bindings, requiredBodies, byVariant, byParameter, combinations, combinationKey }
}

// Keep the preceding authoritative sample at intermediate cursor times. No fabricated intermediate physics states.
export function sampleIndex(frames, time) {
  let lo = 0, hi = frames.length
  while (lo + 1 < hi) { const mid = (lo + hi) >>> 1; if (frames[mid].t <= time) lo = mid; else hi = mid }
  return lo
}

export function evaluateVisualFrame(model, seconds, variantId) {
  const variant = model.byVariant.get(variantId)
  if (!variant || !Number.isFinite(seconds)) bad('请求的时间或参数组合无效')
  const time = Math.max(0, Math.min(seconds, model.duration)), frameIndex = sampleIndex(variant.frames, time)
  const frame = variant.frames[frameIndex], readouts = []
  const objects = model.objects.map((o) => {
    const b = model.bindings.get(o.id), body = b ? frame.bodies[b.bodyId] : null, a = variant.apparatus?.[o.id]
    const transform = { ...o, position: body?.position ?? a?.position ?? o.position, rotation: a?.rotation ?? o.rotation,
      size: a?.size ?? o.size, direction: a?.direction, bodyId: b?.bodyId, quantity: b?.quantity }
    if (b?.quantity === 'position') {
      const mass = variant.bodyFacts?.[b.bodyId]?.mass
      if (Number.isFinite(mass) && mass > 0) readouts.push({ id: `${o.id}.acceleration`, label: `${o.label} · 加速度`,
        symbol: '|a|', formula: '|a| = |ΣF| / m', value: length(body.netForce) / mass, unit: 'm/s²' })
      readouts.push({ id: `${o.id}.speed`, label: `${o.label} · 速率`, symbol: '|v|', value: length(body.velocity), unit: 'm/s' },
        { id: `${o.id}.netForce`, label: `${o.label} · 合力`, symbol: '|ΣF|', value: length(body.netForce), unit: 'N' })
    } else if (b && o.kind === 'arrow') {
      transform.vector = b.quantity === 'force' ? body.forces[b.forceId] : body[b.quantity]
      const label = o.label.split(' · ').at(-1)
      transform.symbol = b.quantity === 'velocity' ? 'v' : b.quantity === 'netForce' ? 'ΣF' :
        ({ '支持力':'N', '重力':'mg', '摩擦力':'f', '洛伦兹力':'Fᴮ', '电场力':'Fᴱ', '外力':'F' }[label] ?? label)
      readouts.push({ id: o.id, label: o.label, symbol: transform.symbol, value: length(transform.vector), unit: b.quantity === 'velocity' ? 'm/s' : 'N' })
    }
    return transform
  })
  let stepIndex = 0
  while (stepIndex + 1 < model.steps.length && model.steps[stepIndex + 1].at <= time) stepIndex++
  return { time, sampleTime: frame.t, stepIndex, variantId, parameters: { ...variant.values }, objects, readouts, frameIndex }
}
