import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { request } from 'node:http'
import { join } from 'node:path'
import { after, before, test } from 'node:test'

const entry = process.env.PHYSICSOS_COMPUTE_TEST_SOURCE === '1' ? '../src/server.ts' : '../dist/server.mjs'
const { createPhysicsServer } = await import(entry)

const CAPABILITIES = '/physics/v1/capabilities'
const SOLVE = '/physics/v1/questions/solve'
const DESCRIBE = '/physics/v1/scenes/describe'
const SIMULATE = '/physics/v1/scenes/simulate'
const COLLISION_EVIDENCE = '/physics/v1/scenes/collision-evidence'
const COMMANDS_VALIDATE = '/physics/v1/scenes/commands/validate'
const COMMANDS_APPLY = '/physics/v1/scenes/commands/apply'
const MAGNETIC_QUESTION = '一个质子以 3.0×10^6 m/s 的速度，垂直进入磁感应强度为 0.40 T，方向垂直纸面向里的匀强磁场。已知：m = 1.67×10^-27 kg，q = +1.60×10^-19 C。求：1. 轨道半径 2. 运动周期'
const COLLISION_QUESTION = '在光滑水平面上，质量 m1 = 2 kg 的小球以速度 v1 = 6 m/s 与静止的质量 m2 = 4 kg 的小球发生碰撞，碰后两球粘在一起共同运动。已知：m1 = 2 kg，v1 = 6 m/s，m2 = 4 kg，v2 = 0 m/s。求碰撞后两球的共同速度。'

const dummyToken = randomBytes(32).toString('hex')
let directory, server, origin

before(async () => {
  directory = await mkdtemp(new URL('.tmp_http-', import.meta.url))
  const tokenFile = join(directory, 'token')
  await writeFile(tokenFile, `${dummyToken}\n`, { mode: 0o400 })
  server = await createPhysicsServer(tokenFile)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  origin = `http://127.0.0.1:${server.address().port}`
})

after(async () => {
  if (server?.listening) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  if (directory !== undefined) await rm(directory, { recursive: true, force: true })
})

function http(path, { method = 'GET', body, headers = {} } = {}) {
  return fetch(`${origin}${path}`, {
    method, body, headers: { authorization: `Bearer ${dummyToken}`, ...headers },
    signal: AbortSignal.timeout(12_000),
  })
}

function post(path, value) {
  return http(path, { method: 'POST', body: JSON.stringify(value), headers: { 'content-type': 'application/json' } })
}

async function expectJson(response, status) {
  const data = await response.json()
  assert.equal(response.status, status, data.error?.code)
  return data
}

async function expectFixedLengthLimit(path, length) {
  // A client waiting for 100 Continue lets the server reject the size without
  // racing a large body write against its connection close.
  const response = await new Promise((resolve, reject) => {
    const req = request(`${origin}${path}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${dummyToken}`, 'content-type': 'application/json', 'content-length': length, expect: '100-continue' },
    }, resolve)
    req.on('error', reject)
    req.setTimeout(4_000, () => req.destroy(new Error('Size limit fixture timed out')))
    req.end()
  })
  assert.equal(response.statusCode, 413)
  const chunks = []
  for await (const chunk of response) chunks.push(chunk)
  assert.equal(JSON.parse(Buffer.concat(chunks).toString()).error.code, 'BODY_TOO_LARGE')
}

async function solve(question) {
  return expectJson(await post(SOLVE, { question, operationId: 'fixture/solve' }), 200)
}

const inspect = (scene, expectedRevision = scene.revision) => ({ scene, expectedRevision, operationId: 'fixture/inspect' })

function collisionScene(velocityRight, velocityLeft = 6) {
  const metres = value => ({ value, unit: 'm', dimension: 'length' })
  const vector = (x, y = 0, z = 0) => ({ x, y, z })
  const body = (id, mass, x, vx) => ({
    id,
    type: 'rigid_body',
    shape: { type: 'circle', radius: metres(0.5) },
    mass: { value: mass, unit: 'kg', dimension: 'mass' },
    position: { vector: vector(x), unit: 'm', dimension: 'length' },
    velocity: { vector: vector(vx), unit: 'm/s', dimension: 'velocity' },
    material: { restitution: 0 },
  })
  const zeroSeconds = { value: 0, unit: 's', dimension: 'time' }
  return {
    schemaVersion: 'physics-scene/1.0', id: 'fixture/signed-impact', revision: 7, dimension: '2d',
    coordinateSystem: {
      type: 'cartesian', origin: vector(0), axes: { x: vector(1), y: vector(0, 1), z: vector(0, 0, 1) }, lengthUnit: 'm',
    },
    timeline: { currentTime: zeroSeconds, startTime: zeroSeconds, state: 'idle', playbackRate: 1 },
    // Reverse storage order and use caller-assigned IDs, not the text solver's body_a/body_b.
    bodies: [body('right-object', 4, 3, velocityRight), body('left-object', 2, -3, velocityLeft)],
    particles: [], fields: [], forces: [], regions: [], boundaries: [], constraints: [], circuits: [],
    opticalBenches: [], acousticBenches: [], fluidTanks: [], thermalBenches: [], leverBenches: [],
    measurementDefinitions: [], observableDefinitions: [], annotations: [],
    metadata: { createdAt: '2026-11-27T00:00:00.000Z', updatedAt: '2026-11-27T00:00:00.000Z' },
  }
}

