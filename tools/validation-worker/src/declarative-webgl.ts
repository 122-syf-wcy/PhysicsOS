import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { chromium, type Browser } from 'playwright-core'
import { MAGNETIC_VALIDATION_PROFILE } from '../../../packages/shared/src/validation-profile.ts'
import { parsePhysicsScene } from '../../../packages/physics-scene/src/index.ts'
import { PlannerError, planScene } from './planner.ts'
import type { FrameSource } from './frame-plan.ts'
import type { QuestionCodeValidationProfile } from '../../../packages/shared/src/validation-profile.ts'

export const DECLARATIVE_RENDERER_BUILD_ID = 'physicsos-three-webgl:0.180.0-declarative.1'
export const DECLARATIVE_ENGINE_BUILD_ID = 'engine-magnetic:1.0.0'
export const DECLARATIVE_WORKER_BUILD_ID = 'physicsos-validation-worker:declarative.1'
export const DECLARATIVE_VALIDATION_PROFILE = 'magnetic-circular-three-webgl-v1'
export const DECLARATIVE_RENDERER_MODULE_PATH = './declarative-magnetic-renderer.mjs'

const MAX_SCENE_BYTES = 96_000
const MAX_DEFINITION_BYTES = 24_000
const TRUSTED_THREE_MODULE_SHA256 = 'c8211c69345d2e9949dc7a8ac969380497aa0600a5a8ac6a459c8cd02dd9cb8a'
const TRUSTED_THREE_CORE_SHA256 = 'eb077d2417f61d3e6d9264c317cabc4ea35769ed6b0ab533067292a550784c20'
const TRUSTED_RENDERER_MODULE_SHA256 = 'c329aab1a7cdaa2f262b60655bae0afaf1353b94a7fe1297913d328da0ff090e'
const CANVAS_WIDTH = 1024
const CANVAS_HEIGHT = 576
const PROJECTION_MARGIN = 1.25
const CHECK_NAMES = [
  'resource-binding',
  'definition-binding',
  'verified-engine-frames',
  'webgl2-surface',
  'quarter-period-paint',
  'v0-edit-paint',
] as const

export type DeclarativeCheckName = typeof CHECK_NAMES[number]
type JsonObject = Record<string, unknown>
type RuntimeFactory = (scene: JsonObject) => FrameSource | null
export type DeclarativeRuntimeFor = (scene: JsonObject) => Promise<RuntimeFactory | null>
export interface DeclarativeFramePlan {
  readonly validationProfile?: QuestionCodeValidationProfile
  readonly frames: readonly { readonly frameId: string; readonly snapshot: Record<string, unknown> }[]
  readonly changedFrame?: { readonly frameId: string; readonly snapshot: Record<string, unknown> }
  readonly parameter?: { readonly id: string; readonly from: number; readonly to: number }
  readonly notes: readonly string[]
}
export type DeclarativePlanner = (scene: JsonObject, experimentId: string) => DeclarativeFramePlan

export interface DeclarativeExpected {
  readonly runId: string
  readonly attemptId: string
  readonly leaseEpoch: number
  readonly ownerId: string
  readonly sceneId: string
  readonly sceneRevision: number
  readonly sceneSha256: string
  readonly definitionSha256: string
  readonly rendererBuildId: string
  readonly engineBuildId: string
  readonly workerBuildId: string
  readonly validationProfile: string
}

export interface DeclarativeReport extends DeclarativeExpected {
  readonly schemaVersion: 1
  readonly checks: readonly {
    readonly name: DeclarativeCheckName
    readonly passed: boolean
    readonly evidenceSha256: string
    readonly detailCode?: string
  }[]
}

export interface DeclarativePayload {
  readonly sceneBase64: string
  readonly definitionBase64: string
  readonly expected: DeclarativeExpected
}

export interface DeclarativeFrameSample {
  readonly frameId: string
  readonly time: number
  readonly revision: number
  readonly id: string
  readonly x: number
  readonly y: number
  readonly radius: number
  readonly width: number
  readonly height: number
}

interface PixelReading {
  readonly paintHash: string
  readonly bindingId: string
  readonly time: number
  readonly revision: number
  readonly paintedPixels: number
  readonly centerPixels: number
  readonly expectedX: number
  readonly expectedY: number
  readonly observedX: number
  readonly observedY: number
  readonly centerError: number
  readonly drawCalls: number
  readonly triangles: number
}

export interface WebglEvidence {
  readonly webgl2: boolean
  readonly surface: boolean
  readonly quarterPeriodPaint: boolean
  readonly v0EditPaint: boolean
  readonly browserEvidence: JsonObject
}

export interface TrustedThreeAssets {
  readonly version: '0.180.0'
  readonly threeModule: Buffer
  readonly threeCore: Buffer
  readonly rendererModule: Buffer
  readonly threeModuleSha256: string
  readonly threeCoreSha256: string
  readonly rendererModuleSha256: string
}

