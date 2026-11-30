import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { MagneticEngine } from '../../../packages/engine-magnetic/src/magnetic-engine.ts'
import { mechanicsEngine } from '../../../packages/engine-mechanics/src/mechanics-engine.ts'
import { parsePhysicsScene } from '../../../packages/physics-scene/src/index.ts'
import { decodeFrozenJson } from './declarative-webgl.ts'

export const RENDERER = 'physicsos-visual-lesson:1',
  ENGINE = 'physicsos-visual-composition:1'
export const WORKER = 'physicsos-visual-validation:1',
  PROFILE = 'composable-lesson-webgl-v1'
export const sha = (v: Uint8Array | string): string => createHash('sha256').update(v).digest('hex')
export const rejected = (status = 422): Error =>
  Object.assign(new Error('visual lesson validation rejected'), { status })
const shaRe = /^[a-f0-9]{64}$/
const opaque = /^[A-Za-z0-9_-][A-Za-z0-9._:-]{0,189}$/
type Dict = Record<string, unknown>
export const obj = (v: unknown): v is Dict =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x)
const localId = (x: unknown): x is string =>
  typeof x === 'string' &&
  /^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/.test(x) &&
  !['constructor', 'prototype', '__proto__'].includes(x)
const must: (v: unknown) => asserts v = (v) => {
  if (!v) throw rejected()
}
type V = [number, number, number]
const vec = (v: unknown): v is V => Array.isArray(v) && v.length === 3 && v.every(finite)
const zero = (): V => [0, 0, 0]
const add = (a: V, b: V): V => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const sub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const scale = (a: V, k: number): V => [a[0] * k, a[1] * k, a[2] * k]
const cross = (a: V, b: V): V => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
]
const dot = (a: V, b: V): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const mag = (a: V): number => Math.hypot(...a)
const agrees = (a: V, b: V, scaleOfTerms = 0): void => {
  must(vec(a) && vec(b) && mag(sub(a, b)) <= 2e-7 * Math.max(mag(a), mag(b), scaleOfTerms, 1e-35))
}

interface Parameter {
  id: string
  values: number[]
  default: number
  unit: string
}
interface State {
  position: V
  velocity: V
  forces: Record<string, V>
  netForce: V
}
export interface Frame {
  t: number
  bodies: Record<string, State>
}
export interface Variant {
  id: string
  values: Record<string, number>
  frames: Frame[]
  bodyFacts: Record<string, { mass: number; charge: number }>
}
export interface Lesson {
  schemaVersion: number
  sceneId: string
  revision: number
  durationSeconds: number
  parameters: Parameter[]
  objects: Dict[]
  frameBindings: {
    objectId: string
    bodyId: string
    quantity: 'position' | 'force' | 'trajectory' | 'velocity' | 'netForce'
    forceId?: string
  }[]
  engine: { buildId: string; variants: Variant[] }
}
export interface Frozen {
  expected: Dict
  author: Dict
  lesson: Lesson
  programs: Dict[]
}

