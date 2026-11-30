// Compiled lessons are immutable in both the player and the validator. No author
// fields, labels, parameter descriptions, or readouts cross this boundary.
const prepared = new WeakMap()
const reserved = new Set(['constructor', 'prototype', '__proto__'])
const kindsByRole = new Map([
  ['body', ['box', 'sphere', 'cylinder']],
  ['apparatus', ['box', 'sphere', 'cylinder', 'plane']],
  ['field', ['field']],
  ['force', ['arrow']],
  ['velocity', ['arrow']],
  ['trajectory', ['trajectory']],
])
const rolesByQuantity = new Map([
  ['position', 'body'], ['force', 'force'], ['netForce', 'force'],
  ['velocity', 'velocity'], ['trajectory', 'trajectory'],
])
const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const list = (value, min, max) => Array.isArray(value) && value.length >= min && value.length <= max
const own = (value, key) => record(value) && Object.hasOwn(value, key) ? value[key] : undefined
const id = (value) => typeof value === 'string' && value.length <= 128 && !/[^A-Za-z0-9_:-]/.test(value)
  && /^[A-Za-z][A-Za-z0-9_-]{0,39}(?::[A-Za-z][A-Za-z0-9_-]{0,39}){0,3}$/.test(value)
  && !value.split(':').some((part) => reserved.has(part))
const number = (value, limit = 1e30) => Number.isFinite(value) && Math.abs(value) <= limit
const vec = (value) => list(value, 3, 3) && number(value[0]) && number(value[1]) && number(value[2])
const size = (value) => vec(value) && value[0] > 0 && value[1] > 0 && value[2] > 0
function need(ok) {
  if (!ok) throw new TypeError('invalid visual code frame input')
}

function prepare(lesson) {
  need(record(lesson) && lesson.schemaVersion === 1)
  if (prepared.has(lesson)) return prepared.get(lesson)
  const { durationSeconds: duration, objects, frameBindings, engine } = lesson
  need(number(duration, 120) && duration > 0 && list(objects, 1, 96) && list(frameBindings, 1, 96)
    && engine?.buildId === 'physicsos-visual-composition:1' && list(engine.variants, 1, 12))
  const objectsById = new Map()
  for (const object of objects) {
    need(record(object) && id(object.id) && !objectsById.has(object.id)
      && kindsByRole.get(object.role)?.includes(object.kind)
      && vec(object.position) && vec(object.rotation) && size(object.size))
    objectsById.set(object.id, object)
  }
  const bindings = new Map()
  for (const binding of frameBindings) {
    const object = objectsById.get(binding?.objectId)
    need(object && !bindings.has(object.id) && id(binding.bodyId) && !binding.bodyId.includes(':')
      && rolesByQuantity.get(binding.quantity) === object.role
      && (binding.quantity !== 'force' || id(binding.forceId)))
    bindings.set(object.id, binding)
  }
  const bodyIds = new Set(objects.filter((object) => object.role === 'body').map((object) => bindings.get(object.id)?.bodyId))
  need(bodyIds.size >= 1 && bodyIds.size <= 5 && !bodyIds.has(undefined)
    && [...bindings.values()].every((binding) => bodyIds.has(binding.bodyId))
    && objects.every((object) => object.role === 'apparatus' || object.role === 'field' || bindings.has(object.id)))
  const requestedForces = [...bindings.values()].filter((binding) => binding.quantity === 'force')
  const variants = new Map()
  const sharedGrid = engine.variants[0]?.frames
  for (const variant of engine.variants) {
    need(record(variant) && id(variant.id) && !variant.id.includes(':') && !variants.has(variant.id)
      && list(variant.frames, 2, 193) && variant.frames.length === sharedGrid?.length
      && (variant.apparatus === undefined || record(variant.apparatus)))
    for (const [objectId, pose] of Object.entries(variant.apparatus ?? {})) {
      need(objectsById.has(objectId) && record(pose) && (pose.position === undefined || vec(pose.position))
        && (pose.rotation === undefined || vec(pose.rotation)) && (pose.size === undefined || size(pose.size))
        && (pose.direction === undefined || vec(pose.direction)))
    }
    let previous = -1
    for (let i = 0; i < variant.frames.length; i++) {
      const sample = variant.frames[i]
      need(record(sample) && number(sample.t, duration) && sample.t >= 0 && sample.t > previous
        && sample.t === sharedGrid[i].t && record(sample.bodies))
      if (i === 0) need(sample.t === 0)
      previous = sample.t
      for (const bodyId of bodyIds) {
        const body = own(sample.bodies, bodyId)
        need(record(body) && vec(body.position) && vec(body.velocity) && vec(body.netForce) && record(body.forces))
      }
      for (const { bodyId, forceId } of requestedForces) need(vec(own(sample.bodies[bodyId].forces, forceId)))
    }
    need(previous === duration)
    variants.set(variant.id, variant)
  }
  need(variants.has('default'))
  const trailBody = frameBindings.find((binding) => binding.quantity === 'trajectory')?.bodyId
  const model = { duration, objects, bindings, variants, trailBody, sharedGrid }
  prepared.set(lesson, model)
  return model
}

function predecessor(frames, cursor) {
  let lo = 0, hi = frames.length
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1
    if (frames[mid].t <= cursor) lo = mid
    else hi = mid
  }
  return lo
}

/**
 * Project one or two authorized variants at the same preceding engine sample.
 * @param {unknown} lesson
 * @param {number} time
 * @param {readonly string[]} variantIds
 * @param {{width: number, height: number, view?: 'scene'|'forces', orbit?: readonly [number, number]}} settings
 * @returns {unknown}
 */
export function makeVisualCodeFrame(lesson, time, variantIds, settings) {
  const { duration, objects, bindings, variants, trailBody, sharedGrid } = prepare(lesson)
  need(Number.isFinite(time) && list(variantIds, 1, 2) && record(settings))
  const { width, height, view = 'scene', orbit = [0, 0] } = settings
  need(Number.isInteger(width) && width >= 1 && width <= 1600
    && Number.isInteger(height) && height >= 1 && height <= 1200
    && (view === 'scene' || view === 'forces') && list(orbit, 2, 2)
    && number(orbit[0], Math.PI) && number(orbit[1], Math.PI / 2))
  const index = predecessor(sharedGrid, Math.max(0, Math.min(time, duration)))
  const panels = []
  for (const variantId of variantIds) {
    const variant = variants.get(variantId)
    need(variant)
    const { bodies } = variant.frames[index]
    const panel = { objects: objects.map((o) => {
      const binding = bindings.get(o.id)
      const body = binding ? bodies[binding.bodyId] : undefined
      const pose = own(variant.apparatus, o.id)
      const object = {
        id: o.id, kind: o.kind, role: o.role,
        position: [...(body?.position ?? pose?.position ?? o.position)],
        rotation: [...(pose?.rotation ?? o.rotation)],
        size: [...(pose?.size ?? o.size)],
      }
      if (o.kind === 'arrow') {
        const vector = binding.quantity === 'force' ? body.forces[binding.forceId] : body[binding.quantity]
        object.vector = [...vector]
      }
      if (pose?.direction !== undefined) object.direction = [...pose.direction]
      return object
    }) }
    if (trailBody) {
      const length = Math.min(index + 1, 64)
      panel.trail = Array.from({ length }, (_, i) => {
        const sample = length === 1 ? 0 : Math.floor(i * index / (length - 1))
        return [...variant.frames[sample].bodies[trailBody].position]
      })
    }
    panels.push(panel)
  }
  return { width, height, time: sharedGrid[index].t, duration, view, orbit: [...orbit], panels }
}