const isObject = (value: unknown): value is JsonObject => typeof value === 'object' && value !== null && !Array.isArray(value)
const sha256 = (bytes: Uint8Array | string): string => createHash('sha256').update(bytes).digest('hex')
const digestPattern = /^[0-9a-f]{64}$/
const opaqueIdPattern = /^[A-Za-z0-9_][A-Za-z0-9._:-]{0,199}$/
const close = (left: number, right: number, tolerance = 1e-8): boolean =>
  Number.isFinite(left) && Number.isFinite(right) && Math.abs(left - right) <= tolerance
const serviceUnavailable = (): Error & { status: number } => Object.assign(new Error('declarative validation resources unavailable'), { status: 503 })

const exactKeys = (value: JsonObject, required: readonly string[], optional: readonly string[] = []): boolean => {
  const allowed = new Set([...required, ...optional])
  return required.every(key => Object.hasOwn(value, key)) && Object.keys(value).every(key => allowed.has(key))
}

/** Reject duplicate object keys before JSON.parse can silently collapse them. */
function assertUniqueJsonKeys(text: string): void {
  let offset = 0
  const skipWhitespace = (): void => { while (/[ \u0009\u000a\u000d]/.test(text[offset] ?? '')) offset++ }
  const readString = (): string => {
    const start = offset
    if (text[offset] !== '"') throw new Error('invalid frozen JSON')
    offset++
    while (offset < text.length) {
      const character = text[offset++]!
      if (character === '"') {
        const value: unknown = JSON.parse(text.slice(start, offset))
        if (typeof value !== 'string') throw new Error('invalid frozen JSON')
        return value
      }
      if (character === '\\') offset++
      else if (character.charCodeAt(0) < 0x20) throw new Error('invalid frozen JSON')
    }
    throw new Error('invalid frozen JSON')
  }
  const readValue = (depth: number): void => {
    if (depth > 64) throw new Error('frozen JSON is too deep')
    skipWhitespace()
    const character = text[offset]
    if (character === '{') {
      offset++
      skipWhitespace()
      const keys = new Set<string>()
      if (text[offset] === '}') { offset++; return }
      for (;;) {
        skipWhitespace()
        const key = readString()
        if (keys.has(key)) throw new Error('duplicate frozen JSON key')
        keys.add(key)
        skipWhitespace()
        if (text[offset++] !== ':') throw new Error('invalid frozen JSON')
        readValue(depth + 1)
        skipWhitespace()
        const separator = text[offset++]
        if (separator === '}') return
        if (separator !== ',') throw new Error('invalid frozen JSON')
      }
    }
    if (character === '[') {
      offset++
      skipWhitespace()
      if (text[offset] === ']') { offset++; return }
      for (;;) {
        readValue(depth + 1)
        skipWhitespace()
        const separator = text[offset++]
        if (separator === ']') return
        if (separator !== ',') throw new Error('invalid frozen JSON')
      }
    }
    if (character === '"') { readString(); return }
    const rest = text.slice(offset)
    const literal = /^(?:true|false|null)/.exec(rest)?.[0]
    if (literal !== undefined) { offset += literal.length; return }
    const number = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(rest)?.[0]
    if (number !== undefined) { offset += number.length; return }
    throw new Error('invalid frozen JSON')
  }
  readValue(0)
  skipWhitespace()
  if (offset !== text.length) throw new Error('invalid frozen JSON')
}

export function decodeFrozenJson(value: unknown, maxBytes: number): { readonly bytes: Buffer; readonly value: JsonObject } {
  if (typeof value !== 'string' || value.length === 0 || value.length > Math.ceil(maxBytes / 3) * 4 + 4
    || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) {
    throw Object.assign(new Error('invalid frozen JSON encoding'), { status: 400 })
  }
  const bytes = Buffer.from(value, 'base64')
  if (bytes.length === 0 || bytes.length > maxBytes || bytes.toString('base64') !== value) {
    throw Object.assign(new Error('invalid frozen JSON encoding'), { status: 400 })
  }
  const text = bytes.toString('utf8')
  if (!Buffer.from(text, 'utf8').equals(bytes)) throw Object.assign(new Error('invalid UTF-8'), { status: 400 })
  try {
    assertUniqueJsonKeys(text)
    const parsed: unknown = JSON.parse(text)
    if (!isObject(parsed)) throw new Error('frozen JSON must be an object')
    return { bytes, value: parsed }
  } catch {
    throw Object.assign(new Error('invalid frozen JSON'), { status: 400 })
  }
}

