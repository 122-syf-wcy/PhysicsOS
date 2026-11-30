/**
 * PhysicsToolRuntime — the model-facing physics surface.
 *
 * Owns a registry of live scenes (each behind a real SceneRuntime, so every edit
 * is an auditable revision) and exposes the six operations an agent needs:
 * solve a question text, open a catalogued experiment, describe a scene, apply
 * a SceneCommand, simulate + verify, and read the state at a time. Every number
 * it returns was produced by an engine or by the Question Runtime; this class
 * only routes, normalizes and formats. It has no idea which agent harness is
 * calling it — that binding lives one package up.
 */

import { COLLISION_ENGINE_ID } from '@physicsos/engine-collision'
import type {
  DerivedQuantity,
  PhysicsEventLike,
  QuantityProvenance,
  SimulationResult,
  SimulationState,
  VerificationLevel,
  VerificationResult,
  VerifiedQuantity,
} from '@physicsos/physics-core'
import {
  assertVerifiedPhysicsOutput,
  assertVerifiedSimulation,
  deriveVerificationLevel,
} from '@physicsos/physics-core'
import {
  SceneRuntime,
  createSceneCommand,
  parsePhysicsScene,
  validateScene,
  type PhysicsScene,
  type SceneCommand,
  type SceneCommandType,
} from '@physicsos/physics-scene'
import { canonicalValue } from '@physicsos/physics-units'
import { asQuestionId, asSceneId, PhysicsOSError } from '@physicsos/shared'
import {
  PHYSICS_VERIFIER_ID,
  engineVerifierId,
  provenanceForSimulation,
  verifyCompositeApparatus,
} from '@physicsos/physics-verifier'
import {
  createGoldenQuestionDocument,
  GOLDEN_QUESTIONS,
  processQuestion,
  type QuestionDocument,
  type QuestionRuntimeResult,
} from '@physicsos/question-core'

import {
  ENGINE_CAPABILITIES,
  domainOfEngine,
  pickEngine,
  simulateScene,
  type EngineEntry,
  type SimulatedScene,
} from './engines.ts'
import { EXPERIMENT_CATALOG, findExperiment } from './experiment-catalog.ts'
import { COMMAND_SPECS, CommandPayloadError, normalizeCommandPayload } from './scene-commands.ts'
import { canonicalJson } from './code-visualization.ts'

/* --------------------------------------------------------------- results -- */

/**
 * A scalar the model may quote. `value` is null when the engine published a
 * non-finite number. `provenance` is the trace the surface renders alongside it
 * — engine, scene revision, verifier and the checks that passed — and is null
 * only when no engine produced the value.
 */
export interface ToolScalar {
  readonly key: string
  readonly value: number | null
  readonly unit: string
  readonly provenance: QuantityProvenance | null
  readonly formula?: string
  readonly targetId?: string
}

export interface ToolCheck {
  readonly id: string
  readonly passed: boolean
  readonly message?: string
}

export interface ToolVerification {
  readonly status: VerificationResult['status']
  /** The evidence-derived level the verifier actually reached. */
  readonly level: VerificationLevel
  readonly checks: readonly ToolCheck[]
  readonly errors: readonly string[]
}

export interface SceneObjectSummary {
  readonly id: string
  readonly kind: string
  readonly name?: string
}

export interface SceneObservableSummary {
  readonly id: string
  readonly type: string
  readonly visible: boolean
}

export interface SceneDescription {
  readonly sceneId: string
  readonly revision: number
  readonly title: string
  readonly description?: string
  readonly domain: string
  readonly engineId: string
  readonly sourceQuestionId?: string
  readonly timeline: { readonly start: number; readonly end: number | null }
  readonly objects: readonly SceneObjectSummary[]
  readonly observables: readonly SceneObservableSummary[]
  /** SceneCommand types whose declared domain covers this scene's engine domain. */
  readonly commands: readonly string[]
}

export interface ExperimentListing {
  readonly id: string
  readonly domain: string
  readonly stage: string
  readonly title: string
  readonly description: string
}

export interface QuestionKnown {
  readonly key: string
  readonly label: string
  readonly symbol: string
  /** Null when the parser produced a non-finite number; `-0` canonicalizes to `0`. */
  readonly value: number | null
  readonly unit: string
}

/** A solved target. `value` is the engine's display string; `provenance` is its trace. */
export interface QuestionAnswer {
  readonly key: string
  readonly label: string
  readonly symbol: string
  /**
   * The engine's answer, formatted for the student. It is derived from the
   * engine's verified quantities — never a model proposal — and carries the
   * `provenance` of the simulation that produced it.
   */
  readonly value: string
  readonly unit: string
  readonly provenance: QuantityProvenance | null
}

export interface QuestionStep {
  readonly index: number
  readonly title: string
  readonly description: string
  /** Exam-format substitution row: the formula with knowns plugged in. */
  readonly substitution?: string
  readonly result?: string
}

export interface QuestionIssue {
  readonly code: string
  readonly message: string
  readonly severity: string
}

/**
 * One concrete, code-generated instruction for rewriting a rejected stem.
 * This is the deterministic half of the self-correction loop: the runtime
 * cannot re-ask the model, but it can tell the model exactly WHAT to fix so
 * its single retry (persona rule) lands on a parseable stem far more often
 * than the old "说明哪里需要补全" line did.
 */