export function parseVisualLesson(value: unknown): Frozen {
  if (!obj(value) || !obj(value.expected) || Object.keys(value).length !== 6) throw rejected(400)
  const e = value.expected
  const hashKeys = [
    'ownerSha256',
    'sceneSha256',
    'definitionSha256',
    'framesSha256',
    'projectionsSha256',
    'computeSha256',
    'rendererAssetsSha256',
  ]
  if (
    Object.keys(e).length !== hashKeys.length + 11 ||
    !hashKeys.every((k) => typeof e[k] === 'string' && shaRe.test(e[k])) ||
    !['jobId', 'attemptId', 'sceneId'].every(
      (k) => typeof e[k] === 'string' && opaque.test(e[k]),
    ) ||
    !Number.isSafeInteger(e.leaseEpoch) ||
    Number(e.leaseEpoch) < 1 ||
    e.revision !== e.leaseEpoch ||
    e.sceneRevision !== e.revision ||
    e.rendererBuildId !== RENDERER ||
    e.engineBuildId !== ENGINE ||
    e.workerBuildId !== WORKER ||
    e.validationProfile !== PROFILE ||
    typeof e.nonce !== 'string' ||
    !/^[0-9a-f]{32}$/.test(e.nonce)
  )
    throw rejected(400)
  const source = decodeFrozenJson(value.sceneBase64, 32_768),
    definition = decodeFrozenJson(value.definitionBase64, 2_000_000)
  const projections = decodeFrozenJson(value.projectionsBase64, 256_000)
  const d = definition.value,
    a = source.value
  const offset = value.engineOffset,
    length = value.engineLength
  if (
    sha(source.bytes) !== e.sceneSha256 ||
    sha(definition.bytes) !== e.definitionSha256 ||
    sha(projections.bytes) !== e.projectionsSha256 ||
    !finite(offset) ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !finite(length) ||
    !Number.isSafeInteger(length) ||
    length < 2 ||
    offset + length > definition.bytes.length ||
    !obj(d.engine)
  )
    throw rejected(400)
  // Hash the original UTF-8 bytes, not a JS reserialization of Python floating-point literals.
  const engineBytes = definition.bytes.subarray(offset, offset + length)
  if (
    sha(engineBytes) !== e.framesSha256 ||
    !isDeepStrictEqual(JSON.parse(engineBytes.toString('utf8')), d.engine)
  )
    throw rejected(400)
  if (
    a.schemaVersion !== 1 ||
    d.schemaVersion !== 1 ||
    d.sceneId !== e.sceneId ||
    d.revision !== e.revision ||
    d.engine.buildId !== ENGINE ||
    !isDeepStrictEqual(d.units, {
      position: 'm',
      velocity: 'm/s',
      force: 'N',
      time: 's',
      mass: 'kg',
      charge: 'C',
    }) ||
    !['title', 'mode', 'durationSeconds', 'steps', 'parameters'].every((k) =>
      isDeepStrictEqual(a[k], d[k]),
    ) ||
    !finite(d.durationSeconds) ||
    d.durationSeconds <= 0 ||
    d.durationSeconds > 120 ||
    !Array.isArray(d.parameters) ||
    d.parameters.length < 1 ||
    d.parameters.length > 3 ||
    !Array.isArray(d.engine.variants) ||
    d.engine.variants.length < 2 ||
    d.engine.variants.length > 12 ||
    !Array.isArray(d.frameBindings) ||
    d.frameBindings.length > 96 ||
    !Array.isArray(d.objects) ||
    d.objects.length > 96 ||
    !Array.isArray(a.bodies) ||
    a.bodies.length < 1 ||
    a.bodies.length > 5 ||
    !Array.isArray(a.interactions) ||
    a.interactions.length > 16 ||
    !Array.isArray(projections.value.programs) ||
    projections.value.programs.length > 24 ||
    projections.value.programs.length !== a.bodies.length * d.engine.variants.length
  )
    throw rejected(400)
  return {
    expected: e,
    author: a,
    lesson: d as unknown as Lesson,
    programs: projections.value.programs as Dict[],
  }
}