function parseExpected(value: unknown): DeclarativeExpected {
  if (!isObject(value) || !exactKeys(value, [
    'runId', 'attemptId', 'leaseEpoch', 'ownerId', 'sceneId', 'sceneRevision', 'sceneSha256',
    'definitionSha256', 'rendererBuildId', 'engineBuildId', 'workerBuildId', 'validationProfile',
  ])) throw Object.assign(new Error('invalid expected identity'), { status: 400 })
  for (const key of ['runId', 'attemptId', 'ownerId', 'sceneId', 'rendererBuildId', 'engineBuildId', 'workerBuildId', 'validationProfile']) {
    if (typeof value[key] !== 'string' || !opaqueIdPattern.test(value[key] as string)) {
      throw Object.assign(new Error('invalid expected identity'), { status: 400 })
    }
  }
  if (!Number.isSafeInteger(value.leaseEpoch) || Number(value.leaseEpoch) < 1
    || !Number.isSafeInteger(value.sceneRevision) || Number(value.sceneRevision) < 0
    || typeof value.sceneSha256 !== 'string' || !digestPattern.test(value.sceneSha256)
    || typeof value.definitionSha256 !== 'string' || !digestPattern.test(value.definitionSha256)) {
    throw Object.assign(new Error('invalid expected identity'), { status: 400 })
  }
  return value as unknown as DeclarativeExpected
}

export function parseDeclarativePayload(value: unknown): {
  readonly payload: DeclarativePayload
  readonly sceneBytes: Buffer
  readonly scene: JsonObject
  readonly definitionBytes: Buffer
  readonly definition: JsonObject
} {
  if (!isObject(value) || !exactKeys(value, ['sceneBase64', 'definitionBase64', 'expected'])) {
    throw Object.assign(new Error('invalid declarative request'), { status: 400 })
  }
  const expected = parseExpected(value.expected)
  const scene = decodeFrozenJson(value.sceneBase64, MAX_SCENE_BYTES)
  const definition = decodeFrozenJson(value.definitionBase64, MAX_DEFINITION_BYTES)
  return {
    payload: { sceneBase64: value.sceneBase64 as string, definitionBase64: value.definitionBase64 as string, expected },
    sceneBytes: scene.bytes,
    scene: scene.value,
    definitionBytes: definition.bytes,
    definition: definition.value,
  }
}

/** Resolve only the pinned npm package and exact checked-in player module. */
let trustedThreeAssetsPromise: Promise<TrustedThreeAssets> | undefined
export function loadTrustedThreeAssets(): Promise<TrustedThreeAssets> {
  trustedThreeAssetsPromise ??= (async () => {
    try {
      const require = createRequire(import.meta.url)
      const entry = require.resolve('three')
      const buildDirectory = dirname(entry)
      const packagePath = join(buildDirectory, '..', 'package.json')
      const packageData: unknown = JSON.parse(await readFile(packagePath, 'utf8'))
      if (!isObject(packageData) || packageData.version !== '0.180.0'
        || !entry.endsWith('/build/three.cjs')) throw new Error('trusted Three version/path mismatch')
      const [threeModule, threeCore, rendererModule] = await Promise.all([
        readFile(join(buildDirectory, 'three.module.js')),
        readFile(join(buildDirectory, 'three.core.js')),
        readFile(new URL(DECLARATIVE_RENDERER_MODULE_PATH, import.meta.url)),
      ])
      const rendererSource = rendererModule.toString('utf8')
      const threeModuleSha256 = sha256(threeModule), threeCoreSha256 = sha256(threeCore), rendererModuleSha256 = sha256(rendererModule)
      if (!rendererSource.includes(`export const DECLARATIVE_RENDERER_BUILD_ID = '${DECLARATIVE_RENDERER_BUILD_ID}'`)
        || !rendererSource.includes('export function createMagneticRenderer')
        || threeModuleSha256 !== TRUSTED_THREE_MODULE_SHA256 || threeCoreSha256 !== TRUSTED_THREE_CORE_SHA256
        || rendererModuleSha256 !== TRUSTED_RENDERER_MODULE_SHA256) throw new Error('trusted renderer source mismatch')
      return {
        version: '0.180.0', threeModule, threeCore, rendererModule,
        threeModuleSha256, threeCoreSha256, rendererModuleSha256,
      }
    } catch {
      trustedThreeAssetsPromise = undefined
      throw serviceUnavailable()
    }
  })()
  return trustedThreeAssetsPromise
}

const verifyDefinitionShape = (definition: JsonObject): boolean => {
  if (!exactKeys(definition, [
    'schemaVersion', 'domain', 'templateId', 'sceneId', 'sceneRevision', 'sceneSha256', 'renderer', 'units',
    'coordinateSystem', 'primitives', 'controls', 'cameraPreset',
  ]) || definition.schemaVersion !== 1 || definition.domain !== 'magnetic' || definition.templateId !== 'magnetic-circular'
    || definition.renderer !== 'three-webgl' || definition.units !== 'scene-units'
    || definition.coordinateSystem !== 'right-handed-y-up' || definition.cameraPreset !== 'front'
    || !Array.isArray(definition.primitives) || definition.primitives.length !== 1
    || !Array.isArray(definition.controls) || definition.controls.length !== 1 || definition.controls[0] !== 'v0') return false
  const primitive = definition.primitives[0]
  if (!isObject(primitive) || !exactKeys(primitive, [
    'id', 'kind', 'semanticRole', 'dimensions', 'bindingId',
  ], ['assetSha256']) || primitive.kind !== 'sphere' || primitive.semanticRole !== 'body'
    || typeof primitive.id !== 'string' || typeof primitive.bindingId !== 'string'
    || !Array.isArray(primitive.dimensions) || primitive.dimensions.length !== 1
    || !primitive.dimensions.every(item => typeof item === 'number' && Number.isFinite(item) && item > 0)
    || (primitive.assetSha256 !== undefined && primitive.assetSha256 !== null)) return false
  return true
}