export interface SolveRetryHint {
  /** Stable machine code, e.g. RETRY_REWRITE_STEM / STOP_RETRY_SAME_STEM. */
  readonly code: string
  /** Why this hint applies — names the failing stage or issue. */
  readonly reason: string
  /** The concrete rewrite instruction the model should follow once. */
  readonly fix: string
}

export interface SolveQuestionResult {
  readonly status: 'solved' | 'rejected'
  readonly workflowState: string
  readonly domain?: string
  readonly model?: string
  readonly knowns: readonly QuestionKnown[]
  readonly targets: readonly string[]
  readonly answers: readonly QuestionAnswer[]
  readonly steps: readonly QuestionStep[]
  readonly verification?: ToolVerification
  readonly issues: readonly QuestionIssue[]
  /** Present when the question built a runnable scene; it is registered for follow-up tools. */
  readonly scene?: SceneDescription
  /** Set when the text matched a built-in golden question. */
  readonly goldenQuestionId?: string
  /** True when the same normalized text was already solved and the existing scene is reused. */
  readonly reusedScene?: boolean
  /** 1-based count of solves for this normalized stem within this runtime. */
  readonly attempt?: number
  /** Rejected only: deterministic rewrite instructions for one retry. */
  readonly retryGuidance?: readonly SolveRetryHint[]
}

export interface CommandResult {
  readonly ok: boolean
  readonly sceneId: string
  readonly revision: number
  readonly error?: { readonly code: string; readonly message: string }
  readonly eventType?: string
}

export interface SimulateResult {
  readonly sceneId: string
  readonly revision: number
  readonly engineId: string
  readonly domain: string
  readonly verification: ToolVerification
  readonly derived: readonly ToolScalar[]
  readonly events: readonly {
    readonly kind: string
    readonly time: number | null
    readonly targetId?: string
  }[]
  readonly sampleCount: number
  readonly startTime: number | null
  readonly endTime: number | null
}

export interface CollisionBodyEvidence {
  readonly id: string
  readonly massKg: number
  readonly initialVxMps: number
  readonly finalVxMps: number
}

export interface CollisionEvidence {
  readonly sceneId: string
  readonly revision: number
  readonly engineId: string
  readonly engineVersion: string
  readonly verificationStatus: VerificationResult['status']
  readonly impact: { readonly bodyA: string; readonly bodyB: string; readonly timeSeconds: number } | null
  readonly bodies: readonly [CollisionBodyEvidence, CollisionBodyEvidence]
}

export interface ObservedObject {
  readonly id: string
  /** Non-finite components become null; `-0` canonicalizes to `0` for the lossless-JSON boundary. */
  readonly position?: {
    readonly x: number | null
    readonly y: number | null
    readonly z: number | null
    readonly unit: string
    readonly provenance: QuantityProvenance | null
  }
  readonly velocity?: {
    readonly x: number | null
    readonly y: number | null
    readonly z: number | null
    readonly unit: string
    readonly provenance: QuantityProvenance | null
  }
  readonly values: readonly ToolScalar[]
}

export interface ObserveResult {
  readonly sceneId: string
  readonly revision: number
  readonly time: number
  readonly objects: readonly ObservedObject[]
  readonly derived: readonly ToolScalar[]
}

/* ---------------------------------------------------------------- errors -- */

export class ToolRuntimeError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'ToolRuntimeError'
  }
}

/* --------------------------------------------------------------- helpers -- */

/**
 * Canonicalize an engine number for the tool-result boundary: non-finite
 * values become null, and `-0` becomes `0` because the Harness tool registry
 * only accepts lossless JSON (JSON cannot distinguish `-0` from `0`).
 */
const finiteOrNull = (value: number): number | null => (Number.isFinite(value) ? value + 0 : null)

function collisionImpactOf(scene: PhysicsScene, simulation: SimulationResult): CollisionEvidence['impact'] {
  const [a, b] = scene.bodies
  if (scene.bodies.length !== 2 || a === undefined || b === undefined) return null
  for (const event of simulation.events) {
    if (
      event.type === 'CollisionOccurred' && event.sceneId === scene.id && event.revision === scene.revision &&
      typeof event.time === 'number' && Number.isFinite(event.time) && event.time >= 0 &&
      'bodyA' in event && 'bodyB' in event &&
      ((event.bodyA === a.id && event.bodyB === b.id) || (event.bodyA === b.id && event.bodyB === a.id))
    ) {
      return { bodyA: event.bodyA, bodyB: event.bodyB, timeSeconds: event.time }
    }
  }
  return null
}

const scalarsOf = (
  derived: readonly DerivedQuantity[],
  provenance: QuantityProvenance | null,
): ToolScalar[] =>
  derived.flatMap((entry) => {
    if ('vector' in entry.value) return []
    return [
      {
        key: entry.key,
        value: finiteOrNull(entry.value.value),
        unit: entry.value.unit,
        provenance,
        ...(entry.formula?.expression === undefined ? {} : { formula: entry.formula.expression }),
        ...(entry.targetId === undefined ? {} : { targetId: entry.targetId }),
      },
    ]
  })

const verificationOf = (verification: VerificationResult): ToolVerification => ({
  status: verification.status,
  level: verification.level ?? deriveVerificationLevel(verification.checks),
  checks: verification.checks.map((check) => ({
    id: check.id,
    passed: check.passed,
    ...(check.message === undefined ? {} : { message: check.message }),
  })),
  errors: verification.errors.map((issue) => `${issue.code}: ${issue.message}`),
})