const magnetic = new MagneticEngine()
function nativePart(value: unknown, work: Dict, lesson: Lesson) {
  must(obj(value) && obj(value.scene) && Array.isArray(value.axes) && value.axes.length === 2)
  const [x, y] = value.axes
  must(
    vec(x) &&
      vec(y) &&
      Math.abs(mag(x) - 1) < 1e-9 &&
      Math.abs(mag(y) - 1) < 1e-9 &&
      Math.abs(dot(x, y)) < 1e-9,
  )
  const parsed = parsePhysicsScene(value.scene)
  must(parsed.ok)
  const scene = parsed.value,
    engine =
      value.engineId === 'engine-mechanics'
        ? mechanicsEngine
        : value.engineId === 'engine-magnetic'
          ? magnetic
          : null
  must(
    engine !== null &&
      engine.engineVersion === '1.0.0' &&
      scene.revision === lesson.revision &&
      engine.canHandle(scene).supported &&
      String(scene.id).startsWith(
        `${lesson.sceneId}-${String(work.variantId)}-${String(work.bodyId)}-`,
      ) &&
      (scene.bodies[0] ?? scene.particles[0])?.mass?.value === work.mass,
  )
  function lift(v: { x: number; y: number; z: number } | undefined): V {
    must(v && finite(v.x) && finite(v.y) && v.z === 0)
    return add(scale(x as V, v.x), scale(y as V, v.y))
  }
  return (t: number) => {
    const state = engine.stateAt(scene, { value: t, unit: 's', dimension: 'time' }),
      b = state.objects[0]
    must(
      b !== undefined &&
        state.time.unit === 's' &&
        state.time.value === t &&
        state.objects.length === 1 &&
        b.id === work.bodyId &&
        b.position?.unit === 'm' &&
        b.velocity?.unit === 'm/s' &&
        b.acceleration?.unit === 'm/s^2',
    )
    return {
      p: lift(b.position.vector),
      v: lift(b.velocity.vector),
      a: lift(b.acceleration.vector),
    }
  }
}

// Independent force audit uses the authored quantities, never the Python compiler's projected acceleration.
function lawAudit(author: Dict, lesson: Lesson, variant: Variant, bodyId: string) {
  const b = (author.bodies as Dict[]).find((i) => i.id === bodyId)
  must(b && localId(b.id))
  const scalar = (value: unknown, unit: string): number => {
    if (finite(value)) return value
    must(
      obj(value) &&
        localId(value.param) &&
        lesson.parameters.some((p) => p.id === value.param && p.unit === unit),
    )
    const n = variant.values[value.param]
    must(finite(n))
    return n
  }
  const vector = (value: unknown, unit: string): V => {
    must(Array.isArray(value) && value.length === 3)
    return value.map((v) => scalar(v, unit)) as V
  }
  const mass = scalar(b.mass, 'kg'),
    charge = scalar(b.charge ?? 0, 'C'),
    origin = vector(b.position, 'm')
  const forces: Record<string, V> = Object.create(null) as Record<string, V>
  const laws = (author.interactions as Dict[]).filter((i) => i.body === bodyId)
  let field: { id: string; B: V } | undefined,
    ramp: { id: string; mu: number; along: V; normal: V; g: number } | undefined
  let initial = vector(b.velocity, 'm/s')
  for (const law of laws) {
    must(localId(law.id))
    if (law.kind === 'gravity') forces[law.id] = [0, -mass * scalar(law.g, 'm/s^2'), 0]
    else if (law.kind === 'force') forces[law.id] = vector(law.vector, 'N')
    else if (law.kind === 'electric') forces[law.id] = scale(vector(law.field, 'N/C'), charge)
    else if (law.kind === 'magnetic') field = { id: law.id, B: vector(law.field, 'T') }
    else if (law.kind === 'incline') {
      const theta = (scalar(law.angle, 'deg') * Math.PI) / 180,
        gravity = laws.find((l) => l.kind === 'gravity')
      must(gravity && laws.length === 2)
      ramp = {
        id: law.id,
        mu: scalar(law.friction, '1'),
        along: [Math.cos(theta), -Math.sin(theta), 0],
        normal: [Math.sin(theta), Math.cos(theta), 0],
        g: scalar(gravity.g, 'm/s^2'),
      }
      initial = scale(ramp.along, scalar(law.speed ?? 0, 'm/s'))
    } else throw rejected()
  }
  return {
    origin,
    initial,
    mass,
    charge,
    check: (state: State): number => {
      const expected = { ...forces }
      if (field) expected[field.id] = scale(cross(state.velocity, field.B), charge)
      if (ramp) {
        const support = mass * ramp.g * ramp.normal[1],
          tangentWeight = -mass * ramp.g * ramp.along[1],
          v = dot(state.velocity, ramp.along)
        const friction =
          Math.abs(v) > 1e-10
            ? -Math.sign(v) * ramp.mu * support
            : -Math.min(tangentWeight, ramp.mu * support)
        expected[ramp.id + ':normal'] = scale(ramp.normal, support)
        expected[ramp.id + ':friction'] = scale(ramp.along, friction)
      }
      must(Object.keys(expected).length === Object.keys(state.forces).length)
      let net = zero(),
        budget = 0
      for (const [id, f] of Object.entries(expected)) {
        const actual = state.forces[id]
        must(actual)
        agrees(actual, f)
        net = add(net, f)
        budget += mag(f)
      }
      agrees(state.netForce, net, budget)
      return budget
    },
  }
}