function sampleOf(frameId: string, snapshot: JsonObject): DeclarativeFrameSample | undefined {
  const clock = snapshot.clock, view = snapshot.view
  if (!isObject(clock) || !isObject(view) || !isObject(view.extent) || !Array.isArray(view.particles)
    || view.particles.length !== 1) return undefined
  const particle = view.particles[0]
  if (!isObject(particle) || typeof particle.id !== 'string' || !isObject(particle.at)) return undefined
  const { time, total } = clock
  const { x, y } = particle.at
  const { width, height } = view.extent
  const radius = particle.radius
  const revision = snapshot.revision
  if (![time, total, x, y, width, height, radius, revision].every(value => typeof value === 'number' && Number.isFinite(value))
    || Number(total) <= 0 || Number(time) < 0 || Number(time) > Number(total)
    || Number(width) <= 0 || Number(height) <= 0 || Number(radius) <= 0 || !Number.isSafeInteger(revision)) return undefined
  return {
    frameId, time: Number(time), revision: Number(revision), id: particle.id,
    x: Number(x), y: Number(y), radius: Number(radius), width: Number(width), height: Number(height),
  }
}

function validatePlan(plan: DeclarativeFramePlan | undefined, scene: JsonObject): {
  readonly samples?: readonly DeclarativeFrameSample[]
  readonly changed?: DeclarativeFrameSample
  readonly parameter?: { readonly id: string; readonly from: number; readonly to: number }
  readonly passed: boolean
} {
  if (plan === undefined || plan.validationProfile?.id !== MAGNETIC_VALIDATION_PROFILE.id || plan.frames.length !== 4
    || plan.changedFrame === undefined || plan.parameter?.id !== 'v0' || !Number.isSafeInteger(scene.revision)) return { passed: false }
  const parsed = parsePhysicsScene(scene)
  const particleId = parsed.ok ? parsed.value.particles[0]?.id : undefined
  if (!parsed.ok || typeof particleId !== 'string' || parsed.value.particles.length !== 1) return { passed: false }
  const samples = plan.frames.map(frame => sampleOf(frame.frameId, frame.snapshot))
  const changed = sampleOf(plan.changedFrame.frameId, plan.changedFrame.snapshot)
  if (samples.some(sample => sample === undefined) || changed === undefined) return { passed: false }
  const validSamples = samples as DeclarativeFrameSample[]
  const first = validSamples[0]!
  const period = (plan.frames[0]!.snapshot.clock as { total: number }).total
  if (!Number.isFinite(period) || period <= 0) return { passed: false }
  const expectedTimes = [0, period / 4, period / 2, 3 * period / 4]
  const snapshotsBound = plan.frames.every((frame, index) => {
    const snapshot = frame.snapshot, view = snapshot.view as JsonObject, particles = view.particles as JsonObject[]
    return frame.frameId === `f${index}` && snapshot.domain === 'magnetic' && snapshot.status === 'verified'
      && snapshot.sceneRevision === scene.revision && snapshot.revision === scene.revision
      && close((snapshot.clock as { time: number }).time, expectedTimes[index]!)
      && close((snapshot.clock as { total: number }).total, period)
      && particles[0]?.id === particleId
      && Array.isArray(snapshot.verification) && snapshot.verification.length > 0
      && snapshot.verification.every(item => isObject(item) && item.status === 'passed')
  })
  const parameter = plan.parameter
  const editedSnapshot = plan.changedFrame.snapshot
  const editedParticles = (editedSnapshot.view as JsonObject).particles as JsonObject[] | undefined
  const changedBound = plan.changedFrame.frameId === 'f-changed' && editedSnapshot.domain === 'magnetic'
    && editedSnapshot.status === 'verified' && editedSnapshot.sceneRevision === Number(scene.revision) + 1
    && editedSnapshot.revision === Number(scene.revision) + 1
    && close((editedSnapshot.clock as { time: number }).time, period / 4)
    && close((editedSnapshot.clock as { total: number }).total, period)
    && editedParticles?.length === 1 && editedParticles[0]?.id === particleId
    && Array.isArray(editedSnapshot.verification) && editedSnapshot.verification.length > 0
    && editedSnapshot.verification.every(item => isObject(item) && item.status === 'passed')
    && parameter !== undefined && parameter.from > 0 && close(parameter.to, parameter.from * 1.1, 1e-6)
  const constantView = validSamples.every(sample => close(sample.width, first.width) && close(sample.height, first.height)
    && close(sample.radius, first.radius)) && close(changed.width, first.width) && close(changed.height, first.height)
    && close(changed.radius, first.radius)
  const phaseMotion = validSamples.slice(1).every((sample, index) => {
    const previous = validSamples[index]!
    return Math.hypot(sample.x - previous.x, sample.y - previous.y) > 1e-4
  })
  const editMotion = Math.hypot(changed.x - validSamples[1]!.x, changed.y - validSamples[1]!.y) > 1e-4
  const passes = snapshotsBound && changedBound && constantView && phaseMotion && editMotion
  return {
    ...(passes ? { samples: validSamples, changed } : {}),
    ...(parameter === undefined ? {} : { parameter }),
    passed: passes,
  }
}

