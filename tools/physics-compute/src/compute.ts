import { PhysicsToolRuntime, ToolRuntimeError, type SolveQuestionResult } from '@physicsos/agent-tools'
import { ENGINE_CAPABILITIES, getSimulationPlan } from '@physicsos/physics-runtime'
import { PHYSICS_SCENE_SCHEMA, SCENE_REVISION_CONFLICT, parsePhysicsScene, type PhysicsScene } from '@physicsos/physics-scene'
import { PhysicsOSError } from '@physicsos/shared'

export type Operation = 'solve' | 'describe' | 'simulate' | 'collision-evidence' | 'commands-validate' | 'commands-apply'
export const CAPABILITIES_PATH = '/physics/v1/capabilities'
export const POST_OPERATIONS: ReadonlyMap<string, Operation> = new Map([
  ['/physics/v1/questions/solve', 'solve'],
  ['/physics/v1/scenes/describe', 'describe'],
  ['/physics/v1/scenes/simulate', 'simulate'],
  ['/physics/v1/scenes/collision-evidence', 'collision-evidence'],
  ['/physics/v1/scenes/commands/validate', 'commands-validate'],
  ['/physics/v1/scenes/commands/apply', 'commands-apply'],
])

export const limits = {
  maxBodyBytes: 512 * 1024,
  maxResponseBytes: 1024 * 1024,
  maxQuestionLength: 16_000,
  maxOperationIdLength: 256,
  maxSceneDepth: 64,
  maxSceneNodes: 32_768,
  maxNumericalIterations: 20_000_000,
  maxStorageSamples: 1024,
  computeTimeoutMs: 8_000,
} as const

export const capabilities = {
  apiVersion: 'physics/v1',
  sceneSchemaVersion: PHYSICS_SCENE_SCHEMA,
  stateless: true,
  routes: { [CAPABILITIES_PATH]: 'GET', ...Object.fromEntries([...POST_OPERATIONS.keys()].map(path => [path, 'POST'])) },
  limits,
  engines: ENGINE_CAPABILITIES.map(({ engine, engineId, domain, verification }) => ({
    engineId,
    engineVersion: engine.engineVersion,
    domain,
    verification,
  })),
}

export class RequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message)
  }
}

const invalidRequest = () => new RequestError(400, 'INVALID_REQUEST', 'Request fields are missing, invalid or unsupported.')
const invalidScene = () => new RequestError(422, 'INVALID_SCENE', 'The scene is not a valid persisted PhysicsScene.')

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requestFields(input: unknown, keys: readonly string[]): Record<string, unknown> & { operationId: string } {
  if (!record(input) || Object.keys(input).length !== keys.length || !keys.every(key => Object.hasOwn(input, key))) {
    throw invalidRequest()
  }
  const id = input.operationId
  if (typeof id !== 'string' || id.length > limits.maxOperationIdLength || id.trim().length === 0) {
    throw invalidRequest()
  }
  return { ...input, operationId: id }
}

function assertSceneSize(value: unknown, depth = 0, budget = { remaining: limits.maxSceneNodes as number }): void {
  if (depth > limits.maxSceneDepth || --budget.remaining < 0) {
    throw new RequestError(422, 'SCENE_LIMIT_EXCEEDED', 'The scene exceeds the structural size limit.')
  }
  if (typeof value === 'object' && value !== null) {
    for (const child of Object.values(value)) assertSceneSize(child, depth + 1, budget)
  }
}

type SolveResponse = SolveQuestionResult & {
  readonly sceneId?: string
  readonly revision?: number
  readonly sceneSnapshot?: PhysicsScene
}

function solve(input: unknown): SolveResponse {
  const { question } = requestFields(input, ['question', 'operationId'])
  if (typeof question !== 'string' || question.length > limits.maxQuestionLength || question.trim().length === 0) {
    throw invalidRequest()
  }
  const runtime = new PhysicsToolRuntime({ maxScenes: 1 })
  const result = runtime.solveQuestion(question)
  if (result.scene === undefined) return result
  const { sceneId, revision } = result.scene
  const sceneSnapshot = runtime.sceneSnapshot(sceneId)
  return { ...result, sceneId, revision, sceneSnapshot }
}

function validateRestoredScene(scene: unknown, expectedRevision: unknown): PhysicsScene {
  if (typeof expectedRevision !== 'number' || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
    throw invalidRequest()
  }
  assertSceneSize(scene)
  const parsed = parsePhysicsScene(scene)
  if (!parsed.ok) throw invalidScene()
  const currentRevision = parsed.value.revision
  if (expectedRevision !== currentRevision) {
    throw new RequestError(409, SCENE_REVISION_CONFLICT, 'The requested scene revision is stale.', {
      expectedRevision, currentRevision,
    })
  }
  return parsed.value
}

function parseSceneInput(input: unknown) {
  const { scene, expectedRevision, operationId } = requestFields(input, ['scene', 'expectedRevision', 'operationId'])
  return { scene: validateRestoredScene(scene, expectedRevision), operationId }
}