export function verifyVisualFrames(frozen: Frozen): number {
  const { lesson, author, programs } = frozen,
    seen = new Set<string>()
  let count = 0
  for (const v of lesson.engine.variants) {
    must(
      obj(v) &&
        localId(v.id) &&
        obj(v.values) &&
        obj(v.bodyFacts) &&
        Array.isArray(v.frames) &&
        v.frames.length >= 3 &&
        v.frames.length <= 193,
    )
    const frames = v.frames,
      first = frames[0],
      last = frames.at(-1)
    must(
      first?.t === 0 &&
        last?.t === lesson.durationSeconds &&
        frames.every((f, i) => finite(f.t) && (!i || f.t > frames[i - 1]!.t)),
    )
    for (const source of author.bodies as Dict[]) {
      const body = source.id
      must(localId(body))
      const initialBody = first.bodies[body]
      must(initialBody && obj(initialBody.forces))
      const bound = lesson.frameBindings.filter((binding) => binding.bodyId === body)
      const channels = [
        'position',
        'velocity',
        'netForce',
        'trajectory',
        ...Object.keys(initialBody.forces).map((key) => 'force:' + key),
      ]
      for (const channel of channels)
        must(
          bound.some(
            (binding) =>
              (binding.quantity === 'force' ? 'force:' + binding.forceId : binding.quantity) ===
                channel &&
              lesson.objects.some(
                (o) =>
                  o.id === binding.objectId &&
                  (channel !== 'position' || (o.role === 'body' && o.kind === source.shape)),
              ),
          ),
        )
      const p = programs.find((w) => obj(w) && w.variantId === v.id && w.bodyId === body),
        key = `${v.id}:${body}`
      must(
        p &&
          vec(p.origin) &&
          finite(p.mass) &&
          p.mass > 0 &&
          !seen.has(key) &&
          Array.isArray(p.parts) &&
          p.parts.length >= 1 &&
          p.parts.length <= 2,
      )
      seen.add(key)
      const parts = p.parts.map((i) => nativePart(i, p, lesson)),
        law = lawAudit(author, lesson, v, body)
      must(
        law.mass === p.mass &&
          v.bodyFacts[body]?.mass === law.mass &&
          v.bodyFacts[body]?.charge === law.charge,
      )
      agrees(p.origin, law.origin)
      for (const [i, f] of frames.entries()) {
        const b = f.bodies[body]
        must(b && vec(b.position) && vec(b.velocity) && vec(b.netForce) && obj(b.forces))
        let pos: V = p.origin,
          vel = zero(),
          accel = zero(),
          pScale = mag(pos),
          vScale = 0
        for (const part of parts) {
          const native = part(f.t)
          pos = add(pos, native.p)
          vel = add(vel, native.v)
          accel = add(accel, native.a)
          pScale += mag(native.p)
          vScale += mag(native.v)
        }
        if (!i) {
          agrees(b.position, law.origin)
          agrees(b.velocity, law.initial, vScale)
        }
        const forceScale = law.check(b)
        agrees(b.position, pos, pScale)
        agrees(b.velocity, vel, vScale)
        agrees(b.netForce, scale(accel, law.mass), forceScale)
        count++
      }
    }
  }
  must(seen.size === programs.length && count > 0)
  return count
}