const validBuilds = (expected: DeclarativeExpected): boolean =>
  expected.rendererBuildId === DECLARATIVE_RENDERER_BUILD_ID
  && expected.engineBuildId === DECLARATIVE_ENGINE_BUILD_ID
  && expected.workerBuildId === DECLARATIVE_WORKER_BUILD_ID
  && expected.validationProfile === DECLARATIVE_VALIDATION_PROFILE

function primitiveMatches(
  definition: JsonObject,
  expected: DeclarativeExpected,
  scene: JsonObject,
  samples: readonly DeclarativeFrameSample[] | undefined,
): boolean {
  if (!verifyDefinitionShape(definition) || samples === undefined) return false
  const primitive = (definition.primitives as JsonObject[])[0]!
  const particleId = ((scene.particles as JsonObject[] | undefined)?.[0]?.id)
  const dimensions = primitive.dimensions as number[]
  return definition.sceneId === expected.sceneId && definition.sceneRevision === expected.sceneRevision
    && definition.sceneSha256 === expected.sceneSha256 && expected.sceneId === scene.id
    && expected.sceneRevision === scene.revision && primitive.id === particleId && primitive.bindingId === particleId
    && close(dimensions[0]!, samples[0]!.radius, 1e-6)
    && samples.every(sample => sample.id === particleId && close(sample.radius, dimensions[0]!, 1e-6))
}

/** Launch a separate sandboxed Chromium; legacy canvas checks keep their flags. */
export async function launchDeclarativeBrowser(): Promise<Browser> {
  try {
    return await chromium.launch({
      headless: true,
      chromiumSandbox: true,
      args: [
        '--disable-dev-shm-usage',
        '--disable-http2',
        '--enable-webgl',
        '--enable-unsafe-swiftshader',
        '--use-gl=angle',
        '--use-angle=swiftshader-webgl',
      ],
    })
  } catch {
    throw serviceUnavailable()
  }
}

const probeModule = `import * as THREE from './three.module.js';
import { createMagneticRenderer, DECLARATIVE_RENDERER_BUILD_ID } from './declarative-magnetic-renderer.mjs';
const hashPixels = pixels => { let hash = 2166136261; for (let i = 0; i < pixels.length; i += 4) { hash = Math.imul(hash ^ pixels[i], 16777619); hash = Math.imul(hash ^ pixels[i + 1], 16777619); hash = Math.imul(hash ^ pixels[i + 2], 16777619); } return (hash >>> 0).toString(16).padStart(8, '0'); };
const centerPixel = (sample, width, height) => ({ x: (0.5 + (sample.x - sample.width / 2) / (sample.width * 1.25)) * width, y: (0.5 - (sample.y - sample.height / 2) / (sample.height * 1.25)) * height });
const readPaint = (gl, sample, dimensions, width, height) => {
  gl.finish();
  const bytes = new Uint8Array(width * height * 4);
  gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
  const expected = centerPixel(sample, width, height);
  let paintedPixels = 0, centerPixels = 0, sumX = 0, sumY = 0;
  for (let topY = 0; topY < height; topY++) for (let x = 0; x < width; x++) {
    const bottomY = height - 1 - topY, offset = (bottomY * width + x) * 4;
    const red = bytes[offset], green = bytes[offset + 1], blue = bytes[offset + 2];
    if (red > 80 && red > green * 1.45 && red > blue * 1.35) {
      paintedPixels++; sumX += x + 0.5; sumY += topY + 0.5;
      if (Math.abs(x + 0.5 - expected.x) <= 2.5 && Math.abs(topY + 0.5 - expected.y) <= 2.5) centerPixels++;
    }
  }
  const observedX = paintedPixels === 0 ? null : sumX / paintedPixels;
  const observedY = paintedPixels === 0 ? null : sumY / paintedPixels;
  const centerError = observedX === null ? null : Math.hypot(observedX - expected.x, observedY - expected.y);
  const renderer = window.__magneticRenderer;
  return { paintHash: hashPixels(bytes), paintedPixels, centerPixels, expectedX: expected.x, expectedY: expected.y,
    observedX, observedY, centerError, drawCalls: renderer.renderer.info.render.calls, triangles: renderer.renderer.info.render.triangles };
};
window.__runDeclarativeWebglProbe = input => {
  try {
    const canvas = document.querySelector('#surface');
    const instance = createMagneticRenderer(THREE, canvas, { primitive: input.primitive, extent: input.extent, width: input.width, height: input.height });
    window.__magneticRenderer = instance;
    const gl = instance.renderer.getContext();
    const version = String(gl.getParameter(gl.VERSION));
    const webgl2 = instance.renderer.capabilities.isWebGL2 && gl instanceof WebGL2RenderingContext && version.includes('WebGL 2.0');
    const rect = canvas.getBoundingClientRect();
    const surface = webgl2 && rect.width === input.width && rect.height === input.height
      && canvas.width === input.width && canvas.height === input.height
      && gl.drawingBufferWidth === input.width && gl.drawingBufferHeight === input.height && !gl.isContextLost();
    const phases = input.samples.map(sample => {
      const binding = instance.renderParticle(sample);
      const paint = readPaint(gl, sample, input.primitive.dimensions, input.width, input.height);
      return { ...paint, bindingId: binding.bindingId, time: sample.time, revision: sample.revision };
    });
    const changedBinding = instance.renderParticle(input.changed);
    const changed = { ...readPaint(gl, input.changed, input.primitive.dimensions, input.width, input.height),
      bindingId: changedBinding.bindingId, time: input.changed.time, revision: input.changed.revision };
    const glError = gl.getError();
    instance.dispose();
    return { webgl2, surface, revision: THREE.REVISION, rendererBuildId: DECLARATIVE_RENDERER_BUILD_ID,
      version, renderer: String(gl.getParameter(gl.RENDERER) ?? ''), glError, phases, changed };
  } catch {
    window.__magneticRenderer?.dispose();
    return { webgl2: false, surface: false, probeFailed: true };
  }
};
`

