import { createHash } from 'node:crypto'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { chromium, type Browser } from 'playwright-core'
import { magneticScene, magneticRuntime } from './magnetic-fixture.ts'
import {
  DECLARATIVE_ENGINE_BUILD_ID,
  DECLARATIVE_RENDERER_BUILD_ID,
  DECLARATIVE_VALIDATION_PROFILE,
  DECLARATIVE_WORKER_BUILD_ID,
  decodeFrozenJson,
  evaluateDeclarativeValidation,
  launchDeclarativeBrowser,
  loadTrustedThreeAssets,
  observeDeclarativeWebgl,
  parseDeclarativePayload,
  type DeclarativeExpected,
  type DeclarativeFrameSample,
  type DeclarativePayload,
} from '../src/declarative-webgl.ts'
import { planScene } from '../src/planner.ts'
import { startValidationWorker } from '../src/server.ts'

const hash = (value: Uint8Array | string): string => createHash('sha256').update(value).digest('hex')
const scene = magneticScene()
const plan = planScene({ ...scene }, magneticRuntime, 'magnetic-circular')
const sceneBytes = Buffer.from(JSON.stringify(scene), 'utf8')
const sceneSha256 = hash(sceneBytes)
const particleId = scene.particles[0]!.id
const radius = ((plan.frames[0]!.snapshot.view as { particles: { radius: number }[] }).particles[0]!).radius
const definition = {
  schemaVersion: 1,
  domain: 'magnetic',
  templateId: 'magnetic-circular',
  sceneId: scene.id,
  sceneRevision: scene.revision,
  sceneSha256,
  renderer: 'three-webgl',
  units: 'scene-units',
  coordinateSystem: 'right-handed-y-up',
  primitives: [{ id: particleId, kind: 'sphere', semanticRole: 'body', dimensions: [radius], bindingId: particleId, assetSha256: null }],
  controls: ['v0'],
  cameraPreset: 'front',
}
const definitionBytes = Buffer.from(JSON.stringify(definition), 'utf8')
const expected: DeclarativeExpected = {
  runId: 'run-1', attemptId: 'attempt-1', leaseEpoch: 1, ownerId: 'owner-1', sceneId: scene.id,
  sceneRevision: scene.revision, sceneSha256, definitionSha256: hash(definitionBytes),
  rendererBuildId: DECLARATIVE_RENDERER_BUILD_ID, engineBuildId: DECLARATIVE_ENGINE_BUILD_ID,
  workerBuildId: DECLARATIVE_WORKER_BUILD_ID, validationProfile: DECLARATIVE_VALIDATION_PROFILE,
}
const request: DeclarativePayload = {
  sceneBase64: sceneBytes.toString('base64'), definitionBase64: definitionBytes.toString('base64'), expected,
}
const reportChecks = (report: Awaited<ReturnType<typeof evaluateDeclarativeValidation>>) =>
  Object.fromEntries(report.checks.map(check => [check.name, check]))
const snapshotSample = (frame: { readonly frameId: string; readonly snapshot: Record<string, unknown> }): DeclarativeFrameSample => {
  const snapshot = frame.snapshot
  const clock = snapshot.clock as { readonly time: number }
  const view = snapshot.view as { readonly extent: { readonly width: number; readonly height: number }; readonly particles: readonly { readonly id: string; readonly at: { readonly x: number; readonly y: number }; readonly radius: number }[] }
  const particle = view.particles[0]!
  return {
    frameId: frame.frameId, time: clock.time, revision: snapshot.revision as number, id: particle.id,
    x: particle.at.x, y: particle.at.y, radius: particle.radius,
    width: view.extent.width, height: view.extent.height,
  }
}
const samples = plan.frames.map(snapshotSample)
const changed = snapshotSample(plan.changedFrame!)
const primitive = definition.primitives[0]!
const extent = { width: samples[0]!.width, height: samples[0]!.height }

const e2e = process.env.PHYSICSOS_VALIDATION_E2E === '1' || process.env.PHYSICSOS_CHAT_CODE_SERVER_DOCKER === '1'
const browserSuite = e2e ? describe : describe.skip