/**
 * The one adapter the product surface binds to: a {@link ToolScalar} projected
 * into the standard {@link VerifiedQuantity} DTO, or null when the value is
 * non-finite or carries no provenance. A surface renders numbers from this and
 * never reads the raw `value` field directly.
 */
export const verifiedQuantityOf = (scalar: ToolScalar): VerifiedQuantity | null =>
  scalar.value === null || scalar.provenance === null
    ? null
    : { value: scalar.value, unit: scalar.unit, provenance: scalar.provenance }

/**
 * Name the verifier used by the shared engine registry, including independent
 * mechanics and magnetic checks alongside each engine's own evidence.
 */
const verifierIdFor = (engineId: string): string => {
  const capability = ENGINE_CAPABILITIES.find((entry) => entry.engineId === engineId)
  return capability !== undefined && capability.verification !== 'engine'
    ? PHYSICS_VERIFIER_ID
    : engineVerifierId(engineId)
}

/* ------------------------------------------------------ retry guidance -- */

/** How many times the same normalized stem may be rejected before the runtime
 * tells the model to stop: the pipeline is deterministic, so attempt 3 of an
 * unchanged text cannot differ from attempt 2. */
const MAX_IDENTICAL_STEM_ATTEMPTS = 2

/**
 * Deterministic rewrite instructions for a rejected solve, by failing stage.
 * The persona allows exactly one retry; these hints are what makes that retry
 * productive instead of a re-run of the same text.
 */
const retryGuidanceFor = (
  workflowState: string,
  issues: readonly QuestionIssue[],
  attempt: number,
): readonly SolveRetryHint[] => {
  if (attempt >= MAX_IDENTICAL_STEM_ATTEMPTS) {
    return [
      {
        code: 'STOP_RETRY_SAME_STEM',
        reason: `同一题面已被拒收 ${attempt - 1} 次，求解管线是确定性的，原样重试结果不会改变。`,
        fix: '不要再原样重试，也不要自行计算。向学生如实说明未通过的原因，并请学生核对或补全题面。',
      },
    ]
  }
  const hints: SolveRetryHint[] = []
  switch (workflowState) {
    case 'PARSE_FAILED':
      hints.push({
        code: 'RETRY_REWRITE_STEM',
        reason: '解析器没有识别出这道题的题型。',
        fix: '把题面改写成完整中文陈述句：交代研究对象、全部已知量（数值+单位）和所求量，例如「质量为 2 kg 的物体在光滑水平面上受 10 N 水平拉力由静止开始运动，求 3 s 末的速度」。改写后重试一次。',
      })
      break
    case 'AMBIGUOUS':
      hints.push({
        code: 'RETRY_RESOLVE_AMBIGUITY',
        reason: '题面存在歧义，解析器列出了待定选项。',
        fix: '按上面每条歧义的选项，与学生确认一种情况，把明确后的说法代入题面再重试一次。',
      })
      break
    case 'INVALID_SEMANTICS':
      hints.push({
        code: 'RETRY_COMPLETE_KNOWN_VALUES',
        reason: '已读到的已知量不满足该模型的求解条件（见缺失项）。',
        fix: '对照上方缺失/无效的量，把题面补全到模型要求的全部已知量（数值+单位）后重试一次。',
      })
      break
    case 'UNSUPPORTED_MODEL':
      hints.push({
        code: 'DO_NOT_COMPUTE_UNSUPPORTED',
        reason: '该题型当前引擎不支持自动求解。',
        fix: '不要自行估算，也不要改写重试。向学生说明该题型暂不支持自动求解，改用支持的题型练习。',
      })
      return hints
    case 'VERIFICATION_FAILED':
      hints.push({
        code: 'RETRY_CHECK_PARAMETERS',
        reason: '引擎算出了结果但未通过守恒/一致性校验，通常是题面参数超出模型适用范围或彼此矛盾。',
        fix: '对照下方校验失败的检查项，核对题面数值是否合理（单位、数量级、边界）后重试一次；仍失败则如实告知学生，不要给出未通过校验的数字。',
      })
      break
    default:
      hints.push({
        code: 'RETRY_REVIEW_ISSUES',
        reason: `求解在 ${workflowState} 阶段被拒收。`,
        fix: '按上方原因逐条修正题面后重试一次；仍失败则如实告知学生，不要自行计算。',
      })
  }
  if (issues.some((issue) => issue.severity === 'ambiguity')) {
    hints.push({
      code: 'RETRY_STATE_CHOSEN_OPTION',
      reason: '题面含歧义项时解析器不会替学生选边。',
      fix: '重试的题面里把选定的那一种情况直接写成陈述（例如「沿斜面向上」），不要保留「向上还是向下」的问句。',
    })
  }
  return hints
}

/**
 * Refuse to hand a surface a physics number with nothing behind it. Every method
 * that returns engine-derived values routes them through here, so a bare number
 * cannot leave the runtime.
 */
const assertProductValues = (
  values: readonly unknown[],
  minimum: VerificationLevel = 'ENGINE_COMPUTED',
): void => assertVerifiedPhysicsOutput({ values }, minimum)