test('authenticates capabilities and restricts methods and routes', async () => {
  const anonymous = await fetch(`${origin}${CAPABILITIES}`)
  assert.equal(anonymous.headers.get('www-authenticate'), 'Bearer')
  assert.equal((await expectJson(anonymous, 401)).error.code, 'UNAUTHORIZED')
  const wrongToken = await http(SOLVE, { method: 'POST', headers: { authorization: 'Bearer invalid' } })
  assert.equal((await expectJson(wrongToken, 401)).error.code, 'UNAUTHORIZED')

  const data = await expectJson(await http(CAPABILITIES), 200)
  assert.equal(data.sceneSchemaVersion, 'physics-scene/1.0')
  assert.equal(data.stateless, true)
  assert.deepEqual(data.routes, {
    [CAPABILITIES]: 'GET',
    [SOLVE]: 'POST',
    [DESCRIBE]: 'POST',
    [SIMULATE]: 'POST',
    [COLLISION_EVIDENCE]: 'POST',
    [COMMANDS_VALIDATE]: 'POST',
    [COMMANDS_APPLY]: 'POST',
  })
  assert.ok(data.engines.some(engine => engine.engineId === 'engine-magnetic' && typeof engine.engineVersion === 'string'))
  const wrongMethod = await http(SIMULATE)
  assert.equal(wrongMethod.headers.get('allow'), 'POST')
  assert.equal((await expectJson(wrongMethod, 405)).error.code, 'METHOD_NOT_ALLOWED')
  assert.equal((await expectJson(await post('/physics/v1/scenes/unknown', {}), 404)).error.code, 'NOT_FOUND')
})

test('returns verified answers and round-trips the full scene with the same engine', async () => {
  const result = await solve(MAGNETIC_QUESTION)
  assert.equal(result.status, 'solved')
  assert.match(result.verification.status, /^passed/)
  const scene = result.sceneSnapshot
  assert.equal(scene.schemaVersion, 'physics-scene/1.0')
  assert.equal(scene.id, result.sceneId)
  assert.equal(scene.revision, result.revision)
  assert.equal(result.scene.sceneId, scene.id)
  assert.equal(result.scene.revision, scene.revision)
  assert.ok(result.answers.length > 0)
  for (const answer of result.answers) {
    assert.equal(answer.provenance.sceneId, scene.id)
    assert.equal(answer.provenance.sceneRevision, scene.revision)
  }
  const described = await expectJson(await post(DESCRIBE, inspect(scene)), 200)
  assert.deepEqual(described, result.scene)
  const simulated = await expectJson(await post(SIMULATE, inspect(scene)), 200)
  assert.equal(simulated.engineId, described.engineId)
  assert.equal(simulated.sceneId, scene.id)
  assert.equal(simulated.revision, scene.revision)
  assert.match(simulated.verification.status, /^passed/)
  assert.ok(simulated.derived.length > 0)
  assert.ok(simulated.sampleCount > 0)
  assert.equal('states' in simulated, false)
  assert.equal('sceneSnapshot' in simulated, false)

  // Python may supply a later revision under the same identity and operation label.
  const revised = { ...scene, revision: scene.revision + 1, metadata: { ...scene.metadata, title: 'Revised fixture' } }
  const later = await expectJson(await post(DESCRIBE, inspect(revised)), 200)
  assert.equal(later.revision, revised.revision)
  assert.equal(later.title, revised.metadata.title)
  for (const path of [DESCRIBE, SIMULATE]) {
    const stale = await expectJson(await post(path, inspect(revised, scene.revision)), 409)
    assert.equal(stale.error.code, 'SCENE_REVISION_CONFLICT')
    assert.deepEqual(stale.error.details, { expectedRevision: scene.revision, currentRevision: revised.revision })
  }
})