const probeHtml = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'none'; img-src 'none'; font-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"><style>html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#edf0ea}#surface{display:block;width:1024px;height:576px}</style></head><body><canvas id="surface" width="1024" height="576"></canvas><script type="module" src="/probe.js"></script></body></html>`

const sendStatic = (res: ServerResponse, status: number, contentType: string, body: string | Buffer): void => {
  res.writeHead(status, {
    'content-type': contentType,
    'cache-control': 'no-store',
    'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'none'; img-src 'none'; font-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
    'x-content-type-options': 'nosniff',
  })
  res.end(body)
}

async function serveProbe(assets: TrustedThreeAssets): Promise<{ readonly origin: string; readonly server: Server; close(): Promise<void> }> {
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    if (req.method !== 'GET') { res.writeHead(404); res.end(); return }
    let pathname: string
    try { pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname } catch { res.writeHead(404); res.end(); return }
    switch (pathname) {
      case '/': sendStatic(res, 200, 'text/html; charset=utf-8', probeHtml); return
      case '/probe.js': sendStatic(res, 200, 'text/javascript; charset=utf-8', probeModule); return
      case '/three.module.js': sendStatic(res, 200, 'text/javascript; charset=utf-8', assets.threeModule); return
      case '/three.core.js': sendStatic(res, 200, 'text/javascript; charset=utf-8', assets.threeCore); return
      case '/declarative-magnetic-renderer.mjs': sendStatic(res, 200, 'text/javascript; charset=utf-8', assets.rendererModule); return
      default: res.writeHead(404); res.end()
    }
  })
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    const address = server.address()
    if (address === null || typeof address === 'string') throw serviceUnavailable()
    return {
      origin: `http://127.0.0.1:${address.port}`,
      server,
      close: async () => await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
    }
  } catch {
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()))
    throw serviceUnavailable()
  }
}

const projectedCenter = (sample: DeclarativeFrameSample): { readonly x: number; readonly y: number } => ({
  x: (0.5 + (sample.x - sample.width / 2) / (sample.width * PROJECTION_MARGIN)) * CANVAS_WIDTH,
  y: (0.5 - (sample.y - sample.height / 2) / (sample.height * PROJECTION_MARGIN)) * CANVAS_HEIGHT,
})