const objectsOf = (scene: PhysicsScene): SceneObjectSummary[] => {
  const objects: SceneObjectSummary[] = []
  const add = (id: string, kind: string, name?: string): void => {
    objects.push({ id, kind, ...(name === undefined ? {} : { name }) })
  }
  for (const body of scene.bodies) add(body.id, 'body', body.name)
  for (const particle of scene.particles) add(particle.id, 'particle', particle.name)
  for (const field of scene.fields) add(field.id, field.type, field.name)
  for (const force of scene.forces) add(force.id, `force:${force.type}`, force.name)
  for (const region of scene.regions) add(region.id, 'region', region.name)
  for (const circuit of scene.circuits) {
    add(circuit.id, 'circuit', circuit.name)
    for (const component of circuit.components)
      add(component.id, `circuit:${component.type}`, component.name)
  }
  for (const bench of scene.opticalBenches ?? []) {
    add(bench.id, 'optical_bench', bench.name)
    add(bench.object.id, 'optical_object', bench.object.name)
    for (const element of bench.elements) add(element.id, `optical:${element.type}`, element.name)
    if (bench.screen !== undefined) add(bench.screen.id, 'optical_screen', bench.screen.name)
  }
  for (const bench of scene.acousticBenches ?? []) {
    add(bench.id, 'acoustic_bench', bench.name)
    add(bench.source.id, 'acoustic_source', bench.source.name)
    add(bench.reflector.id, 'acoustic_reflector', bench.reflector.name)
  }
  for (const tank of scene.fluidTanks ?? []) {
    add(tank.id, 'fluid_tank', tank.name)
    add(tank.block.id, 'submerged_block', tank.block.name)
    add(tank.liquid.id, 'tank_liquid', tank.liquid.name)
  }
  for (const bench of scene.thermalBenches ?? []) {
    add(bench.id, 'thermal_bench', bench.name)
    add(bench.sample.id, 'thermal_sample', bench.sample.name)
    if (bench.comparisonSample !== undefined)
      add(bench.comparisonSample.id, 'thermal_sample', bench.comparisonSample.name)
  }
  for (const bench of scene.leverBenches ?? []) {
    add(bench.id, 'lever_bench', bench.name)
    for (const hanger of bench.hangers) add(hanger.id, `lever_hanger:${hanger.side}`, hanger.name)
  }
  for (const bench of scene.inductionBenches ?? [])
    add(bench.id, `induction_bench:${bench.type}`, bench.name)
  for (const bench of scene.waveBenches ?? []) add(bench.id, `wave_bench:${bench.type}`, bench.name)
  for (const bench of scene.pressureBenches ?? [])
    add(bench.id, `pressure_bench:${bench.type}`, bench.name)
  return objects
}

/**
 * Commands whose declared domain mentions the engine's domain. `SetObservableEnabled`
 * applies everywhere; the lever engine reports `mechanics`, so its hanger
 * commands surface with the mechanics ones.
 */
const commandsForDomain = (domain: string): string[] =>
  (Object.keys(COMMAND_SPECS) as SceneCommandType[]).filter((type) => {
    const spec = COMMAND_SPECS[type]
    return spec.domain === '所有领域' || spec.domain.includes(domain)
  })

/* --------------------------------------------------------------- runtime -- */

interface LiveScene {
  readonly runtime: SceneRuntime
  readonly engine: EngineEntry
}

/**
 * The runtime is per process by default; a harness can create one per session
 * if scenes must not leak between students. Scene ids are the ones the model
 * receives back from `solveQuestion` / `createExperiment`.
 */
export interface PhysicsToolRuntimeOptions {
  /** Upper bound on live scenes; the oldest is dropped when a new one would exceed it. */
  readonly maxScenes?: number
}

export const DEFAULT_MAX_SCENES = 64

export class PhysicsToolRuntime {
  private readonly scenes = new Map<string, LiveScene>()
  private readonly solvedQuestions = new Map<string, SolveQuestionResult>()
  /** Solve attempts per normalized stem — drives the one-retry discipline
   * (identical text retried after a rejection cannot change the outcome). */
  private readonly solveAttempts = new Map<string, number>()
  private readonly maxScenes: number
  private serial = 0

  constructor(options: PhysicsToolRuntimeOptions = {}) {
    const limit = options.maxScenes ?? DEFAULT_MAX_SCENES
    if (!Number.isInteger(limit) || limit < 1) {
      throw new ToolRuntimeError('INVALID_OPTIONS', 'maxScenes 必须是正整数。')
    }
    this.maxScenes = limit
  }

  private nextId(prefix: string): string {
    this.serial += 1
    return `${prefix}-${Date.now().toString(36)}-${this.serial.toString(36)}`
  }

  /** Register a scene under its own id, binding it to the engine that accepts it. */
  private register(scene: PhysicsScene): LiveScene {
    const picked = pickEngine(scene)
    if (picked.entry === undefined) {
      throw new ToolRuntimeError(
        'NO_ENGINE_FOR_SCENE',
        `没有引擎能处理这个场景：${picked.reasons.join('；')}`,
      )
    }
    const live: LiveScene = { runtime: new SceneRuntime(scene), engine: picked.entry }
    const sceneId = String(scene.id)
    this.scenes.delete(sceneId)
    while (this.scenes.size >= this.maxScenes) {
      const oldest = this.scenes.keys().next().value
      if (oldest === undefined) break
      this.scenes.delete(oldest)
      for (const [key, solved] of this.solvedQuestions) {
        if (solved.scene?.sceneId === oldest) this.solvedQuestions.delete(key)
      }
    }
    this.scenes.set(sceneId, live)
    return live
  }