test('preserves the deterministic rejection DTO', async () => {
  const result = await solve('处于 n = 2 能级的氢原子向低能级跃迁，求辐射光子的能量。')
  assert.equal(result.status, 'rejected')
  assert.deepEqual(result.answers, [])
  assert.ok(result.issues.length > 0)
  for (const field of ['scene', 'sceneId', 'revision', 'sceneSnapshot']) assert.equal(field in result, false)
})

test('solves a signed collision but rejects text with missing, conflicting or unrealized conditions', async () => {
  const stem = '在光滑水平面上，A 球在 B 球左侧，碰撞后粘在一起。已知 mB = 4 kg，mA = 2 kg，'
  const solved = await solve(`${stem}vA = +6 m/s，vB = −3 m/s。求共同速度。`)
  assert.equal(solved.status, 'solved')
  assert.equal(solved.knowns.find(item => item.key === 'velocity_b')?.value, -3)
  assert.equal(Number(solved.answers.find(item => item.key === 'common_velocity')?.value), 0)

  for (const [question, issue] of [
    [stem + 'vA = 6 m/s。', 'COLLISION_CONDITIONS_UNCONFIRMED'],
    [stem + 'vA = 6 m/s，vB = -3 m/s，v2 = 3 m/s。', 'COLLISION_CONDITIONS_UNCONFIRMED'],
    [stem + 'vA = 6 m/s，vB = 6 m/s。', 'COLLISION_CONDITIONS_UNCONFIRMED'],
    [stem + 'vA = 0.1 m/s，vB = 0 m/s。', 'COLLISION_IMPACT_NOT_OBSERVED'],
    [stem.replace('左侧', '右侧') + 'vA = 6 m/s，vB = -3 m/s。', 'COLLISION_CONDITIONS_UNCONFIRMED'],
    ['以向左为正方向，' + stem + 'vA = 6 m/s，vB = -3 m/s。', 'COLLISION_CONDITIONS_UNCONFIRMED'],
  ]) {
    const rejected = await solve(`${question}求共同速度。`)
    assert.equal(rejected.status, 'rejected', question)
    assert.deepEqual(rejected.answers, [])
    assert.equal(rejected.issues[0]?.code, issue)
    for (const field of ['verification', 'scene', 'sceneId', 'revision', 'sceneSnapshot']) assert.equal(field in rejected, false)
  }
})

test('returns only raw two-body evidence and echoes the operation and scene revision', async () => {
  // A fractional case distinguishes raw values from the old solver's display strings.
  const { engines } = await expectJson(await http(CAPABILITIES), 200)
  for (const [initialRight, final] of [[-3, 0], [0, 2], [-2.9, 0.06666666666666667]]) {
    const scene = collisionScene(initialRight)
    const operationId = `fixture/evidence/${initialRight}`
    const evidence = await expectJson(await post(COLLISION_EVIDENCE, { ...inspect(scene), operationId }), 200)
    assert.deepEqual(Object.keys(evidence).sort(), [
      'bodies', 'engineId', 'engineVersion', 'impact', 'operationId', 'revision', 'sceneId', 'verificationStatus',
    ])
    assert.equal(evidence.operationId, operationId)
    assert.equal(evidence.sceneId, scene.id)
    assert.equal(evidence.revision, scene.revision)
    assert.equal(evidence.engineId, 'engine-collision')
    assert.equal(evidence.engineVersion, engines.find(engine => engine.engineId === evidence.engineId)?.engineVersion)
    assert.match(evidence.verificationStatus, /^passed/)
    assert.deepEqual(Object.keys(evidence.impact).sort(), ['bodyA', 'bodyB', 'timeSeconds'])
    assert.deepEqual([evidence.impact.bodyA, evidence.impact.bodyB], ['right-object', 'left-object'])

    const simulated = await expectJson(await post(SIMULATE, inspect(scene)), 200)
    const event = simulated.events.find(item => item.kind === 'CollisionOccurred')
    assert.ok(event)
    assert.equal(evidence.impact.timeSeconds, event.time)
    assert.ok(Math.abs(event.time - 5 / (6 - initialRight)) < 0.001)
    assert.deepEqual(Object.keys(event).sort(), ['kind', 'time'])
    assert.equal('bodies' in simulated, false)
    assert.equal('impact' in simulated, false)
    assert.equal('operationId' in simulated, false)
    assert.equal('states' in simulated, false)

    assert.deepEqual(evidence.bodies.map(({ finalVxMps, ...body }) => body), [
      { id: 'right-object', massKg: 4, initialVxMps: initialRight },
      { id: 'left-object', massKg: 2, initialVxMps: 6 },
    ])
    for (const { finalVxMps } of evidence.bodies) {
      assert.equal(typeof finalVxMps, 'number')
      assert.ok(Math.abs(finalVxMps - final) < 1e-12)
    }
  }
})