export const observeDeclarativeWebgl = async (
  browser: Browser,
  samples: readonly DeclarativeFrameSample[],
  rendered: readonly DeclarativeFrameSample[],
  changed: DeclarativeFrameSample,
  renderedChanged: DeclarativeFrameSample,
  primitive: JsonObject,
  extent: { readonly width: number; readonly height: number },
  assets: TrustedThreeAssets,
): Promise<WebglEvidence> => {
  const fixture = await serveProbe(assets)
  let context: Awaited<ReturnType<Browser['newContext']>> | undefined
  try {
    context = await browser.newContext({ viewport: { width: CANVAS_WIDTH, height: CANVAS_HEIGHT }, serviceWorkers: 'block', acceptDownloads: false })
    await context.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url())
      const allowed = request.method() === 'GET' && url.origin === fixture.origin
        && ['/', '/probe.js', '/three.module.js', '/three.core.js', '/declarative-magnetic-renderer.mjs'].includes(url.pathname)
      if (!allowed) { await route.abort('blockedbyclient'); return }
      await route.continue()
    })
    const page = await context.newPage()
    page.on('pageerror', () => undefined)
    await page.goto(`${fixture.origin}/`, { waitUntil: 'load', timeout: 15_000 })
    await page.waitForFunction(() => typeof (window as Window & { __runDeclarativeWebglProbe?: unknown }).__runDeclarativeWebglProbe === 'function', undefined, { timeout: 15_000 })
    const primitiveView = {
      id: primitive.id,
      kind: primitive.kind,
      semanticRole: primitive.semanticRole,
      bindingId: primitive.bindingId,
      dimensions: primitive.dimensions,
    }
    const input = {
      samples: rendered,
      changed: renderedChanged,
      primitive: primitiveView,
      extent,
      width: CANVAS_WIDTH,
      height: CANVAS_HEIGHT,
    }
    const actual = await page.evaluate(value =>
      (window as unknown as Window & { __runDeclarativeWebglProbe(input: unknown): unknown }).__runDeclarativeWebglProbe(value), input)
    if (!isObject(actual) || !Array.isArray(actual.phases)) {
      return { webgl2: false, surface: false, quarterPeriodPaint: false, v0EditPaint: false, browserEvidence: { probeResult: false } }
    }
    const readings = actual.phases.filter(isObject) as unknown as PixelReading[]
    const edit = isObject(actual.changed) ? actual.changed as unknown as PixelReading : undefined
    const centers = samples.map(projectedCenter)
    const distinctExpectedMotion = centers.slice(1).every((point, index) =>
      Math.hypot(point.x - centers[index]!.x, point.y - centers[index]!.y) > 2)
    const distinctPaintMotion = readings.length === 4 && readings.slice(1).every((reading, index) => {
      const previous = readings[index]!
      return typeof reading.observedX === 'number' && typeof reading.observedY === 'number'
        && typeof previous.observedX === 'number' && typeof previous.observedY === 'number'
        && Math.hypot(reading.observedX - previous.observedX, reading.observedY - previous.observedY) > 2
    })
    const quarterPeriodPaint = actual.webgl2 === true && actual.surface === true
      && actual.revision === '180' && actual.rendererBuildId === DECLARATIVE_RENDERER_BUILD_ID
      && readings.length === 4 && distinctExpectedMotion && distinctPaintMotion
      && readings.every(reading => reading.bindingId === primitive.bindingId
        && reading.paintedPixels >= 30 && reading.centerPixels >= 6 && typeof reading.centerError === 'number'
        && reading.centerError <= 2.5 && reading.drawCalls === 1 && reading.triangles > 0)
      && new Set(readings.map(reading => reading.paintHash)).size === 4
    const editedExpectedCenter = projectedCenter(changed)
    const quarterExpectedCenter = projectedCenter(samples[1]!)
    const editDistance = Math.hypot(editedExpectedCenter.x - quarterExpectedCenter.x, editedExpectedCenter.y - quarterExpectedCenter.y)
    const v0EditPaint = actual.webgl2 === true && actual.surface === true && edit !== undefined && editDistance > 2
      && edit.bindingId === primitive.bindingId && edit.paintedPixels >= 30 && edit.centerPixels >= 6
      && typeof edit.centerError === 'number' && edit.centerError <= 2.5 && edit.drawCalls === 1 && edit.triangles > 0
      && edit.paintHash !== readings[1]?.paintHash
      && typeof edit.observedX === 'number' && typeof edit.observedY === 'number'
      && typeof readings[1]?.observedX === 'number' && typeof readings[1]?.observedY === 'number'
      && Math.hypot(edit.observedX - readings[1]!.observedX, edit.observedY - readings[1]!.observedY) > 2
    const glHealthy = actual.glError === 0
    const surface = actual.webgl2 === true && actual.surface === true && glHealthy
    return {
      webgl2: actual.webgl2 === true,
      surface,
      quarterPeriodPaint: surface && quarterPeriodPaint,
      v0EditPaint: surface && v0EditPaint,
      browserEvidence: {
        rendererBuildId: actual.rendererBuildId,
        threeRevision: actual.revision,
        threePackageVersion: assets.version,
        threeModuleSha256: assets.threeModuleSha256,
        threeCoreSha256: assets.threeCoreSha256,
        rendererModuleSha256: assets.rendererModuleSha256,
        webglVersion: actual.version,
        webglRenderer: actual.renderer,
        glError: actual.glError,
        distinctExpectedMotion,
        distinctPaintMotion,
        quarterPeriodPaint,
        editDistance,
        v0EditPaint,
        phaseReadings: readings,
        editReading: edit,
      },
    }
  } catch {
    return { webgl2: false, surface: false, quarterPeriodPaint: false, v0EditPaint: false, browserEvidence: { browserObservation: false } }
  } finally {
    await context?.close()
    await fixture.close()
  }
}