  private live(sceneId: string): LiveScene {
    const live = this.scenes.get(sceneId)
    if (live === undefined) {
      throw new ToolRuntimeError(
        'SCENE_NOT_FOUND',
        `场景 ${sceneId} 不存在；先用 physics_create_experiment 或 physics_solve_question 得到一个 sceneId。`,
      )
    }
    return live
  }

  /** Every scene currently held, newest last. */
  listScenes(): readonly SceneDescription[] {
    return [...this.scenes.keys()].map((sceneId) => this.describeScene(sceneId))
  }

  /** Restore a persisted scene only after current structural validation succeeds.
   * @param scene - authenticated session-owned scene snapshot to resume.
   * @returns the restored engine-bound scene description.
   */
  restoreScene(scene: PhysicsScene): SceneDescription {
    const parsed = parsePhysicsScene(scene)
    if (!parsed.ok || validateScene(parsed.value).status !== 'passed') {
      throw new ToolRuntimeError('INVALID_SCENE', '无法恢复结构校验未通过的物理场景。')
    }
    const restored = parsed.value
    if (this.scenes.has(String(restored.id))) {
      const current = this.sceneSnapshot(String(restored.id))
      if (current.revision !== restored.revision || canonicalJson(current) !== canonicalJson(restored)) {
        throw new ToolRuntimeError('SCENE_REVISION_CONFLICT', '该场景标识已绑定到不同版本或内容。')
      }
      return this.describeScene(String(restored.id))
    }
    this.register(restored)
    return this.describeScene(String(restored.id))
  }

  listExperiments(): readonly ExperimentListing[] {
    return EXPERIMENT_CATALOG.map((entry) => ({
      id: entry.id,
      domain: entry.domain,
      stage: entry.stage,
      title: entry.title,
      description: entry.description,
    }))
  }

  /** Open a catalogued experiment as a fresh scene. */
  createExperiment(templateId: string, title?: string): SceneDescription {
    const entry = findExperiment(templateId)
    if (entry === undefined) {
      throw new ToolRuntimeError(
        'UNKNOWN_EXPERIMENT',
        `没有 id 为 ${templateId} 的实验；用 physics_list_experiments 查看可用实验。`,
      )
    }
    const scene = entry.build(this.nextId(`agent-${entry.id}`), title ?? entry.title)
    const live = this.register(scene)
    return this.describe(String(scene.id), live)
  }

  /**
   * Run a question text through the Question Runtime. A READY result also
   * registers the built scene so the agent can keep exploring it with commands.
   *
   * `questionId` is the practice hand-off: when it resolves to a golden bank
   * entry the canonical stem replaces the passed text, so a paraphrased stem
   * still links the attempt back to the bank (self-checks, learning record).
   */
  solveQuestion(text: string, questionId?: string): SolveQuestionResult {
    const byId =
      questionId === undefined
        ? undefined
        : GOLDEN_QUESTIONS.find((candidate) => candidate.id === questionId)
    const trimmed = (byId?.text ?? text).trim()
    if (trimmed.length === 0) {
      throw new ToolRuntimeError('EMPTY_QUESTION', '题面为空。')
    }
    /* 同一题面重复求解复用已注册场景，避免重试时向学生重复刷"新建实验"。
       场景被容量上限淘汰后照常重新求解。 */
    const dedupeKey = trimmed.replace(/\s+/g, ' ')
    const cached = this.solvedQuestions.get(dedupeKey)
    if (
      cached !== undefined &&
      cached.status === 'solved' &&
      cached.scene !== undefined &&
      this.scenes.get(cached.scene.sceneId)?.runtime.getScene().revision === cached.scene.revision
    ) {
      return { ...cached, reusedScene: true }
    }
    const golden = byId ?? GOLDEN_QUESTIONS.find((candidate) => candidate.text.trim() === trimmed)
    const document: QuestionDocument =
      golden !== undefined
        ? createGoldenQuestionDocument(golden)
        : ({
            id: asQuestionId(this.nextId('agent-question')),
            content: {
              source: 'text',
              rawText: trimmed,
              extractedText: trimmed,
              status: 'EXTRACTED',
            },
            metadata: { title: trimmed.slice(0, 40), tags: ['agent'], difficulty: 'standard' },
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          } as unknown as QuestionDocument)
    const attempt = this.solveAttempts.get(dedupeKey) ?? 0
    this.solveAttempts.set(dedupeKey, attempt + 1)
    let result: QuestionRuntimeResult
    try {
      result = processQuestion(document)
    } catch (error: unknown) {
      if (!(error instanceof PhysicsOSError) || error.code !== 'COLLISION_CONDITIONS_UNCONFIRMED') throw error
      result = {
        document, ir: null, scene: null, simulation: null, observations: null, solution: null,
        validation: {
          status: 'INVALID_SEMANTICS', ambiguities: [],
          issues: [{ code: error.code, message: error.message, severity: 'error' }],
        },
        workflowState: 'INVALID_SEMANTICS',
      }
    }
    const solved = this.solveResultOf(result, String(document.id), golden?.id, attempt + 1)
    if (solved.status === 'solved') this.solvedQuestions.set(dedupeKey, solved)
    return solved
  }