test('does not manufacture an impact for separating bodies', async () => {
  const scene = collisionScene(3, -6)
  const evidence = await expectJson(await post(COLLISION_EVIDENCE, inspect(scene)), 200)
  assert.equal(evidence.impact, null)
  assert.deepEqual(evidence.bodies, [
    { id: 'right-object', massKg: 4, initialVxMps: 3, finalVxMps: 3 },
    { id: 'left-object', massKg: 2, initialVxMps: -6, finalVxMps: -6 },
  ])
})

test('inherits authentication, revision, validation and JSON limits for collision evidence', async () => {
  const scene = collisionScene(-3)
  const headers = { 'content-type': 'application/json' }
  const denied = await http(COLLISION_EVIDENCE, { method: 'POST', body: JSON.stringify(inspect(scene)), headers: { ...headers, authorization: 'Bearer invalid' } })
  assert.equal((await expectJson(denied, 401)).error.code, 'UNAUTHORIZED')
  const stale = await expectJson(await post(COLLISION_EVIDENCE, inspect(scene, scene.revision - 1)), 409)
  assert.deepEqual(stale.error.details, { expectedRevision: scene.revision - 1, currentRevision: scene.revision })
  assert.equal(stale.error.code, 'SCENE_REVISION_CONFLICT')
  assert.equal((await expectJson(await post(COLLISION_EVIDENCE, { ...inspect(scene), options: {} }), 400)).error.code, 'INVALID_REQUEST')
  assert.equal((await expectJson(await post(COLLISION_EVIDENCE, { ...inspect(scene), operationId: ' ' }), 400)).error.code, 'INVALID_REQUEST')
  assert.equal((await expectJson(await post(COLLISION_EVIDENCE, inspect({ revision: 0 })), 422)).error.code, 'INVALID_SCENE')
  assert.equal((await expectJson(await http(COLLISION_EVIDENCE, { method: 'POST', body: '{', headers }), 400)).error.code, 'INVALID_JSON')
  const { limits } = await expectJson(await http(CAPABILITIES), 200)
  await expectFixedLengthLimit(COLLISION_EVIDENCE, limits.maxBodyBytes + 1)
  const magnetic = await solve(MAGNETIC_QUESTION)
  assert.equal((await expectJson(await post(COLLISION_EVIDENCE, inspect(magnetic.sceneSnapshot)), 422)).error.code, 'UNSUPPORTED_SCENE')
})

test('enforces strict envelopes, JSON and body limits', async () => {
  for (const payload of [
    { question: ' ', operationId: 'fixture/blank' },
    { question: MAGNETIC_QUESTION, operationId: '' },
    { question: MAGNETIC_QUESTION, operationId: 'fixture/extra', actorId: 'fixture' },
    { question: 'x'.repeat(16_001), operationId: 'fixture/large-question' },
  ]) {
    assert.equal((await expectJson(await post(SOLVE, payload), 400)).error.code, 'INVALID_REQUEST')
  }
  const options = { ...inspect({ revision: 0 }), options: { maxIterations: 1 } }
  assert.equal((await expectJson(await post(SIMULATE, options), 400)).error.code, 'INVALID_REQUEST')
  assert.equal((await expectJson(await post(DESCRIBE, inspect({ revision: 0 })), 422)).error.code, 'INVALID_SCENE')
  const wrongType = await http(SOLVE, { method: 'POST', body: '{}' })
  assert.equal((await expectJson(wrongType, 415)).error.code, 'UNSUPPORTED_MEDIA_TYPE')
  const badJson = await http(SOLVE, { method: 'POST', body: '{', headers: { 'content-type': 'application/json' } })
  assert.equal((await expectJson(badJson, 400)).error.code, 'INVALID_JSON')

  const { limits } = await expectJson(await http(CAPABILITIES), 200)
  const oversized = Buffer.alloc(limits.maxBodyBytes + 1, 'x')
  await expectFixedLengthLimit(SOLVE, oversized.length)

  const chunkedStatus = await new Promise((resolve, reject) => {
    const req = request(`${origin}${SOLVE}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${dummyToken}`, 'content-type': 'application/json', 'transfer-encoding': 'chunked' },
    }, res => {
      res.resume()
      res.on('end', () => resolve(res.statusCode))
      res.on('error', reject)
    })
    req.on('error', reject)
    req.setTimeout(4_000, () => req.destroy(new Error('Chunked fixture timed out')))
    req.write(oversized.subarray(0, limits.maxBodyBytes / 2))
    req.end(oversized.subarray(limits.maxBodyBytes / 2))
  })
  assert.equal(chunkedStatus, 413)
})