describe('declarative magnetic WebGL contract', () => {
  it('hashes the exact frozen bytes independently and preserves their parsed identities', () => {
    const parsed = parseDeclarativePayload(request)
    expect(hash(parsed.sceneBytes)).toBe(expected.sceneSha256)
    expect(hash(parsed.definitionBytes)).toBe(expected.definitionSha256)
    expect(parsed.sceneBytes).toEqual(sceneBytes)
    expect(parsed.definitionBytes).toEqual(definitionBytes)
    expect(parsed.scene.id).toBe(scene.id)
    expect(parsed.definition.sceneSha256).toBe(expected.sceneSha256)
  })

  it.each([
    Buffer.from('{"id":"first","id":"second"}').toString('base64'),
    Buffer.from('{"id":').toString('base64'),
    Buffer.from([0xff, 0xfe]).toString('base64'),
    `${Buffer.from('{"id":"x"}').toString('base64')}!`,
  ])('rejects ambiguous or invalid frozen JSON bytes', encoded => {
    expect(() => decodeFrozenJson(encoded, 96_000)).toThrow()
  })

  it('rejects malformed outer fields instead of accepting caller extensions', () => {
    expect(() => parseDeclarativePayload({ ...request, generatedCode: 'must-not-load' })).toThrow()
    expect(() => parseDeclarativePayload({ ...request, expected: { ...expected, leaseEpoch: 0 } })).toThrow()
  })

  it('retains verified phases but never passes with an unapproved renderer pin', async () => {
    const noBrowserRequest = { ...request, expected: { ...expected, rendererBuildId: 'unapproved-renderer:1' } }
    const report = await evaluateDeclarativeValidation({} as Browser, noBrowserRequest, undefined, () => plan)
    const checks = reportChecks(report)
    expect(report).toMatchObject({
      schemaVersion: 1,
      runId: expected.runId,
      attemptId: expected.attemptId,
      leaseEpoch: expected.leaseEpoch,
      ownerId: expected.ownerId,
      sceneId: expected.sceneId,
      sceneRevision: expected.sceneRevision,
      sceneSha256: expected.sceneSha256,
      definitionSha256: expected.definitionSha256,
      rendererBuildId: noBrowserRequest.expected.rendererBuildId,
      engineBuildId: expected.engineBuildId,
      workerBuildId: expected.workerBuildId,
      validationProfile: expected.validationProfile,
    })
    expect(checks['verified-engine-frames']?.passed).toBe(true)
    expect(checks['definition-binding']?.passed).toBe(true)
    // An unapproved renderer pin must stop before browser launch or any paint proof.
    expect(checks['resource-binding']?.passed).toBe(false)
    expect(checks['webgl2-surface']?.passed).toBe(false)
    expect(checks['quarter-period-paint']?.passed).toBe(false)
    expect(checks['v0-edit-paint']?.passed).toBe(false)
  })

  it('fails binding when a declared primitive is not the verified primary particle', async () => {
    const wrongDefinition = {
      ...definition,
      primitives: [{ ...primitive, bindingId: 'another-particle' }],
    }
    const wrongBytes = Buffer.from(JSON.stringify(wrongDefinition), 'utf8')
    const wrongRequest = {
      ...request,
      definitionBase64: wrongBytes.toString('base64'),
      expected: { ...expected, definitionSha256: hash(wrongBytes) },
    }
    const report = await evaluateDeclarativeValidation({} as Browser, wrongRequest, undefined, () => plan)
    const checks = reportChecks(report)
    expect(checks['definition-binding']?.passed).toBe(false)
    expect(checks['quarter-period-paint']?.passed).toBe(false)
    expect(checks['v0-edit-paint']?.passed).toBe(false)
    expect(report.checks.every(check => /^[a-f0-9]{64}$/.test(check.evidenceSha256))).toBe(true)
  })

  it('fails if any planned phase is stationary despite verified status markers', async () => {
    const stationaryPosition = samples[0]!
    const stationaryPlan = {
      ...plan,
      frames: plan.frames.map(frame => {
        const view = frame.snapshot.view as Record<string, unknown>
        const particles = view.particles as Record<string, unknown>[]
        return {
          ...frame,
          snapshot: {
            ...frame.snapshot,
            view: { ...view, particles: [{ ...particles[0], at: { x: stationaryPosition.x, y: stationaryPosition.y } }] },
          },
        }
      }),
    }
    const report = await evaluateDeclarativeValidation({} as Browser, request, undefined, () => stationaryPlan)
    expect(reportChecks(report)['verified-engine-frames']?.passed).toBe(false)
    expect(reportChecks(report)['quarter-period-paint']?.passed).toBe(false)
  })

  it('fails resources pinned to another renderer package or worker build', async () => {
    const mismatched = {
      ...request,
      expected: { ...expected, rendererBuildId: 'physicsos-webgl2-declarative:1' },
    }
    const report = await evaluateDeclarativeValidation({} as Browser, mismatched, undefined, () => plan)
    expect(reportChecks(report)['resource-binding']?.passed).toBe(false)
    expect(reportChecks(report)['quarter-period-paint']?.passed).toBe(false)
    expect(reportChecks(report)['v0-edit-paint']?.passed).toBe(false)
  })
})