  private solveResultOf(
    result: QuestionRuntimeResult,
    questionId: string,
    goldenQuestionId?: string,
    attempt?: number,
  ): SolveQuestionResult {
    const ir = result.ir
    const knowns: QuestionKnown[] = (ir?.knowns ?? []).map((known) => ({
      key: known.key,
      label: known.label,
      symbol: known.symbol,
      value: finiteOrNull(known.value),
      unit: known.unit,
    }))
    const issues: QuestionIssue[] = [
      ...(result.validation?.issues ?? []).map((issue) => ({
        code: issue.code,
        message: issue.message,
        severity: issue.severity,
      })),
      // An ambiguity is a question back to the student, not a defect in the text.
      ...(result.validation?.ambiguities ?? []).map((ambiguity) => ({
        code: `AMBIGUOUS_${ambiguity.field}`,
        message: `${ambiguity.message}（可选：${ambiguity.options.join(' / ')}）`,
        severity: 'ambiguity',
      })),
    ]
    const missingImpact =
      result.workflowState === 'READY' && ir?.model === 'one_dimensional_collision' &&
      result.scene !== null && result.simulation !== null && collisionImpactOf(result.scene, result.simulation) === null
    const workflowState = missingImpact ? 'VERIFICATION_FAILED' : result.workflowState
    if (missingImpact) {
      issues.push({
        code: 'COLLISION_IMPACT_NOT_OBSERVED',
        message: '仿真中没有观察到 A、B 相撞，不能给出碰后结论。',
        severity: 'error',
      })
    }
    if (
      workflowState !== 'READY' ||
      result.scene === null ||
      result.simulation === null ||
      result.solution === null
    ) {
      const fallback =
        issues.length === 0 && result.error !== undefined
          ? [{ code: workflowState, message: result.error, severity: 'error' }]
          : issues
      return {
        status: 'rejected',
        workflowState,
        ...(ir === null ? {} : { domain: ir.domain, model: ir.model }),
        knowns,
        targets: ir?.targets ?? [],
        answers: [],
        steps: [],
        issues: fallback,
        ...(goldenQuestionId === undefined ? {} : { goldenQuestionId }),
        ...(attempt === undefined ? {} : { attempt }),
        retryGuidance: retryGuidanceFor(workflowState, fallback, attempt ?? 1),
      }
    }

    // Older scene builders do not stamp the question on the scene; the tool
    // knows which document it just processed, so the link never goes missing.
    let scene: PhysicsScene =
      result.scene.metadata.sourceQuestionId === undefined
        ? {
            ...result.scene,
            metadata: { ...result.scene.metadata, sourceQuestionId: asQuestionId(questionId) },
          }
        : result.scene
    // A repeated source question starts from its original givens. Preserve any
    // existing edited exploration under its current id instead of overwriting it.
    if (this.scenes.has(String(scene.id))) {
      scene = { ...scene, id: asSceneId(this.nextId(String(scene.id))) }
    }
    const live = this.register(scene)
    // Renaming a repeated scene must not leave its answers citing the prior
    // exploration. Verify the final identity through the shared engine path.
    let simulation = result.simulation
    if (simulation.sceneId !== scene.id || simulation.sceneRevision !== scene.revision) {
      simulation = simulateScene(
        scene,
        live.engine,
        this.nextId('answer'),
        this.nextId('answer-trace'),
      ).simulation
      if (simulation.metadata.engineId === 'engine-composite') {
        // Match the question path: apparatus outcomes are readouts and must
        // not replace the engine's verdict about the physical laws.
        simulation = {
          ...simulation,
          verification: {
            ...simulation.verification,
            checks: [
              ...simulation.verification.checks,
              ...verifyCompositeApparatus(scene, simulation).checks,
            ],
          },
        }
      }
    }
    assertVerifiedSimulation(scene, simulation)
    /* Every answer is the engine's, so it carries the simulation's trace: engine
       id/version, scene revision, the verifier that signed off and its checks. */
    const provenance = provenanceForSimulation(simulation, {
      verifierId: verifierIdFor(simulation.metadata.engineId),
    })
    const answers: QuestionAnswer[] = Object.entries(result.solution.results).map(
      ([key, answer]) => ({
        key,
        label: answer.label,
        symbol: answer.symbol,
        value: answer.value,
        unit: answer.unit,
        provenance,
      }),
    )
    /* A solved answer is a conclusion the paper may print, so it must clear the
       verified-claim floor: at least one real check passed for this revision. */
    assertProductValues(
      answers.map((answer) => ({
        value: answer.value,
        unit: answer.unit,
        provenance: answer.provenance,
      })),
      'RULE_VERIFIED',
    )
    const steps: QuestionStep[] = result.solution.steps.map((step) => ({
      index: step.index,
      title: step.title,
      description: step.description,
      ...(step.substitution === undefined ? {} : { substitution: step.substitution }),
      ...(step.resultValue === undefined
        ? {}
        : {
            result:
              `${step.resultSymbol ?? ''} = ${step.resultValue} ${step.resultUnit ?? ''}`.trim(),
          }),
    }))
    return {
      status: 'solved',
      workflowState: result.workflowState,
      ...(ir?.domain === undefined ? {} : { domain: ir.domain }),
      ...(ir?.model === undefined ? {} : { model: ir.model }),
      knowns,
      targets: ir?.targets ?? [],
      answers,
      steps,
      verification: verificationOf(simulation.verification),
      issues,
      scene: this.describe(String(scene.id), live),
      ...(goldenQuestionId === undefined ? {} : { goldenQuestionId }),
      ...(attempt === undefined ? {} : { attempt }),
    }
  }