test('rejects an oversized engine plan while allowing the scene description', async () => {
  const solved = await solve(COLLISION_QUESTION)
  assert.equal(solved.status, 'solved')
  const scene = solved.sceneSnapshot
  assert.equal(solved.scene.engineId, 'engine-collision')
  const crowded = {
    ...scene,
    bodies: Array.from({ length: 12 }, (_, index) => index < scene.bodies.length ? scene.bodies[index] : {
      ...scene.bodies[0],
      id: `fixture-body-${index}`,
      position: { ...scene.bodies[0].position, vector: { x: 10 + 2 * index, y: 0, z: 0 } },
    }),
  }
  assert.equal((await expectJson(await post(DESCRIBE, inspect(crowded)), 200)).engineId, 'engine-collision')
  assert.equal((await expectJson(await post(SIMULATE, inspect(crowded)), 422)).error.code, 'SIMULATION_LIMIT_EXCEEDED')
  assert.equal((await expectJson(await post(COLLISION_EVIDENCE, inspect(crowded)), 422)).error.code, 'SIMULATION_LIMIT_EXCEEDED')
})

test('validates and applies scene commands with revision and domain enforcement', async () => {
  const solved = await solve(MAGNETIC_QUESTION)
  assert.equal(solved.status, 'solved')
  const scene = solved.sceneSnapshot
  const field = solved.scene.objects.find(item => item.kind.includes('magnetic'))
  assert.ok(field, 'expected a magnetic field object in solved scene')

  const validCommand = {
    type: 'SetMagneticFieldStrength',
    payload: { fieldId: field.id, strength: { value: 0.5, unit: 'T' } },
  }
  const invalidCommand = {
    type: 'SetMagneticFieldStrength',
    payload: { fieldId: field.id, strength: { value: -0.5, unit: 'T' } },
  }

  const validatedOk = await expectJson(
    await post(COMMANDS_VALIDATE, {
      scene,
      expectedRevision: scene.revision,
      commands: [validCommand],
      operationId: 'fixture/cmd-validate-ok',
    }),
    200,
  )
  assert.equal(validatedOk.ok, true)
  assert.deepEqual(validatedOk.errors, [])
  assert.equal(validatedOk.revision, scene.revision + 1)

  const applied = await expectJson(
    await post(COMMANDS_APPLY, {
      scene,
      expectedRevision: scene.revision,
      commands: [validCommand],
      operationId: 'fixture/cmd-apply-ok',
    }),
    200,
  )
  assert.equal(applied.revision, scene.revision + 1)
  assert.equal(applied.applied, 1)
  assert.equal(applied.scene.revision, scene.revision + 1)
  assert.ok(Array.isArray(applied.events) && applied.events.length === 1)

  const validatedBad = await expectJson(
    await post(COMMANDS_VALIDATE, {
      scene,
      expectedRevision: scene.revision,
      commands: [invalidCommand],
      operationId: 'fixture/cmd-validate-bad',
    }),
    200,
  )
  assert.equal(validatedBad.ok, false)
  assert.equal(validatedBad.errors.length, 1)
  assert.equal(validatedBad.errors[0].index, 0)

  const rejected = await expectJson(
    await post(COMMANDS_APPLY, {
      scene,
      expectedRevision: scene.revision,
      commands: [invalidCommand],
      operationId: 'fixture/cmd-apply-bad',
    }),
    422,
  )
  assert.equal(rejected.error.code, 'SCENE_COMMAND_REJECTED')
  assert.equal(rejected.error.details.errors.length, 1)
  assert.equal(rejected.error.details.errors[0].index, 0)

  const stale = await expectJson(
    await post(COMMANDS_APPLY, {
      scene: applied.scene,
      expectedRevision: scene.revision,
      commands: [validCommand],
      operationId: 'fixture/cmd-apply-stale',
    }),
    409,
  )
  assert.equal(stale.error.code, 'SCENE_REVISION_CONFLICT')

  const empty = await expectJson(
    await post(COMMANDS_APPLY, {
      scene,
      expectedRevision: scene.revision,
      commands: [],
      operationId: 'fixture/cmd-empty',
    }),
    400,
  )
  assert.equal(empty.error.code, 'INVALID_REQUEST')
})