/** Independently validate frozen bytes, scene semantics, rendering and paint. */
export async function evaluateDeclarativeValidation(
  browser: Browser,
  rawRequest: unknown,
  runtimeFor?: DeclarativeRuntimeFor,
  planner?: DeclarativePlanner,
): Promise<DeclarativeReport> {
  const parsedRequest = parseDeclarativePayload(rawRequest)
  const { expected } = parsedRequest.payload
  const { scene, definition, sceneBytes, definitionBytes } = parsedRequest
  const sceneDigest = sha256(sceneBytes), definitionDigest = sha256(definitionBytes)
  const digestsMatch = expected.sceneSha256 === sceneDigest && expected.definitionSha256 === definitionDigest
  const buildsMatch = validBuilds(expected)
  const sceneParsed = parsePhysicsScene(scene)
  let plan: DeclarativeFramePlan | undefined
  if (sceneParsed.ok) {
    if (planner === undefined && runtimeFor === undefined) throw serviceUnavailable()
    try {
      if (planner !== undefined) plan = planner(scene, 'magnetic-circular')
      else {
        const runtimeFactory = await runtimeFor!(scene)
        if (runtimeFactory === null) throw serviceUnavailable()
        plan = planScene(scene, runtimeFactory, 'magnetic-circular')
      }
    } catch (error) {
      if ((error instanceof PlannerError && error.code === 'RUNTIME_UNAVAILABLE')
        || (typeof error === 'object' && error !== null && 'status' in error && Number((error as { status: unknown }).status) === 503)) {
        throw serviceUnavailable()
      }
      plan = undefined
    }
  }
  const planned = validatePlan(plan, scene)
  const parsedSceneIdentity = sceneParsed.ok && scene.id === expected.sceneId && scene.revision === expected.sceneRevision
  const actualRendererPin = expected.rendererBuildId === DECLARATIVE_RENDERER_BUILD_ID
  const definitionBound = digestsMatch && parsedSceneIdentity && primitiveMatches(definition, expected, scene, planned.samples)
  let assets: TrustedThreeAssets | undefined
  let trustedRendererAvailable = false
  if (digestsMatch && buildsMatch && parsedSceneIdentity && actualRendererPin && definitionBound && planned.passed) {
    assets = await loadTrustedThreeAssets()
    trustedRendererAvailable = assets.version === '0.180.0'
  }
  const resourceBound = digestsMatch && buildsMatch && parsedSceneIdentity && actualRendererPin && trustedRendererAvailable
  const frameBound = planned.passed && planned.samples !== undefined && planned.changed !== undefined
  const primitives = definition.primitives as JsonObject[] | undefined
  const primitive = primitives?.[0]
  const parsedExtent = planned.samples?.[0]
  const mayPaint = resourceBound && definitionBound && frameBound && assets !== undefined && primitive !== undefined && parsedExtent !== undefined
  let paint: WebglEvidence = { webgl2: false, surface: false, quarterPeriodPaint: false, v0EditPaint: false, browserEvidence: { skipped: true } }
  if (mayPaint && assets !== undefined && primitive !== undefined && parsedExtent !== undefined && planned.samples !== undefined && planned.changed !== undefined) {
    paint = await observeDeclarativeWebgl(browser, planned.samples, planned.samples, planned.changed, planned.changed, primitive, {
      width: parsedExtent.width,
      height: parsedExtent.height,
    }, assets)
  }
  const browserEvidence = paint.browserEvidence
  const check = (name: DeclarativeCheckName, passed: boolean, evidence: unknown, detailCode: string) => ({
    name,
    passed,
    evidenceSha256: sha256(JSON.stringify(evidence)),
    ...(!passed ? { detailCode } : {}),
  })
  return {
    schemaVersion: 1,
    ...expected,
    checks: [
      check('resource-binding', resourceBound, {
        sceneDigest, definitionDigest, buildsMatch, parsedSceneIdentity, rendererBuildId: expected.rendererBuildId,
        ...(assets === undefined ? {} : {
          threePackageVersion: assets.version,
          threeModuleSha256: assets.threeModuleSha256,
          threeCoreSha256: assets.threeCoreSha256,
          rendererModuleSha256: assets.rendererModuleSha256,
        }),
      }, 'RESOURCE_BINDING_MISMATCH'),
      check('definition-binding', definitionBound, {
        definitionDigest, sceneId: expected.sceneId, sceneRevision: expected.sceneRevision,
        primitiveId: primitive?.id ?? null, bindingId: primitive?.bindingId ?? null,
      }, 'DEFINITION_BINDING_MISMATCH'),
      check('verified-engine-frames', frameBound, planned.samples?.map(({ frameId, time, revision, id, x, y, radius }) =>
        ({ frameId, time, revision, id, x, y, radius })) ?? [], 'VERIFIED_ENGINE_FRAMES_MISSING'),
      check('webgl2-surface', paint.webgl2 && paint.surface, browserEvidence, 'WEBGL2_SURFACE_UNAVAILABLE'),
      check('quarter-period-paint', paint.quarterPeriodPaint, browserEvidence, 'QUARTER_PERIOD_PAINT_MISMATCH'),
      check('v0-edit-paint', paint.v0EditPaint, browserEvidence, 'V0_EDIT_PAINT_MISMATCH'),
    ],
  }
}

export const declarativeCheckNames = CHECK_NAMES
export const declarativeExpectedFields = [
  'runId', 'attemptId', 'leaseEpoch', 'ownerId', 'sceneId', 'sceneRevision', 'sceneSha256', 'definitionSha256',
  'rendererBuildId', 'engineBuildId', 'workerBuildId', 'validationProfile',
] as const