  describeScene(sceneId: string): SceneDescription {
    return this.describe(sceneId, this.live(sceneId))
  }

  /**
   * Deep copy of a live scene at its current revision. For consumers that
   * mirror the scene elsewhere (a harness binding pushing it to the Lab canvas);
   * the copy cannot bypass the SceneRuntime's command gate.
   */
  sceneSnapshot(sceneId: string): PhysicsScene {
    return this.live(sceneId).runtime.getScene()
  }

  private describe(sceneId: string, live: LiveScene): SceneDescription {
    const scene = live.runtime.getScene()
    const domain = domainOfEngine(live.engine.engine)
    return {
      sceneId,
      revision: scene.revision,
      title: scene.metadata.title ?? sceneId,
      ...(scene.metadata.description === undefined
        ? {}
        : { description: scene.metadata.description }),
      domain,
      engineId: live.engine.engine.engineId,
      ...(scene.metadata.sourceQuestionId === undefined
        ? {}
        : { sourceQuestionId: String(scene.metadata.sourceQuestionId) }),
      timeline: {
        start:
          scene.timeline.startTime === undefined
            ? 0
            : (finiteOrNull(scene.timeline.startTime.value) ?? 0),
        end:
          scene.timeline.endTime === undefined ? null : finiteOrNull(scene.timeline.endTime.value),
      },
      objects: objectsOf(scene),
      observables: scene.observableDefinitions.map((definition) => ({
        id: String(definition.id),
        type: definition.type,
        visible: definition.visible,
      })),
      commands: commandsForDomain(domain),
    }
  }

  /**
   * Apply one SceneCommand. The payload is completed from the command table and
   * validated by the SceneRuntime; a refusal comes back as `ok: false` with the
   * domain error, never as a thrown exception, because a refused edit is a
   * legitimate physics answer ("B must stay > 0"), not an infrastructure fault.
   */
  applyCommand(sceneId: string, type: string, payload: unknown): CommandResult {
    const live = this.live(sceneId)
    if (!(type in COMMAND_SPECS)) {
      return {
        ok: false,
        sceneId,
        revision: live.runtime.getScene().revision,
        error: { code: 'UNKNOWN_COMMAND', message: `未知的命令类型 ${type}。` },
      }
    }
    const commandType = type as SceneCommandType
    let normalized: Record<string, unknown>
    try {
      normalized = normalizeCommandPayload(commandType, payload)
    } catch (error: unknown) {
      const code = error instanceof CommandPayloadError ? error.code : 'INVALID_PAYLOAD'
      return {
        ok: false,
        sceneId,
        revision: live.runtime.getScene().revision,
        error: { code, message: error instanceof Error ? error.message : String(error) },
      }
    }
    const scene = live.runtime.getScene()
    this.serial += 1
    const result = live.runtime.execute(
      createSceneCommand({
        commandId: `agent-cmd-${this.serial}`,
        sceneId: String(scene.id),
        expectedRevision: scene.revision,
        type: commandType,
        payload: normalized as never,
        traceId: `agent-trace-${this.serial}`,
      }) as SceneCommand,
    )
    if (!result.ok) {
      return {
        ok: false,
        sceneId,
        revision: live.runtime.getScene().revision,
        error: { code: result.error.code, message: result.error.message },
      }
    }
    const events = live.runtime.getEvents()
    const latest = events.find((event) => result.eventIds.includes(event.eventId)) ?? events.at(-1)
    return {
      ok: true,
      sceneId,
      revision: result.newRevision,
      ...(latest === undefined ? {} : { eventType: latest.type }),
    }
  }

  /** Simulate and verify the scene's current revision with its engine. */
  simulate(sceneId: string): SimulateResult {
    const live = this.live(sceneId)
    const scene = live.runtime.getScene()
    const { engineId, domain, simulation } = this.runSimulation(scene, live.engine)
    return this.simulateResultOf(sceneId, scene.revision, engineId, domain, simulation)
  }

  /** Private Compute evidence, separate from model-facing summaries. */
  collisionEvidence(sceneId: string): CollisionEvidence {
    const live = this.live(sceneId)
    const scene = live.runtime.getScene()
    const [a, b] = scene.bodies
    if (live.engine.engine.engineId !== COLLISION_ENGINE_ID || scene.bodies.length !== 2 || a === undefined || b === undefined) {
      throw new ToolRuntimeError('ENGINE_REJECTED_SCENE', 'Collision evidence requires a two-body collision scene.')
    }
    const { simulation } = this.runSimulation(scene, live.engine)
    const initial = simulation.states[0]
    const final = simulation.states.at(-1)
    const bodyEvidence = (body: PhysicsScene['bodies'][number]): CollisionBodyEvidence => {
      const massKg = canonicalValue(body.mass)
      // CollisionEngine emits both frames' velocities directly in m/s.
      const initialVxMps = initial?.objects.find(object => object.id === body.id)?.velocity?.vector.x
      const finalVxMps = final?.objects.find(object => object.id === body.id)?.velocity?.vector.x
      if (initialVxMps === undefined || finalVxMps === undefined || ![massKg, initialVxMps, finalVxMps].every(Number.isFinite)) {
        throw new ToolRuntimeError('ENGINE_EVIDENCE_INCOMPLETE', 'The collision simulation did not produce finite evidence for both bodies.')
      }
      return { id: body.id, massKg, initialVxMps, finalVxMps }
    }
    return {
      sceneId: String(simulation.sceneId),
      revision: simulation.sceneRevision,
      engineId: simulation.metadata.engineId,
      engineVersion: simulation.metadata.engineVersion,
      verificationStatus: simulation.verification.status,
      impact: collisionImpactOf(scene, simulation),
      bodies: [bodyEvidence(a), bodyEvidence(b)],
    }
  }