interface CommandInput {
  readonly type: string
  readonly payload: Record<string, unknown>
}

interface CommandFailureItem {
  readonly index: number
  readonly code: string
  readonly message: string
}

const MAX_SCENE_COMMANDS = 64

function parseCommandInputs(input: unknown): { scene: PhysicsScene; commands: CommandInput[] } {
  const { scene, expectedRevision, commands } = requestFields(input, [
    'scene',
    'expectedRevision',
    'commands',
    'operationId',
  ])
  if (!Array.isArray(commands) || commands.length < 1 || commands.length > MAX_SCENE_COMMANDS) {
    throw invalidRequest()
  }
  const parsedCommands: CommandInput[] = []
  for (const item of commands) {
    if (
      !record(item)
      || Object.keys(item).length !== 2
      || !Object.hasOwn(item, 'type')
      || !Object.hasOwn(item, 'payload')
      || typeof item.type !== 'string'
      || item.type.trim().length === 0
      || !record(item.payload)
    ) {
      throw invalidRequest()
    }
    parsedCommands.push({ type: item.type, payload: item.payload })
  }
  return {
    scene: validateRestoredScene(scene, expectedRevision),
    commands: parsedCommands,
  }
}

function executeCommands(mode: 'commands-validate' | 'commands-apply', input: unknown) {
  const { scene, commands } = parseCommandInputs(input)
  const runtime = new PhysicsToolRuntime({ maxScenes: 1 })
  const described = runtime.restoreScene(scene)
  let revision = described.revision
  const events: string[] = []
  const errors: CommandFailureItem[] = []

  for (let index = 0; index < commands.length; index += 1) {
    const cmd = commands[index]!
    const result = runtime.applyCommand(described.sceneId, cmd.type, cmd.payload)
    if (!result.ok) {
      errors.push({
        index,
        code: result.error?.code ?? 'COMMAND_FAILED',
        message: result.error?.message ?? 'The scene command could not be applied.',
      })
      break
    }
    revision = result.revision
    if (result.eventType !== undefined) events.push(result.eventType)
  }

  if (mode === 'commands-validate') {
    return { ok: errors.length === 0, errors, revision }
  }
  if (errors.length > 0) {
    throw new RequestError(422, 'SCENE_COMMAND_REJECTED', 'One or more scene commands were rejected.', {
      errors,
    })
  }
  return {
    scene: runtime.sceneSnapshot(described.sceneId),
    revision,
    applied: commands.length,
    events,
  }
}

function checkSimulationBudget(scene: PhysicsScene, engineId: string): void {
  const selected = ENGINE_CAPABILITIES.find(capability => capability.engineId === engineId)
  if (selected === undefined) throw new Error('Scene engine is missing from the canonical inventory')
  // Both this preflight and PhysicsToolRuntime.simulate use the engine's unchanged request defaults.
  const request = selected.createRequest(scene, 'physics-compute-preflight', 'physics-compute-preflight')
  const plan = getSimulationPlan(scene, selected, request)
  if (plan.storageSampleCountBound > limits.maxStorageSamples || plan.numericalIterationCountBound > limits.maxNumericalIterations) {
    throw new RequestError(422, 'SIMULATION_LIMIT_EXCEEDED', 'The engine plan exceeds the compute limits.')
  }
}

export function compute(operation: Operation, input: unknown) {
  if (operation === 'solve') return solve(input)
  if (operation === 'commands-validate' || operation === 'commands-apply') {
    return executeCommands(operation, input)
  }
  const { scene, operationId } = parseSceneInput(input)
  const runtime = new PhysicsToolRuntime({ maxScenes: 1 })
  const description = runtime.restoreScene(scene)
  if (operation === 'describe') return description
  checkSimulationBudget(scene, description.engineId)
  if (operation === 'collision-evidence') {
    return { operationId, ...runtime.collisionEvidence(description.sceneId) }
  }
  return runtime.simulate(description.sceneId)
}

export function computeError(error: unknown): RequestError {
  if (error instanceof RequestError) return error
  if (error instanceof ToolRuntimeError) {
    if (error.code === 'INVALID_SCENE') return invalidScene()
    if (error.code === 'NO_ENGINE_FOR_SCENE' || error.code === 'ENGINE_REJECTED_SCENE') {
      return new RequestError(422, 'UNSUPPORTED_SCENE', 'The physics engines do not support this scene.')
    }
    if (error.code === 'ENGINE_EVIDENCE_INCOMPLETE') return new RequestError(422, error.code, error.message)
  }
  if (error instanceof PhysicsOSError && error.code === 'INVALID_SIMULATION_ITERATION_BOUND') {
    return new RequestError(422, 'SIMULATION_LIMIT_EXCEEDED', 'The engine plan exceeds the compute limits.')
  }
  return new RequestError(500, 'PHYSICS_COMPUTATION_FAILED', 'Physics computation failed.')
}