describe('declarative validation HTTP boundary', () => {
  it('authenticates requests, rejects malformed contracts and requires a worker runtime', async () => {
    const token = 'declarative-worker-test-token-0001'
    const close = vi.fn().mockResolvedValue(undefined)
    const launch = vi.spyOn(chromium, 'launch').mockResolvedValue({ close } as unknown as Browser)
    let worker: Awaited<ReturnType<typeof startValidationWorker>> | undefined
    try {
      worker = await startValidationWorker({ token, screenshots: false })
      const url = `http://127.0.0.1:${worker.port}/validate/declarative`
      const unauthorized = await fetch(url, { method: 'POST', body: JSON.stringify(request) })
      expect(unauthorized.status).toBe(401)
      const malformed = await fetch(url, {
        method: 'POST', headers: { authorization: `Bearer ${token}` }, body: '{}',
      })
      expect(malformed.status).toBe(400)
      const unavailable = await fetch(url, {
        method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(request),
      })
      expect(unavailable.status).toBe(503)
      expect(launch).toHaveBeenCalledTimes(1)
    } finally {
      await worker?.close()
      launch.mockRestore()
    }
  })
})

browserSuite('sandboxed Three.js WebGL2 pixel evidence (Docker gate)', () => {
  let browser: Browser | undefined
  afterAll(async () => { await browser?.close() })
  it('renders all four engine phases and edited v0 with the shared product renderer', async () => {
    browser = await launchDeclarativeBrowser()
    const assets = await loadTrustedThreeAssets()
    const result = await observeDeclarativeWebgl(browser, samples, samples, changed, changed, primitive, extent, assets)
    expect(result.webgl2).toBe(true)
    expect(result.surface).toBe(true)
    expect(result.quarterPeriodPaint).toBe(true)
    expect(result.v0EditPaint).toBe(true)
    const readings = result.browserEvidence.phaseReadings as { paintedPixels: number; observedX: number; observedY: number }[]
    expect(readings).toHaveLength(4)
    expect(readings.every(reading => reading.paintedPixels >= 30 && Number.isFinite(reading.observedX) && Number.isFinite(reading.observedY))).toBe(true)

    const staleFrames = samples.map(sample => ({ ...sample, x: samples[0]!.x, y: samples[0]!.y }))
    const stalePhase = await observeDeclarativeWebgl(browser, samples, staleFrames, changed, changed, primitive, extent, assets)
    expect(stalePhase.quarterPeriodPaint).toBe(false)

    const staleEdit = { ...changed, x: samples[1]!.x, y: samples[1]!.y }
    const staleParameter = await observeDeclarativeWebgl(browser, samples, samples, changed, staleEdit, primitive, extent, assets)
    expect(staleParameter.v0EditPaint).toBe(false)
  }, 120_000)

  it('returns a passing report from the authenticated declarative route only after WebGL2 paint', async () => {
    const token = 'declarative-route-test-token-0001'
    const worker = await startValidationWorker({ token, screenshots: false, planner: () => plan })
    try {
      const response = await fetch(`http://127.0.0.1:${worker.port}/validate/declarative`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(request),
      })
      expect(response.status).toBe(200)
      const report = await response.json() as Awaited<ReturnType<typeof evaluateDeclarativeValidation>>
      expect(report).toMatchObject({ schemaVersion: 1, runId: expected.runId, attemptId: expected.attemptId, ownerId: expected.ownerId })
      expect(report.checks.map(check => check.name)).toEqual([
        'resource-binding', 'definition-binding', 'verified-engine-frames', 'webgl2-surface', 'quarter-period-paint', 'v0-edit-paint',
      ])
      expect(report.checks.every(check => check.passed)).toBe(true)
    } finally {
      await worker.close()
    }
  }, 180_000)
})