  private runSimulation(scene: PhysicsScene, entry: EngineEntry): SimulatedScene {
    const support = entry.engine.canHandle(scene)
    if (!support.supported) {
      throw new ToolRuntimeError(
        'ENGINE_REJECTED_SCENE',
        `引擎 ${entry.engine.engineId} 拒绝当前场景：${support.failedConditions.map((failure) => failure.message).join(' ')}`,
      )
    }
    this.serial += 1
    return simulateScene(
      scene,
      entry,
      `agent-sim-${this.serial}`,
      `agent-sim-trace-${this.serial}`,
    )
  }

  private simulateResultOf(
    sceneId: string,
    revision: number,
    engineId: string,
    domain: string,
    simulation: SimulationResult<PhysicsEventLike>,
  ): SimulateResult {
    const first = simulation.states[0]
    const last = simulation.states.at(-1)
    const provenance = provenanceForSimulation(simulation, {
      verifierId: verifierIdFor(engineId),
    })
    const derived = scalarsOf(simulation.derivedQuantities, provenance)
    assertProductValues(
      derived.map((scalar) => ({
        value: scalar.value,
        unit: scalar.unit,
        provenance: scalar.provenance,
      })),
    )
    return {
      sceneId,
      revision,
      engineId,
      domain,
      verification: verificationOf(simulation.verification),
      derived,
      events: simulation.events.map((event) => {
        const record = event as unknown as {
          kind?: unknown
          type?: unknown
          time?: unknown
          targetId?: unknown
        }
        const kind =
          typeof record.kind === 'string'
            ? record.kind
            : typeof record.type === 'string'
              ? record.type
              : 'event'
        const timeValue = record.time
        const time =
          typeof timeValue === 'number'
            ? finiteOrNull(timeValue)
            : typeof timeValue === 'object' && timeValue !== null && 'value' in timeValue
              ? finiteOrNull(Number((timeValue as { value: unknown }).value))
              : null
        return {
          kind,
          time,
          ...(typeof record.targetId === 'string' ? { targetId: record.targetId } : {}),
        }
      }),
      sampleCount: simulation.states.length,
      startTime: first === undefined ? null : finiteOrNull(first.time.value),
      endTime: last === undefined ? null : finiteOrNull(last.time.value),
    }
  }

  /** The engine's state at a scene time: object positions / velocities / values plus derived scalars. */
  observe(sceneId: string, time: number): ObserveResult {
    const live = this.live(sceneId)
    if (!Number.isFinite(time) || time < 0) {
      throw new ToolRuntimeError('INVALID_TIME', '时间必须是非负有限秒数。')
    }
    const scene = live.runtime.getScene()
    const simulated = simulateScene(
      scene,
      live.engine,
      this.nextId('observe'),
      this.nextId('observe-trace'),
    )
    assertVerifiedSimulation(scene, simulated.simulation)
    const state: SimulationState = live.engine.engine.stateAt(scene, {
      value: time,
      unit: 's',
      dimension: 'time',
    })
    /* The observation is admitted by a verified run for this exact revision;
       its trace carries those checks and the registry's actual verifier. */
    const provenance = provenanceForSimulation(simulated.simulation, {
      verifierId: verifierIdFor(simulated.engineId),
    })
    const objects: ObservedObject[] = state.objects.map((object) => ({
      id: object.id,
      ...(object.position === undefined
        ? {}
        : {
            position: {
              x: finiteOrNull(object.position.vector.x),
              y: finiteOrNull(object.position.vector.y),
              z: finiteOrNull(object.position.vector.z),
              unit: object.position.unit,
              provenance,
            },
          }),
      ...(object.velocity === undefined
        ? {}
        : {
            velocity: {
              x: finiteOrNull(object.velocity.vector.x),
              y: finiteOrNull(object.velocity.vector.y),
              z: finiteOrNull(object.velocity.vector.z),
              unit: object.velocity.unit,
              provenance,
            },
          }),
      values: Object.entries(object.values ?? {}).flatMap(([key, value]) =>
        'vector' in value
          ? []
          : [{ key, value: finiteOrNull(value.value), unit: value.unit, provenance }],
      ),
    }))
    const derived = scalarsOf(state.derived, provenance)
    assertProductValues([
      ...objects.flatMap((object) => [
        ...(object.position === undefined ? [] : [object.position]),
        ...(object.velocity === undefined ? [] : [object.velocity]),
        ...object.values.map((scalar) => ({
          value: scalar.value,
          unit: scalar.unit,
          provenance: scalar.provenance,
        })),
      ]),
      ...derived.map((scalar) => ({
        value: scalar.value,
        unit: scalar.unit,
        provenance: scalar.provenance,
      })),
    ])
    return {
      sceneId,
      revision: scene.revision,
      time,
      objects,
      derived,
    }
  }
}

export const createPhysicsToolRuntime = (
  options: PhysicsToolRuntimeOptions = {},
): PhysicsToolRuntime => new PhysicsToolRuntime(options)
