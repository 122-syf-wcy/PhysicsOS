import type { DerivedQuantity, FormulaRef, SimulationResult } from '@physicsos/physics-core'
import type { Quantity } from '@physicsos/physics-units'
import type { QuantityVector } from '@physicsos/physics-core'
import type { PhysicsScene } from '@physicsos/physics-scene'
import { resolveMechanicsModel } from '@physicsos/engine-mechanics'
import { resolveOpticalImaging } from '@physicsos/engine-optics'
import {
  observeModernPhysicsScene,
  type ModernObservationRuntimeState,
} from '@physicsos/engine-modern'
import {
  observeElectricScene,
  observeMagneticScene,
  observeMechanicsScene,
  observeCompositeScene,
  observeCircuitScene,
  observeOpticsScene,
  observeInductionScene,
  observeWaveScene,
  type CompositeObservationRuntimeState,
  type ElectricObservationRuntimeState,
  type MechanicsObservationRuntimeState,
  type ObservationRuntimeState,
  type CircuitObservationRuntimeState,
  type OpticsObservationRuntimeState,
  type InductionObservationRuntimeState,
  type WaveObservationRuntimeState,
} from '@physicsos/physics-observation'
import { reportCompositeSelection, verifyCompositeApparatus } from '@physicsos/physics-verifier'

import type { QuestionDocument } from './question-document.ts'
import type {
  PhysicsSemanticIR,
  QuestionParseIssue,
  SemanticValidationResult,
} from './semantic-ir.ts'
import type { QuestionSolution, QuestionSolutionStep } from './question-solution.ts'
import { attachSubstitutions } from './solution-substitution.ts'
import type { QuestionWorkflowState } from './workflow.ts'
import { DeterministicMagneticQuestionParser } from './deterministic-magnetic-parser.ts'
import { DeterministicMechanicsQuestionParser } from './deterministic-mechanics-parser.ts'
import {
  DeterministicCollisionQuestionParser,
  COLLISION_SIGNAL,
} from './deterministic-collision-parser.ts'
import {
  DeterministicElectricQuestionParser,
  isElectricQuestionText,
} from './deterministic-electric-parser.ts'
import {
  DeterministicCircuitQuestionParser,
  isCircuitQuestionText,
} from './deterministic-circuit-parser.ts'
import {
  DeterministicOpticsQuestionParser,
  isOpticsQuestionText,
} from './deterministic-optics-parser.ts'
import {
  DeterministicInductionQuestionParser,
  isInductionQuestionText,
} from './deterministic-induction-parser.ts'
import { DeterministicWaveQuestionParser, isWaveQuestionText } from './deterministic-wave-parser.ts'
import {
  DeterministicModernPhysicsQuestionParser,
  isModernPhysicsQuestionText,
} from './deterministic-modern-parser.ts'
import {
  DeterministicCompositeQuestionParser,
  UNDEFLECTED_SIGNAL,
  isCompositeQuestionText,
  isCyclotronQuestionText,
} from './deterministic-composite-parser.ts'
import { validateSemanticIR } from './semantic-validator.ts'
import { buildSceneFromIR } from './scene-builder.ts'
import { buildMechanicsSceneFromIR } from './mechanics-scene-builder.ts'
import { buildCollisionSceneFromIR } from './collision-scene-builder.ts'
import { buildCompositeSceneFromIR } from './composite-scene-builder.ts'
import {
  buildElectricSceneFromIR,
  buildPointChargeSceneFromIR,
  buildParallelPlateSceneFromIR,
} from './electric-scene-builder.ts'
import { buildCircuitSceneFromIR } from './circuit-scene-builder.ts'
import { buildOpticsSceneFromIR } from './optics-scene-builder.ts'
import { buildInductionSceneFromIR } from './induction-scene-builder.ts'
import { buildWaveSceneFromIR } from './wave-scene-builder.ts'
import { buildModernPhysicsSceneFromIR } from './modern-scene-builder.ts'
import { questionEngine, simulateScene } from '@physicsos/physics-runtime'

export interface QuestionRuntimeResult {
  document: QuestionDocument
  ir: PhysicsSemanticIR | null
  validation: SemanticValidationResult | null
  scene: PhysicsScene | null
  simulation: SimulationResult | null
  observations:
    | ObservationRuntimeState
    | MechanicsObservationRuntimeState
    | ElectricObservationRuntimeState
    | CompositeObservationRuntimeState
    | CircuitObservationRuntimeState
    | OpticsObservationRuntimeState
    | InductionObservationRuntimeState
    | WaveObservationRuntimeState
    | ModernObservationRuntimeState
    | null
  solution: QuestionSolution | null
  workflowState: QuestionWorkflowState
  error?: string
}

function supScript(n: number): string {
  const map: Record<string, string> = {
    '-': '\u207b',
    '0': '\u2070',
    '1': '\u00b9',
    '2': '\u00b2',
    '3': '\u00b3',
    '4': '\u2074',
    '5': '\u2075',
    '6': '\u2076',
    '7': '\u2077',
    '8': '\u2078',
    '9': '\u2079',
  }
  return n
    .toString()
    .split('')
    .map((c) => map[c] ?? c)
    .join('')
}

function fmt(v: number): string {
  if (Math.abs(v) >= 1e4 || (Math.abs(v) < 1e-2 && v !== 0)) {
    const exp = Math.floor(Math.log10(Math.abs(v)))
    const mant = (v / Math.pow(10, exp)).toFixed(2)
    return mant + '\u00d710' + supScript(exp)
  }
  return v.toFixed(4)
}

export function processQuestion(document: QuestionDocument): QuestionRuntimeResult {
  const text = document.content.extractedText || document.content.rawText || ''
  const isModernPhysics = isModernPhysicsQuestionText(text)
  /* Composite is tested FIRST. A crossed-field question names both an electric and
     a magnetic field, so the electric and magnetic signals both fire on it, and
     whichever single-field parser ran first would strip the other field out of the
     IR — the engine would then solve a world with half the forces in it.
     A cyclotron is routed here too, even though it names only a magnetic field:
     the magnetic parser would happily answer "求回旋周期" from B alone and silently
     ignore the accelerating field, which is the fake this runtime must not ship.
     The composite validator rejects it as UNSUPPORTED_MODEL instead. */
  const isComposite =
    !isModernPhysics && (isCompositeQuestionText(text) || isCyclotronQuestionText(text))
  /* Circuit is tested BEFORE electric: a circuit question names 电动势/内阻/
     串联/并联/电路/电表, none of which appear in an electrostatic-field
     question, and `isCircuitQuestionText` rejects any text with an electric-
     field keyword — so there is no overlap. */
  const isCircuit = !isModernPhysics && !isComposite && isCircuitQuestionText(text)
  const isOptics = !isModernPhysics && !isComposite && isOpticsQuestionText(text)
  /* Induction is tested BEFORE the magnetic fallback: an induction question
     names 磁感应强度/磁场 just like a Lorentz-force one, but `isInductionQuestionText`
     requires an induction keyword (切割磁感线/磁通量/感应电动势/电磁感应) that a
     circular-motion question never carries, and rejects composite rigs — so
     there is no overlap. */
  const isInduction =
    !isModernPhysics && !isComposite && !isCircuit && !isOptics && isInductionQuestionText(text)
  /* Wave is tested BEFORE electric / magnetic / mechanics: a rope-wave question
     talks about 速度 and 位移 like a kinematics one, but `isWaveQuestionText`
     requires a mechanical-wave keyword (波长/波速/驻波/干涉/波源…) that no
     particle or projectile question carries, and it rejects optics
     interference and the acoustics echo rig — so there is no overlap. */
  const isWave =
    !isModernPhysics &&
    !isComposite &&
    !isCircuit &&
    !isOptics &&
    !isInduction &&
    isWaveQuestionText(text)
  const isElectric =
    !isModernPhysics &&
    !isComposite &&
    !isCircuit &&
    !isOptics &&
    !isInduction &&
    !isWave &&
    isElectricQuestionText(text)
  const isMagnetic =
    !isComposite &&
    !isInduction &&
    !isWave &&
    /匀强磁场|磁感应强度|磁场方向|洛伦兹力|\bB\s*=/i.test(text)
  /* A collision is a two-body model and must not reach the single-body
     mechanics parser, which would solve one of the two and report it as the
     answer. Tested before 力学 for the same reason induction is tested before
     the magnetic fallback. */
  const isCollision = !isComposite && !isWave && COLLISION_SIGNAL.test(text)
  /* The apparatus words matter as much as the kinematics ones: a 弹簧振子
     question asks for 周期 and never says 加速度, so without them the text fell
     through every parser and returned PARSE_FAILED. */
  const isMechanics =
    !isComposite &&
    !isWave &&
    !isCollision &&
    /匀速|匀加速|匀变速|平抛|斜抛|抛体|抛出|抛射|上抛|下抛|斜面|牛顿|加速度|位移|射程|运动.*时间|末速度|弹簧|劲度|单摆|摆长|摆球|摩擦因数|卫星|轨道半径|万有引力|简谐|\b(?:projectile|thrown|launched|projected)\b/i.test(text)

  const parseResult = isModernPhysics
    ? DeterministicModernPhysicsQuestionParser.parse(document)
    : isComposite
      ? DeterministicCompositeQuestionParser.parse(document)
      : isCircuit
        ? DeterministicCircuitQuestionParser.parse(document)
        : isOptics
          ? DeterministicOpticsQuestionParser.parse(document)
          : isInduction
            ? DeterministicInductionQuestionParser.parse(document)
            : isWave
              ? DeterministicWaveQuestionParser.parse(document)
              : isElectric
                ? DeterministicElectricQuestionParser.parse(document)
                : isMagnetic
                  ? DeterministicMagneticQuestionParser.parse(document)
                  : isCollision
                    ? DeterministicCollisionQuestionParser.parse(document)
                    : isMechanics
                      ? DeterministicMechanicsQuestionParser.parse(document)
                      : null

  if (!parseResult || !parseResult.ir) {
    return {
      document,
      ir: null,
      validation: null,
      scene: null,
      simulation: null,
      observations: null,
      solution: null,
      workflowState: 'PARSE_FAILED',
      error: 'Parser returned no result',
    }
  }

  const ir = parseResult.ir
  const validation = validateSemanticIR(ir)

  if (validation.status === 'AMBIGUOUS') {
    return {
      document,
      ir,
      validation,
      scene: null,
      simulation: null,
      observations: null,
      solution: null,
      workflowState: 'AMBIGUOUS',
    }
  }
  if (validation.status === 'INVALID_SEMANTICS') {
    return {
      document,
      ir,
      validation,
      scene: null,
      simulation: null,
      observations: null,
      solution: null,
      workflowState: 'INVALID_SEMANTICS',
    }
  }
  if (validation.status === 'UNSUPPORTED_MODEL') {
    return {
      document,
      ir,
      validation,
      scene: null,
      simulation: null,
      observations: null,
      solution: null,
      workflowState: 'UNSUPPORTED_MODEL',
    }
  }

  const docId = String(document.id)
  const isCompositeModel = COMPOSITE_MODEL_IDS.has(ir.model)
  let scene: PhysicsScene

  if (ir.domain === 'mechanics' && ir.model === 'one_dimensional_collision') {
    const buildResult = buildCollisionSceneFromIR(ir, {
      sceneId: 'question-' + docId,
      questionId: docId,
    })
    scene = buildResult.scene
  } else if (ir.domain === 'mechanics') {
    const buildResult = buildMechanicsSceneFromIR(ir, {
      sceneId: 'question-' + docId,
      questionId: docId,
    })
    scene = buildResult.scene
  } else if (ir.domain === 'circuit') {
    const buildResult = buildCircuitSceneFromIR(ir, {
      sceneId: 'question-' + docId,
      questionId: docId,
    })
    scene = buildResult.scene
  } else if (ir.domain === 'optics') {
    const buildResult = buildOpticsSceneFromIR(ir, {
      sceneId: 'question-' + docId,
      questionId: docId,
    })
    scene = buildResult.scene
  } else if (ir.domain === 'induction') {
    const buildResult = buildInductionSceneFromIR(ir, {
      sceneId: 'question-' + docId,
      questionId: docId,
    })
    scene = buildResult.scene
  } else if (ir.domain === 'wave') {
    const buildResult = buildWaveSceneFromIR(ir, {
      sceneId: 'question-' + docId,
      questionId: docId,
    })
    scene = buildResult.scene
  } else if (ir.domain === 'modern_physics') {
    const buildResult = buildModernPhysicsSceneFromIR(ir, {
      sceneId: 'question-' + docId,
      questionId: docId,
    })
    scene = buildResult.scene
  } else {
    /* Composite is matched on the MODEL, not the domain: a crossed-field question
       can be tagged electromagnetic/electric/magnetic, and only the composite
       engine models more than one force at a time. */
    const buildResult = isCompositeModel
      ? buildCompositeSceneFromIR(ir, { sceneId: 'question-' + docId, questionId: docId })
      : ir.domain === 'electric'
        ? ir.model === 'point_charge_electrostatic_field'
          ? buildPointChargeSceneFromIR(ir, { sceneId: 'question-' + docId, questionId: docId })
          : ir.model === 'charged_particle_bounded_electric_field'
            ? buildParallelPlateSceneFromIR(ir, { sceneId: 'question-' + docId, questionId: docId })
            : buildElectricSceneFromIR(ir, { sceneId: 'question-' + docId, questionId: docId })
        : buildSceneFromIR(ir, { sceneId: 'question-' + docId, questionId: docId })
    scene = buildResult.scene
  }

  const entry = questionEngine(ir.domain, ir.model)

  /* The ElectricRegionEngine models the bounded field directly — it requires the
     scene's regions, boundaries, and region-bound field to be intact, because
     the field is zero outside the region and plates terminate the trajectory.
     Do NOT strip them (the earlier workaround fed a regionless scene to the
     unbounded engine, which cannot model bounded fields or produce transition
     events). */
  const support = entry?.engine.canHandle(scene)
  if (!entry || !support?.supported) {
    return {
      document,
      ir,
      validation,
      scene,
      simulation: null,
      observations: null,
      solution: null,
      workflowState: 'UNSUPPORTED_MODEL',
      error: 'Engine cannot handle scene',
    }
  }

  let simulation = simulateScene(scene, entry, 'sim-' + docId, 'trace-' + docId).simulation

  if (isCompositeModel) {
    /* The apparatus checks (selection condition, deflection radius) live in the
       composite verifier, not in the engine's law checks. Append them so 验证详情
       and the mistake-diagnosis evidence can cite them; the STATUS is untouched
       because an apparatus check is a readout — v ≠ E/B fails the selection
       condition while the physics stays correct. */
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

  if (simulation.verification.status === 'failed') {
    return {
      document,
      ir,
      validation,
      scene,
      simulation,
      observations: null,
      solution: null,
      workflowState: 'VERIFICATION_FAILED',
    }
  }

  /* Counterfactual guard: a stem may CLAIM an outcome the engine disproves.
     These are warnings, not gates — the asked quantities can still be correct —
     but the contradiction must reach the issues list (agent render, solve trace)
     instead of passing silently. See tests/counterfactual-questions.test.ts. */
  const postWarnings = collectClaimContradictions(text, ir, simulation, isCompositeModel)

  let observations:
    | ObservationRuntimeState
    | MechanicsObservationRuntimeState
    | ElectricObservationRuntimeState
    | CompositeObservationRuntimeState
    | CircuitObservationRuntimeState
    | OpticsObservationRuntimeState
    | InductionObservationRuntimeState
    | WaveObservationRuntimeState
    | ModernObservationRuntimeState
    | null
  if (isCompositeModel) {
    observations = observeCompositeScene({ scene, simulation })
  } else if (ir.domain === 'mechanics') {
    observations = observeMechanicsScene({ scene, simulation })
  } else if (ir.domain === 'circuit') {
    observations = observeCircuitScene({ scene, simulation })
  } else if (ir.domain === 'optics') {
    observations = observeOpticsScene({ scene, simulation })
  } else if (ir.domain === 'induction') {
    observations = observeInductionScene({ scene, simulation })
  } else if (ir.domain === 'wave') {
    observations = observeWaveScene({ scene, simulation })
  } else if (ir.domain === 'modern_physics') {
    observations = observeModernPhysicsScene({ scene, simulation })
  } else if (ir.domain === 'electric') {
    observations = observeElectricScene({ scene, simulation })
  } else {
    observations = observeMagneticScene({ scene, simulation })
  }

  const solution =
    ir.domain === 'modern_physics'
      ? buildModernPhysicsSolution(simulation, ir)
      : isCompositeModel
        ? buildCompositeSolution(scene, simulation, ir)
        : buildSolution(simulation, ir, scene)
  /* Exam-format 代入 row: fill it from the stated knowns once for every
     domain rather than teaching each builder to repeat itself. */
  attachSubstitutions(solution.steps, ir.knowns)
  return {
    document,
    ir,
    validation:
      postWarnings.length === 0
        ? validation
        : { ...validation, issues: [...validation.issues, ...postWarnings] },
    scene,
    simulation,
    observations,
    solution,
    workflowState: 'READY',
  }
}

/** Relative tolerance for "stated reading agrees with the engine" — 2% absorbs
 * display rounding in a stem without excusing a wrong claim. */
const READING_RELATIVE_TOLERANCE = 0.02

const derivedScalar = (simulation: SimulationResult, key: string): number | undefined => {
  for (const quantity of simulation.derivedQuantities) {
    if (quantity.key !== key || 'vector' in quantity.value) continue
    return quantity.value.value
  }
  return undefined
}

/**
 * Warnings for stems whose stated claims the simulated physics disproves.
 * Today this covers the two claim shapes the counterfactual suite exercises:
 *
 * - a selector stem that claims undeflected passage while v ≠ E/B (the
 *   apparatus check `velocity_selection_condition` is a readout by design —
 *   偏大/偏小 questions legitimately deflect — but a stem that CLAIMS straight
 *   passage and defies it is self-contradictory);
 * - a circuit stem that states an ammeter reading the network's own laws
 *   refute (the scene builder ignores stated readings, so the engine computes
 *   truth from the topology — the mismatch is the signal).
 *
 * Stated-measurement claims of other shapes (e.g. a spectrometer's 「测得
 * 半径 r = …」) are known gaps, pinned in the counterfactual suite rather
 * than half-checked here.
 */
function collectClaimContradictions(
  text: string,
  ir: PhysicsSemanticIR,
  simulation: SimulationResult,
  isCompositeModel: boolean,
): QuestionParseIssue[] {
  const warnings: QuestionParseIssue[] = []

  if (isCompositeModel && UNDEFLECTED_SIGNAL.test(text)) {
    const selection = simulation.verification.checks.find(
      (check) => check.id === 'velocity_selection_condition',
    )
    if (selection !== undefined && !selection.passed) {
      warnings.push({
        code: 'PASSAGE_CLAIM_CONTRADICTED',
        severity: 'warning',
        message:
          '题面声称粒子不偏转/沿直线通过，但 v ≠ E/B：电场力与洛伦兹力不能抵消，粒子在该速度下必然偏转。请核对题面数值；答案以引擎计算的受力为准。',
      })
    }
  }

  if (ir.domain === 'circuit') {
    const statedCurrent = ir.knowns.find((known) => known.key === 'current')
    const computedCurrent = derivedScalar(simulation, 'main_current')
    if (
      statedCurrent !== undefined &&
      computedCurrent !== undefined &&
      Math.abs(statedCurrent.value - computedCurrent) >
        READING_RELATIVE_TOLERANCE * Math.max(Math.abs(computedCurrent), 1e-12)
    ) {
      warnings.push({
        code: 'STATED_READING_INCONSISTENT',
        severity: 'warning',
        message: `题面声称的电流表读数 ${statedCurrent.value} A 与电路定律计算值 ${computedCurrent} A 矛盾（欧姆定律 I = U/R）。答案以引擎计算值为准；请核对题面。`,
      })
    }
  }

  return warnings
}

const COMPOSITE_MODEL_IDS: ReadonlySet<string> = new Set([
  'velocity_selector',
  'mass_spectrometer',
  'cyclotron',
  'charged_particle_composite_field',
])

function scalarOf(derived: readonly DerivedQuantity[], key: string): number | undefined {
  const entry = derived.find((candidate) => candidate.key === key)
  if (entry === undefined || 'vector' in entry.value) return undefined
  return entry.value.value
}

function buildCyclotronSolution(
  simulation: SimulationResult,
  ir: PhysicsSemanticIR,
): QuestionSolution {
  const steps: QuestionSolutionStep[] = [
    {
      index: 1,
      title: '磁场决定回旋频率',
      description: '匀强磁场提供向心力，回旋周期 T = 2πm/(|q|B) 与速度无关。',
    },
    {
      index: 2,
      title: '加速缝隙每个半周期反向',
      description: '时变电场在粒子每次到达缝隙时反向，使其每半圈获得 qV 的能量。',
    },
    {
      index: 3,
      title: '达到 D 形盒半径时提取',
      description: '最大速度由半径封顶：vmax = |q|BR/m。',
    },
  ]
  const results: QuestionSolution['results'] = {}
  const period = scalarOf(simulation.derivedQuantities, 'cyclotron_period')
  const maxSpeed = scalarOf(simulation.derivedQuantities, 'max_speed')
  const maxEnergy = scalarOf(simulation.derivedQuantities, 'max_kinetic_energy')
  const count = scalarOf(simulation.derivedQuantities, 'acceleration_count')
  if (period !== undefined) {
    results['period'] = { symbol: 'T', label: '回旋周期', value: fmt(period), unit: 's' }
  }
  if (maxSpeed !== undefined && ir.targets.includes('final_velocity')) {
    results['final_velocity'] = {
      symbol: 'vmax',
      label: '末速度',
      value: fmt(maxSpeed),
      unit: 'm/s',
    }
  }
  if (maxEnergy !== undefined) {
    results['max_kinetic_energy'] = {
      symbol: 'Kmax',
      label: '最大动能',
      value: fmt(maxEnergy),
      unit: 'J',
    }
    if (ir.targets.includes('kinetic_energy')) {
      results['kinetic_energy'] = {
        symbol: 'Kmax',
        label: '最大动能',
        value: fmt(maxEnergy),
        unit: 'J',
      }
    }
  }
  if (count !== undefined && ir.targets.includes('acceleration_count')) {
    results['acceleration_count'] = {
      symbol: 'N',
      label: '加速次数',
      value: String(count),
      unit: '',
    }
  }
  steps.push({
    index: steps.length + 1,
    title: '读取已验证的时变场模型结果',
    description: `Composite Engine 验证状态 ${simulation.verification.status}：缝隙场按半周期反向，每次同步穿越增加 qV，最大速度受 D 形盒半径限制。`,
  })
  return {
    steps,
    results,
    derivationFormulas: [
      { id: 'cyclotron-period', expression: 'T = 2πm / (|q|B)' },
      { id: 'cyclotron-gap', expression: 'ΔK = qV per crossing' },
      { id: 'cyclotron-max-speed', expression: 'vmax = |q|BR / m' },
      { id: 'cyclotron-max-energy', expression: 'Kmax = q²B²R² / (2m)' },
    ],
  }
}

/**
 * Structured solution for a composite-field question.
 *
 * The narrative is fixed and pedagogical — decide the electric force direction,
 * then the Lorentz force direction, then the balance condition — but every NUMBER
 * comes from the simulation's derived quantities or from the composite verifier.
 * Nothing here evaluates `v = E/B`: the formula is shown as the reasoning a
 * student writes down, while the value quoted next to it is the engine's.
 */
function buildCompositeSolution(
  scene: PhysicsScene,
  simulation: SimulationResult,
  ir: PhysicsSemanticIR,
): QuestionSolution {
  if (ir.model === 'cyclotron') return buildCyclotronSolution(simulation, ir)
  const steps: QuestionSolutionStep[] = []
  const results: QuestionSolution['results'] = {}
  const derivationFormulas: FormulaRef[] = []

  /* Read the derived set from a frame where a field ACTS, not from the end of the
     run. A region-bound apparatus ends with the particle outside every region,
     where every force reads zero — quoting that frame would report "电场力 = 0" for
     a working selector. Global-field scenes have no such frame and fall back to
     the engine's end-of-run set, which is the same thing there. */
  const activeDerived = ((): readonly DerivedQuantity[] => {
    for (const state of simulation.states) {
      const nonZero = state.derived.some((entry) => {
        if (entry.key !== 'electric_force_magnitude' && entry.key !== 'magnetic_force_magnitude') {
          return false
        }
        return !('vector' in entry.value) && Math.abs((entry.value as Quantity).value) > 0
      })
      if (nonZero) return state.derived
    }
    return simulation.derivedQuantities
  })()

  const scalar = (key: string): number | undefined => {
    const entry =
      activeDerived.find((candidate) => candidate.key === key) ??
      simulation.derivedQuantities.find((candidate) => candidate.key === key)
    if (entry === undefined || 'vector' in entry.value) return undefined
    return (entry.value as Quantity).value
  }

  const report = reportCompositeSelection(scene, simulation)
  const apparatus = verifyCompositeApparatus(scene, simulation)
  const selectionCheck = apparatus.checks.find(
    (check) => check.id === 'velocity_selection_condition',
  )
  const deflectionCheck = apparatus.checks.find(
    (check) => check.id === 'magnetic_deflection_radius_defined',
  )

  const isSelector = ir.model === 'velocity_selector' || ir.model === 'mass_spectrometer'

  steps.push({
    index: steps.length + 1,
    title: '判断电场力方向',
    description:
      ir.chargeSign === 'negative'
        ? '负电荷受到的电场力与电场方向相反，F_E = qE 沿 -E 方向。'
        : '正电荷受到的电场力与电场方向相同，F_E = qE 沿 E 方向。',
  })
  steps.push({
    index: steps.length + 1,
    title: '判断洛伦兹力方向',
    description:
      '洛伦兹力 F_B = qv×B 垂直于速度和磁场，方向由左手/右手定则与电荷符号共同决定；它永不做功。',
  })

  if (isSelector) {
    steps.push({
      index: steps.length + 1,
      title: '写出平衡条件',
      description: '粒子沿直线通过要求两力等大反向：|qE| = |qvB|，即 v = E/B。',
    })
  } else {
    steps.push({
      index: steps.length + 1,
      title: '叠加为合力',
      description: '三个力矢量相加：ΣF = qE + qv×B + mg，加速度 a = ΣF/m 随速度变化。',
    })
  }

  /* Engine result. Each row is a derived quantity the engine published. */
  const electricForce = scalar('electric_force_magnitude')
  const magneticForce = scalar('magnetic_force_magnitude')
  const netForce = scalar('net_force_magnitude')
  const selected = report.selectedVelocity ?? scalar('selected_velocity')
  /* The deflection radius and period describe the MAGNETIC-ONLY region, so they
     come from the apparatus verifier, which evaluated them on that frame. Inside a
     crossed-field region the gyro radius is drift-dominated and describes a cycloid
     loop, not the spectrometer arc a question asks about. */
  const deflectionDetails = deflectionCheck?.details as
    { radius?: number; period?: number } | undefined
  const gyro = deflectionDetails?.radius ?? scalar('gyro_radius')
  const period = deflectionDetails?.period ?? scalar('cyclotron_period')
  const speed = scalar('speed')
  const kinetic = scalar('kinetic_energy')

  const engineRows: string[] = []
  if (electricForce !== undefined) {
    results['electric_force'] = {
      symbol: 'F_E',
      label: '电场力',
      value: fmt(electricForce),
      unit: 'N',
    }
    engineRows.push(`|F_E| = ${fmt(electricForce)} N`)
  }
  if (magneticForce !== undefined) {
    results['magnetic_force'] = {
      symbol: 'F_B',
      label: '洛伦兹力',
      value: fmt(magneticForce),
      unit: 'N',
    }
    engineRows.push(`|F_B| = ${fmt(magneticForce)} N`)
  }
  if (netForce !== undefined) {
    results['net_force'] = { symbol: 'ΣF', label: '合力', value: fmt(netForce), unit: 'N' }
    engineRows.push(`|ΣF| = ${fmt(netForce)} N`)
  }
  if (selected !== undefined) {
    results['selected_velocity'] = {
      symbol: 'v',
      label: '选择速度',
      value: fmt(selected),
      unit: 'm/s',
    }
    engineRows.push(`v = E/B = ${fmt(selected)} m/s`)
  }
  if (gyro !== undefined) {
    results['radius'] = { symbol: 'r', label: '轨道半径', value: fmt(gyro), unit: 'm' }
    engineRows.push(`r = ${fmt(gyro)} m`)
  }
  if (period !== undefined) {
    results['period'] = { symbol: 'T', label: '回旋周期', value: fmt(period), unit: 's' }
    engineRows.push(`T = ${fmt(period)} s`)
  }
  if (speed !== undefined && ir.targets.includes('final_velocity')) {
    results['final_velocity'] = { symbol: 'v', label: '末速度', value: fmt(speed), unit: 'm/s' }
  }
  if (kinetic !== undefined && ir.targets.includes('kinetic_energy')) {
    results['kinetic_energy'] = { symbol: 'K', label: '动能', value: fmt(kinetic), unit: 'J' }
  }

  /* q/m is only reported when the question asks for it, and only from quantities
     the engine published — never re-derived from the question text. */
  if (ir.targets.includes('mass_charge_ratio')) {
    const charge = scene.particles[0]?.charge?.value
    const mass = scene.particles[0]?.mass.value
    if (charge !== undefined && mass !== undefined && mass !== 0) {
      const ratio = Math.abs(charge) / mass
      results['mass_charge_ratio'] = {
        symbol: 'q/m',
        label: '荷质比',
        value: fmt(ratio),
        unit: 'C/kg',
      }
      steps.push({
        index: steps.length + 1,
        title: 'q/m = v / (rB)',
        description: '由磁偏转区的半径关系 r = mv/(qB) 变形得到，数值取自场景与引擎结果。',
        resultSymbol: 'q/m',
        resultValue: fmt(ratio),
        resultUnit: 'C/kg',
      })
    }
  }

  steps.push({
    index: steps.length + 1,
    title: '读取已验证的引擎结果',
    description:
      engineRows.length > 0
        ? engineRows.join('；')
        : '结果来自 Composite SimulationResult（F = qE + qv×B + mg 分段解析）。',
  })

  /* Verifier step. The selection condition is a readout: it can legitimately read
     FAIL, which means the beam deflects — not that the simulation is wrong. */
  if (selectionCheck !== undefined) {
    steps.push({
      index: steps.length + 1,
      title: selectionCheck.passed ? '验证：速度选择条件成立' : '验证：速度选择条件不成立',
      description:
        selectionCheck.message ??
        (selectionCheck.passed ? '两力抵消，粒子直线通过。' : '两力未抵消，粒子发生偏转。'),
    })
    results['selection_condition'] = {
      symbol: '',
      label: '速度选择条件',
      value: selectionCheck.passed ? '成立（直线通过）' : '不成立（发生偏转）',
      unit: '',
    }
  } else {
    steps.push({
      index: steps.length + 1,
      title: '验证：复合场定律检查',
      description: `引擎验证状态 ${simulation.verification.status}：合力为三力矢量和、洛伦兹力不做功、能量一致。`,
    })
  }

  derivationFormulas.push(
    { id: 'composite-force', expression: 'ΣF = qE + qv×B + mg' },
    { id: 'composite-selector', expression: 'v = E / B' },
  )
  if (gyro !== undefined) {
    derivationFormulas.push({ id: 'composite-radius', expression: 'r = mv / (|q|B)' })
  }
  if (period !== undefined) {
    derivationFormulas.push({ id: 'composite-period', expression: 'T = 2πm / (|q|B)' })
  }
  if (report.evaluated) {
    derivationFormulas.push({ id: 'composite-balance', expression: '|qE| = |qvB|' })
  }

  return { steps, results, derivationFormulas }
}

function buildModernPhysicsSolution(
  simulation: SimulationResult,
  ir: PhysicsSemanticIR,
): QuestionSolution {
  const results: QuestionSolution['results'] = {}
  const steps: QuestionSolutionStep[] = [
    {
      index: 1,
      title: '计算单个光子能量',
      description: 'E = hf = hc/λ；光强只改变光子数，不改变每个光子的能量。',
    },
    {
      index: 2,
      title: '应用爱因斯坦光电方程',
      description: '发生光电效应时 hf = W + Kmax；低于截止频率时 Kmax = 0，不产生光电子。',
    },
    {
      index: 3,
      title: '读取遏止电压与光电流',
      description: 'eUs = Kmax；在单光子假设下 I = ηeIA/(hf)。',
    },
  ]
  const photonEnergy = scalarOf(simulation.derivedQuantities, 'photon_energy')
  const thresholdFrequency = scalarOf(simulation.derivedQuantities, 'threshold_frequency')
  const thresholdWavelength = scalarOf(simulation.derivedQuantities, 'threshold_wavelength')
  const maxKinetic = scalarOf(simulation.derivedQuantities, 'max_kinetic_energy')
  const stopping = scalarOf(simulation.derivedQuantities, 'stopping_potential')
  const current = scalarOf(simulation.derivedQuantities, 'photocurrent')
  const emits = scalarOf(simulation.derivedQuantities, 'emits_photoelectrons')

  if (photonEnergy !== undefined && ir.targets.includes('photon_energy')) {
    results['photon_energy'] = {
      symbol: 'E',
      label: '光子能量',
      value: fmt(photonEnergy),
      unit: 'J',
    }
  }
  if (thresholdFrequency !== undefined && ir.targets.includes('threshold_frequency')) {
    results['threshold_frequency'] = {
      symbol: 'f0',
      label: '截止频率',
      value: fmt(thresholdFrequency),
      unit: 'Hz',
    }
  }
  if (thresholdWavelength !== undefined && ir.targets.includes('threshold_wavelength')) {
    results['threshold_wavelength'] = {
      symbol: 'λ0',
      label: '截止波长',
      value: fmt(thresholdWavelength),
      unit: 'm',
    }
  }
  if (maxKinetic !== undefined && ir.targets.includes('max_kinetic_energy')) {
    results['max_kinetic_energy'] = {
      symbol: 'Kmax',
      label: '最大初动能',
      value: fmt(maxKinetic),
      unit: 'J',
    }
  }
  if (stopping !== undefined && ir.targets.includes('stopping_potential')) {
    results['stopping_potential'] = {
      symbol: 'Us',
      label: '遏止电压',
      value: fmt(stopping),
      unit: 'V',
    }
  }
  if (current !== undefined && ir.targets.includes('photocurrent')) {
    results['photocurrent'] = {
      symbol: 'I',
      label: '光电流',
      value: fmt(current),
      unit: 'A',
    }
  }
  if (emits !== undefined && ir.targets.includes('emits_photoelectrons')) {
    results['emits_photoelectrons'] = {
      symbol: '',
      label: '是否发生光电效应',
      value: emits > 0 ? '发生' : '不发生',
      unit: '',
    }
  }
  steps.push({
    index: steps.length + 1,
    title: '读取已验证的现代物理引擎结果',
    description: `Modern Physics Engine 验证状态 ${simulation.verification.status}：单光子光电方程、截止条件和遏止电压关系均已检查。`,
  })
  return {
    steps,
    results,
    derivationFormulas: [
      { id: 'photoelectric-energy', expression: 'E = hf = hc/λ' },
      { id: 'photoelectric-equation', expression: 'Kmax = hf − W' },
      { id: 'photoelectric-stopping', expression: 'eUs = Kmax' },
    ],
  }
}

function buildSolution(
  simulation: SimulationResult,
  ir: PhysicsSemanticIR,
  scene: PhysicsScene,
): QuestionSolution {
  const dq = simulation.derivedQuantities
  const steps: QuestionSolutionStep[] = []
  const results: QuestionSolution['results'] = {}
  const derivationFormulas: FormulaRef[] = []
  if (ir.domain === 'magnetic') {
    steps.push({
      index: steps.length + 1,
      title: '洛伦兹力提供向心力',
      description: '带电粒子在匀强磁场中做匀速圆周运动，洛伦兹力等于向心力。',
    })
    steps.push({
      index: steps.length + 1,
      title: 'qvB = mv²/r',
      description: '洛伦兹力 F = qvB，向心力 F = mv²/r，两者相等。',
    })

    const force = dq.find((d) => d.key === 'lorentz_force_magnitude')
    if (force && !('vector' in force.value)) {
      const val = (force.value as Quantity).value
      results['force'] = { symbol: 'F', label: '洛伦兹力', value: fmt(val), unit: 'N' }
      steps.push({
        index: steps.length + 1,
        title: 'F = |q|vB',
        resultSymbol: 'F',
        resultValue: fmt(val),
        resultUnit: 'N',
        description: '',
      })
    }

    const radius = dq.find((d) => d.key === 'cyclotron_radius')
    if (radius && !('vector' in radius.value)) {
      const val = (radius.value as Quantity).value
      results['radius'] = {
        symbol: 'R',
        label: '轨道半径',
        value: (val * 100).toFixed(2),
        unit: 'cm',
      }
      steps.push({
        index: steps.length + 1,
        title: 'R = mv / |q|B',
        resultSymbol: 'R',
        resultValue: (val * 100).toFixed(2),
        resultUnit: 'cm',
        description: '',
      })
    }

    const period = dq.find((d) => d.key === 'cyclotron_period')
    if (period && !('vector' in period.value)) {
      const val = (period.value as Quantity).value
      results['period'] = { symbol: 'T', label: '运动周期', value: fmt(val), unit: 's' }
      steps.push({
        index: steps.length + 1,
        title: 'T = 2πm / |q|B',
        resultSymbol: 'T',
        resultValue: fmt(val),
        resultUnit: 's',
        description: '',
      })
    }

    derivationFormulas.push(
      { id: 'f-lorentz', expression: 'F = |q|vB' },
      { id: 'f-radius', expression: 'r = mv / (|q|B)' },
      { id: 'f-period', expression: 'T = 2πm / (|q|B)' },
    )
  } else if (ir.domain === 'electric') {
    const requested = (target: PhysicsSemanticIR['targets'][number]): boolean =>
      ir.targets.includes(target)
    const appendScalar = (
      target: PhysicsSemanticIR['targets'][number],
      derivedKey: string,
      symbol: string,
      label: string,
      unit: string,
      formula: string,
    ): void => {
      if (!requested(target)) return
      const derived = dq.find((entry) => entry.key === derivedKey)
      if (derived === undefined || 'vector' in derived.value) return
      const value = (derived.value as Quantity).value
      results[target] = { symbol, label, value: fmt(value), unit }
      steps.push({
        index: steps.length + 1,
        title: formula,
        description: '',
        resultSymbol: symbol,
        resultValue: fmt(value),
        resultUnit: unit,
      })
    }

    if (ir.model === 'point_charge_electrostatic_field') {
      const multiSource = ir.sourceCharges !== undefined && ir.sourceCharges.length >= 2
      steps.push({
        index: steps.length + 1,
        title: multiSource ? '建立多源点电荷电场模型' : '建立点电荷电场模型',
        description: multiSource
          ? '多个点电荷各自按库仑定律产生电场，合场为各源电场的矢量叠加 E = Σ kqᵢ r̂ᵢ / rᵢ²。'
          : '静止点电荷产生球对称电场 E = kq/r²，试探电荷受力 F = qE。',
      })
      steps.push({
        index: steps.length + 1,
        title: '读取验证后的引擎结果',
        description: '电场强度与电场力来自点电荷 Electric SimulationResult。',
      })
      appendScalar(
        'electric_field',
        'electric_field_magnitude',
        'E',
        '电场强度',
        'V/m',
        multiSource ? 'E = Σ kqᵢ / rᵢ²' : 'E = kq / r²',
      )
      appendScalar('electric_force', 'electric_force_magnitude', 'F', '电场力', 'N', 'F = qE')
      if (requested('electric_field_direction')) {
        const direction = multiSource
          ? '多源电场无单一方向，方向由合场流线决定'
          : ir.chargeSign === 'negative'
            ? '指向电荷（向内）'
            : '背离电荷（向外）'
        results['electric_field_direction'] = {
          symbol: '',
          label: '电场方向',
          value: direction,
          unit: '',
        }
        steps.push({
          index: steps.length + 1,
          title: multiSource ? '方向由合场流线决定' : '方向由源电荷符号决定',
          description: direction,
        })
      }
      derivationFormulas.push(
        { id: 'electric-field', expression: multiSource ? 'E = Σ kqᵢ / rᵢ²' : 'E = kq / r²' },
        { id: 'electric-force', expression: 'F = qE' },
      )
    } else if (ir.model === 'charged_particle_bounded_electric_field') {
      steps.push({
        index: steps.length + 1,
        title: '建立平行板电场模型',
        description: '平行板电容器产生有界匀强电场，粒子在板间做类平抛运动：水平匀速、竖直匀加速。',
      })
      steps.push({
        index: steps.length + 1,
        title: '读取验证后的引擎结果',
        description: '运动学与能量结果来自 Electric SimulationResult（有界电场等效匀强场解析）。',
      })

      appendScalar('electric_force', 'electric_force_magnitude', 'F', '电场力', 'N', 'F = |qE|')
      appendScalar('acceleration', 'acceleration_magnitude', 'a', '加速度', 'm/s²', 'a = |qE| / m')
      appendScalar('final_velocity', 'speed', 'v', '末速度', 'm/s', 'v = v0 + at')
      appendScalar('kinetic_energy', 'kinetic_energy', 'K', '动能', 'J', 'K = 0.5m|v|²')
      appendScalar(
        'kinetic_energy_change',
        'kinetic_energy_change',
        'ΔK',
        '动能变化',
        'J',
        'ΔK = W',
      )
      appendScalar(
        'work_by_electric_field',
        'work_by_electric_field',
        'W',
        '电场力做功',
        'J',
        'W = -ΔU',
      )

      if (requested('deflection') || requested('displacement')) {
        /* The engine publishes `deflection` = y at field exit — the value the
         carded formula y = 0.5·(qE/m)·t² actually describes. displacement.y at
         query time includes the post-exit uniform drift and answers ~2.8× too
         large; only reach for it when the engine never published deflection. */
        const published = dq.find((entry) => entry.key === 'deflection')
        const publishedY =
          published !== undefined && !('vector' in published.value)
            ? Math.abs((published.value as Quantity).value)
            : undefined
        const displacement = dq.find((entry) => entry.key === 'displacement_vector')
        const driftedY =
          displacement !== undefined && 'vector' in displacement.value
            ? Math.abs((displacement.value as QuantityVector<'length'>).vector.y)
            : undefined
        const deflectionY = publishedY ?? driftedY
        if (deflectionY !== undefined) {
          results['deflection'] = {
            symbol: 'y',
            label: '偏转距离',
            value: fmt(deflectionY),
            unit: 'm',
          }
          steps.push({
            index: steps.length + 1,
            title: 'y = 0.5 × (qE/m) × t²',
            description: '偏转距离为离开电场时的竖直位移，t 为穿越板长的时间 L/v0。',
            resultSymbol: 'y',
            resultValue: fmt(deflectionY),
            resultUnit: 'm',
          })
        }
      }
      if (requested('exit_velocity')) {
        const speed = dq.find((entry) => entry.key === 'speed')
        if (speed !== undefined && !('vector' in speed.value)) {
          const val = (speed.value as Quantity).value
          results['exit_velocity'] = {
            symbol: 'v',
            label: '离开速度',
            value: fmt(val),
            unit: 'm/s',
          }
          steps.push({
            index: steps.length + 1,
            title: 'v = √(v0² + (at)²)',
            description: '离开电场时的合速度大小。',
            resultSymbol: 'v',
            resultValue: fmt(val),
            resultUnit: 'm/s',
          })
        }
      }
      if (requested('plate_hit_time')) {
        const hitTime = dq.find((entry) => entry.key === 'hit_time_in_field')
        if (hitTime !== undefined && !('vector' in hitTime.value)) {
          const val = (hitTime.value as Quantity).value
          results['plate_hit_time'] = { symbol: 't', label: '打板时间', value: fmt(val), unit: 's' }
          steps.push({
            index: steps.length + 1,
            title: 't = √(2·(d/2) / a)',
            description:
              '从进入电场起计时：粒子沿两板中线射入，竖直方向由静止匀加速，打到极板时竖直位移为 d/2；该时刻由引擎在场区内求得。',
            resultSymbol: 't',
            resultValue: fmt(val),
            resultUnit: 's',
          })
        } else {
          steps.push({
            index: steps.length + 1,
            title: '粒子未打到极板',
            description:
              '引擎模拟中粒子在到达极板前已飞出场区（偏转距离不超过板间距/2），因此不存在打板时间。',
          })
        }
      }
      derivationFormulas.push(
        { id: 'electric-force', expression: 'F = qE' },
        { id: 'electric-acceleration', expression: 'a = qE / m' },
        { id: 'electric-deflection', expression: 'y = 0.5 × a × t², t = L / v0' },
        { id: 'electric-exit-velocity', expression: 'v = √(v0² + (at)²)' },
        { id: 'electric-energy', expression: 'ΔK = W = qE·y' },
      )
    } else {
      steps.push({
        index: steps.length + 1,
        title: '建立匀强电场运动模型',
        description: '电场力恒定，粒子满足 F = qE 与 a = F/m。',
      })
      steps.push({
        index: steps.length + 1,
        title: '读取验证后的引擎结果',
        description: '运动学、电势与能量结果来自同一 Electric SimulationResult。',
      })

      appendScalar('electric_force', 'electric_force_magnitude', 'F', '电场力', 'N', 'F = |qE|')
      appendScalar('acceleration', 'acceleration_magnitude', 'a', '加速度', 'm/s²', 'a = |qE| / m')
      appendScalar('final_velocity', 'speed', 'v', '末速度', 'm/s', 'v = v0 + at')
      appendScalar(
        'electric_potential_change',
        'electric_potential_change',
        'Δφ',
        '电势变化',
        'V',
        'Δφ = -E · Δr',
      )
      appendScalar(
        'electric_potential_energy_change',
        'electric_potential_energy_change',
        'ΔU',
        '电势能变化',
        'J',
        'ΔU = qΔφ',
      )
      appendScalar(
        'work_by_electric_field',
        'work_by_electric_field',
        'W',
        '电场力做功',
        'J',
        'W = -ΔU',
      )
      appendScalar('kinetic_energy', 'kinetic_energy', 'K', '动能', 'J', 'K = 0.5m|v|²')
      appendScalar(
        'kinetic_energy_change',
        'kinetic_energy_change',
        'ΔK',
        '动能变化',
        'J',
        'ΔK = W',
      )

      if (requested('displacement')) {
        const displacement = dq.find((entry) => entry.key === 'displacement_vector')
        if (displacement !== undefined && 'vector' in displacement.value) {
          const vector = (displacement.value as QuantityVector<'length'>).vector
          const value = `(${fmt(vector.x)}, ${fmt(vector.y)})`
          results['displacement'] = { symbol: 'Δr', label: '位移', value, unit: 'm' }
          steps.push({
            index: steps.length + 1,
            title: 'Δr = v0t + 0.5at²',
            description: '',
            resultSymbol: 'Δr',
            resultValue: value,
            resultUnit: 'm',
          })
        }
      }
      if (requested('trajectory')) {
        steps.push({
          index: steps.length + 1,
          title: 'r(t) = r0 + v0t + 0.5at²',
          description: '轨迹由已验证的逐帧 SimulationState 投影。',
        })
      }
      derivationFormulas.push(
        { id: 'electric-force', expression: 'F = qE' },
        { id: 'electric-acceleration', expression: 'a = qE / m' },
        { id: 'electric-kinematics', expression: 'r = r0 + v0t + 0.5at²; v = v0 + at' },
        { id: 'electric-potential', expression: 'Δφ = -E · Δr; ΔU = qΔφ' },
        { id: 'electric-energy', expression: 'ΔK = W = -ΔU' },
      )
    }
  } else if (ir.domain === 'mechanics') {
    const model = ir.model
    if (model === 'one_dimensional_collision') {
      /* The bench reports the state after the impact: both bodies' velocities
         in the final time sample, and the totals that make energy loss the
         difference between the two. */
      steps.push({
        index: steps.length + 1,
        title: '一维碰撞',
        description: '动量守恒；机械能损失取决于恢复系数',
      })
      const finalStates = simulation.states?.at(-1)?.objects ?? []
      const velocityOf = (id: string): number | undefined => {
        const body = finalStates.find(object => object.id === id)
        const velocity = body?.velocity
        if (velocity === undefined || !('vector' in velocity)) return undefined
        return (velocity as QuantityVector<'velocity'>).vector.x
      }
      const va = velocityOf('body_a')
      const vb = velocityOf('body_b')
      if (va !== undefined) {
        results['velocity_a'] = { symbol: 'v₁′', label: 'A 碰后速度', value: va.toFixed(2), unit: 'm/s' }
        steps.push({
          index: steps.length + 1,
          title: 'v₁′',
          resultSymbol: 'v₁′',
          resultValue: va.toFixed(2),
          resultUnit: 'm/s',
          description: '',
        })
      }
      if (vb !== undefined) {
        results['velocity_b'] = { symbol: 'v₂′', label: 'B 碰后速度', value: vb.toFixed(2), unit: 'm/s' }
      }
      /* A perfectly inelastic collision leaves both at the same speed; that
         common value is what 求共同速度 asks for. */
      if (va !== undefined && vb !== undefined && Math.abs(va - vb) < 1e-9) {
        results['common_velocity'] = { symbol: 'v', label: '共同速度', value: va.toFixed(2), unit: 'm/s' }
      }
      const energy = dq.find(d => d.key === 'total_kinetic_energy')
      if (energy !== undefined && !('vector' in energy.value)) {
        const after = (energy.value as Quantity).value
        const bodies = ir.collisionBodies ?? []
        const before = bodies.reduce((sum, body) => sum + 0.5 * body.mass * body.velocity ** 2, 0)
        const loss = before - after
        results['energy_loss'] = { symbol: 'ΔE', label: '机械能损失', value: loss.toFixed(2), unit: 'J' }
        steps.push({
          index: steps.length + 1,
          title: 'ΔE = E前 − E后',
          resultSymbol: 'ΔE',
          resultValue: loss.toFixed(2),
          resultUnit: 'J',
          description: '',
        })
      }
      derivationFormulas.push({ id: 'f-momentum', expression: 'm₁v₁ + m₂v₂ = m₁v₁′ + m₂v₂′' })
    } else if (model === 'uniformly_accelerated_motion') {
      steps.push({
        index: steps.length + 1,
        title: '匀变速直线运动',
        description: 'v = v0 + at, s = v0*t + 0.5*a*t²',
      })
      const finalV = dq.find((d) => d.key === 'final_velocity')
      if (finalV && !('vector' in finalV.value)) {
        const val = (finalV.value as Quantity).value
        results['final_velocity'] = {
          symbol: 'v',
          label: '末速度',
          value: val.toFixed(2),
          unit: 'm/s',
        }
        steps.push({
          index: steps.length + 1,
          title: 'v = v0 + at',
          resultSymbol: 'v',
          resultValue: val.toFixed(2),
          resultUnit: 'm/s',
          description: '',
        })
      }
      const disp = dq.find((d) => d.key === 'displacement')
      if (disp && 'vector' in disp.value) {
        const val = (disp.value as QuantityVector<'length'>).vector
        const mag = Math.hypot(val.x, val.y, val.z)
        results['displacement'] = { symbol: 's', label: '位移', value: mag.toFixed(2), unit: 'm' }
        steps.push({
          index: steps.length + 1,
          title: 's = v0*t + 0.5*a*t²',
          resultSymbol: 's',
          resultValue: mag.toFixed(2),
          resultUnit: 'm',
          description: '',
        })
      }
      derivationFormulas.push(
        { id: 'f-v', expression: 'v = v0 + at' },
        { id: 'f-s', expression: 's = v0*t + 0.5*a*t²' },
      )
    } else if (model === 'projectile_motion') {
      /* Reuse the engine's resolved launch conditions. The landing answer stays
         the verified SimulationResult; only the displayed algebra depends on
         whether the launch is horizontal, from ground level, or elevated. */
      const resolved = resolveMechanicsModel(scene)
      const projectile = resolved.modelId === 'projectile_motion' ? resolved : undefined
      const h0 =
        projectile === undefined ? undefined : projectile.initialPosition.y - projectile.groundY
      const vy0 = projectile?.initialVelocity.y
      const g = projectile === undefined ? undefined : Math.abs(projectile.acceleration.y)
      const flightFormula =
        vy0 !== undefined && Math.abs(vy0) < 1e-12
          ? 't = √(2h/g)'
          : h0 === 0 && vy0 !== undefined && vy0 > 0
            ? 't = 2*vy0/g'
            : 't = (vy0 + √(vy0² + 2*g*h0))/g'
      steps.push({
        index: steps.length + 1,
        title: '抛体运动',
        description: '水平匀速 + 竖直匀加速',
      })
      const ft = dq.find((d) => d.key === 'flight_time')
      if (ft && !('vector' in ft.value)) {
        const val = (ft.value as Quantity).value
        results['flight_time'] = {
          symbol: 't',
          label: '落地时间',
          value: val.toFixed(2),
          unit: 's',
        }
        steps.push({
          index: steps.length + 1,
          title: flightFormula,
          resultSymbol: 't',
          resultValue: val.toFixed(2),
          resultUnit: 's',
          description:
            '以地面为零高度，h0 为初始高度，vy0 为初始竖直速度；落地时竖直位置为零，取非负时间。',
        })
      }
      const range = dq.find((d) => d.key === 'range')
      if (range && !('vector' in range.value)) {
        const val = (range.value as Quantity).value
        results['range'] = { symbol: 'R', label: '射程', value: val.toFixed(2), unit: 'm' }
        steps.push({
          index: steps.length + 1,
          title: 'R = vx * t',
          resultSymbol: 'R',
          resultValue: val.toFixed(2),
          resultUnit: 'm',
          description: '',
        })
      }
      const maxH = dq.find((d) => d.key === 'max_height')
      if (maxH && !('vector' in maxH.value)) {
        const val = (maxH.value as Quantity).value
        results['max_height'] = { symbol: 'H', label: '最大高度', value: val.toFixed(2), unit: 'm' }
      }
      derivationFormulas.push(
        { id: 'f-flight', expression: flightFormula },
        { id: 'f-range', expression: 'R = vx * t' },
      )
      if (projectile !== undefined && h0 !== undefined && vy0 !== undefined && g !== undefined) {
        /* Derived components and the default gravity are absent from ir.knowns.
           Supply only the engine's values for a complete substitution, rounding
           display precision to suppress sin(30°)'s floating-point tail. */
        const engineKnown = (symbol: string, value: number, unit: string, dimension: string) => ({
          key: symbol,
          label: symbol,
          symbol,
          value,
          unit,
          dimension,
          displayValue: `${Number(value.toPrecision(12))} ${unit}`,
        })
        attachSubstitutions(steps, [
          engineKnown('h', h0, 'm', 'length'),
          engineKnown('h0', h0, 'm', 'length'),
          engineKnown('vy0', vy0, 'm/s', 'velocity'),
          engineKnown('g', g, 'm/s^2', 'acceleration'),
          engineKnown('vx', projectile.initialVelocity.x, 'm/s', 'velocity'),
          engineKnown('t', projectile.flightTime, 's', 'time'),
        ])
      }
    } else if (model === 'newton_second_law') {
      steps.push({ index: steps.length + 1, title: '牛顿第二定律', description: 'ΣF = ma' })
      const acc = dq.find((d) => d.key === 'acceleration')
      if (acc && 'vector' in acc.value) {
        const val = (acc.value as QuantityVector<'acceleration'>).vector
        const mag = Math.hypot(val.x, val.y, val.z)
        results['acceleration'] = {
          symbol: 'a',
          label: '加速度',
          value: mag.toFixed(2),
          unit: 'm/s²',
        }
        steps.push({
          index: steps.length + 1,
          title: 'a = F/m',
          resultSymbol: 'a',
          resultValue: mag.toFixed(2),
          resultUnit: 'm/s²',
          description: '',
        })
      }
      const netF = dq.find((d) => d.key === 'net_force_magnitude')
      if (netF && !('vector' in netF.value)) {
        const val = (netF.value as Quantity).value
        results['net_force'] = { symbol: 'F', label: '合力', value: val.toFixed(2), unit: 'N' }
      }
      derivationFormulas.push({ id: 'f-newton', expression: 'F = ma' })
    } else if (model === 'inclined_plane') {
      steps.push({
        index: steps.length + 1,
        title: '斜面运动',
        description: '力的分解 + 牛顿第二定律',
      })
      const a = dq.find((d) => d.key === 'incline_acceleration')
      if (a && !('vector' in a.value)) {
        const val = (a.value as Quantity).value
        results['acceleration'] = {
          symbol: 'a',
          label: '沿斜面加速度',
          value: val.toFixed(2),
          unit: 'm/s²',
        }
        steps.push({
          index: steps.length + 1,
          title: 'a = g(sinθ - μcosθ)',
          resultSymbol: 'a',
          resultValue: val.toFixed(2),
          resultUnit: 'm/s²',
          description: '',
        })
      }
      const n = dq.find((d) => d.key === 'normal_force')
      if (n && !('vector' in n.value)) {
        const val = (n.value as Quantity).value
        results['normal_force'] = { symbol: 'N', label: '支持力', value: val.toFixed(2), unit: 'N' }
        steps.push({
          index: steps.length + 1,
          title: 'N = mg*cos(θ)',
          resultSymbol: 'N',
          resultValue: val.toFixed(2),
          resultUnit: 'N',
          description: '',
        })
      }
      derivationFormulas.push(
        { id: 'f-incline-a', expression: 'a = g(sinθ - μcosθ)' },
        { id: 'f-normal', expression: 'N = mg*cos(θ)' },
      )
    } else if (model === 'uniform_linear_motion') {
      steps.push({ index: steps.length + 1, title: '匀速直线运动', description: 's = vt' })
      const disp = dq.find((d) => d.key === 'displacement')
      if (disp && 'vector' in disp.value) {
        const val = (disp.value as QuantityVector<'length'>).vector
        const mag = Math.hypot(val.x, val.y, val.z)
        results['displacement'] = { symbol: 's', label: '位移', value: mag.toFixed(2), unit: 'm' }
        steps.push({
          index: steps.length + 1,
          title: 's = vt',
          resultSymbol: 's',
          resultValue: mag.toFixed(2),
          resultUnit: 'm',
          description: '',
        })
      }
      derivationFormulas.push({ id: 'f-ulm', expression: 's = vt' })
    } else if (model === 'spring_oscillator') {
      steps.push({
        index: steps.length + 1,
        title: '简谐运动',
        description: 'T = 2π√(m/k)',
      })
      const period = dq.find(d => d.key === 'period')
      if (period && !('vector' in period.value)) {
        const val = (period.value as Quantity).value
        results['period'] = { symbol: 'T', label: '振动周期', value: val.toFixed(2), unit: 's' }
        steps.push({
          index: steps.length + 1,
          title: 'T = 2π√(m/k)',
          resultSymbol: 'T',
          resultValue: val.toFixed(2),
          resultUnit: 's',
          description: '',
        })
      }
      derivationFormulas.push({ id: 'f-spring-t', expression: 'T = 2π√(m/k)' })
    } else if (model === 'spring_statics') {
      steps.push({
        index: steps.length + 1,
        title: '胡克定律',
        description: 'kx = mg',
      })
      const ext = dq.find(d => d.key === 'spring_extension')
      if (ext && !('vector' in ext.value)) {
        const val = (ext.value as Quantity).value
        results['spring_extension'] = { symbol: 'x', label: '弹簧伸长量', value: val.toFixed(3), unit: 'm' }
        steps.push({
          index: steps.length + 1,
          title: 'x = mg/k',
          resultSymbol: 'x',
          resultValue: val.toFixed(3),
          resultUnit: 'm',
          description: '',
        })
      }
      derivationFormulas.push({ id: 'f-hooke', expression: 'kx = mg' })
    } else if (model === 'simple_pendulum') {
      steps.push({
        index: steps.length + 1,
        title: '单摆周期',
        description: 'T = 2π√(L/g)',
      })
      const period = dq.find(d => d.key === 'period')
      if (period && !('vector' in period.value)) {
        const val = (period.value as Quantity).value
        results['period'] = { symbol: 'T', label: '振动周期', value: val.toFixed(2), unit: 's' }
        steps.push({
          index: steps.length + 1,
          title: 'T = 2π√(L/g)',
          resultSymbol: 'T',
          resultValue: val.toFixed(2),
          resultUnit: 's',
          description: '',
        })
      }
      derivationFormulas.push({ id: 'f-pendulum-t', expression: 'T = 2π√(L/g)' })
    } else if (model === 'horizontal_friction') {
      steps.push({
        index: steps.length + 1,
        title: '水平面摩擦',
        description: 'f = μN = μmg',
      })
      /* Acceleration lives on the body's motion sample, not in the derived
         quantities: the engine reports it as `objects[].acceleration`. */
      const motion = simulation.states?.at(-1)?.objects?.[0]
      const accel = motion?.acceleration
      if (accel !== undefined && 'vector' in accel) {
        const v = (accel as QuantityVector<'acceleration'>).vector
        const mag = Math.hypot(v.x, v.y, v.z)
        results['acceleration'] = { symbol: 'a', label: '加速度', value: mag.toFixed(2), unit: 'm/s²' }
        steps.push({
          index: steps.length + 1,
          title: 'a = μg',
          resultSymbol: 'a',
          resultValue: mag.toFixed(2),
          resultUnit: 'm/s²',
          description: '',
        })
      }
      derivationFormulas.push({ id: 'f-friction-a', expression: 'a = μg' })
    } else if (model === 'circular_orbit') {
      steps.push({
        index: steps.length + 1,
        title: '万有引力提供向心力',
        description: 'GMm/r² = mv²/r',
      })
      const v = dq.find(d => d.key === 'orbital_speed')
      if (v && !('vector' in v.value)) {
        const val = (v.value as Quantity).value
        results['linear_speed'] = { symbol: 'v', label: '线速度', value: val.toFixed(0), unit: 'm/s' }
        steps.push({
          index: steps.length + 1,
          title: 'v = √(GM/r)',
          resultSymbol: 'v',
          resultValue: val.toFixed(0),
          resultUnit: 'm/s',
          description: '',
        })
      }
      const period = dq.find(d => d.key === 'orbital_period')
      if (period && !('vector' in period.value)) {
        const val = (period.value as Quantity).value
        results['period'] = { symbol: 'T', label: '运行周期', value: val.toFixed(0), unit: 's' }
        steps.push({
          index: steps.length + 1,
          title: 'T = 2π√(r³/GM)',
          resultSymbol: 'T',
          resultValue: val.toFixed(0),
          resultUnit: 's',
          description: '',
        })
      }
      derivationFormulas.push({ id: 'f-orbit-v', expression: 'v = √(GM/r)' })
    }
  } else if (ir.domain === 'circuit') {
    steps.push({
      index: steps.length + 1,
      title: '建立直流电路模型',
      description: '电源、电阻与电表构成单回路，满足欧姆定律 I = U/R 与基尔霍夫定律。',
    })
    steps.push({
      index: steps.length + 1,
      title: '读取验证后的引擎结果',
      description: '电流、电压与功率来自 Circuit SimulationResult（MNA 直流稳态求解）。',
    })

    const requested = (target: PhysicsSemanticIR['targets'][number]): boolean =>
      ir.targets.includes(target)
    const scalar = (key: string): number | undefined => {
      const entry = dq.find((candidate) => candidate.key === key)
      if (entry === undefined || 'vector' in entry.value) return undefined
      return (entry.value as Quantity).value
    }

    const emf = scalar('emf')
    const mainCurrent = scalar('main_current')
    const terminalVoltage = scalar('terminal_voltage')
    const externalResistance = scalar('external_resistance')
    const totalPower = scalar('total_power')
    const externalPower = scalar('external_power')
    const internalPower = scalar('internal_power')

    if (requested('current') && mainCurrent !== undefined) {
      results['current'] = { symbol: 'I', label: '干路电流', value: fmt(mainCurrent), unit: 'A' }
      steps.push({
        index: steps.length + 1,
        title: 'I = E / (R + r)',
        description: '由欧姆定律，干路电流等于电源电动势除以总电阻。',
        resultSymbol: 'I',
        resultValue: fmt(mainCurrent),
        resultUnit: 'A',
      })
    }
    if (requested('voltage') && terminalVoltage !== undefined) {
      results['voltage'] = {
        symbol: 'U',
        label: '路端电压',
        value: fmt(terminalVoltage),
        unit: 'V',
      }
      steps.push({
        index: steps.length + 1,
        title: 'U = E − I·r',
        description: '路端电压等于电动势减去内阻上的电压降。',
        resultSymbol: 'U',
        resultValue: fmt(terminalVoltage),
        resultUnit: 'V',
      })
    }
    if (requested('terminal_voltage') && terminalVoltage !== undefined) {
      results['terminal_voltage'] = {
        symbol: 'U',
        label: '路端电压',
        value: fmt(terminalVoltage),
        unit: 'V',
      }
      steps.push({
        index: steps.length + 1,
        title: 'U = E − I·r',
        description: '路端电压等于电动势减去内阻上的电压降。',
        resultSymbol: 'U',
        resultValue: fmt(terminalVoltage),
        resultUnit: 'V',
      })
    }
    if (requested('resistance') && externalResistance !== undefined) {
      results['resistance'] = {
        symbol: 'R',
        label: '外电阻',
        value: fmt(externalResistance),
        unit: 'Ω',
      }
      steps.push({
        index: steps.length + 1,
        title: 'R = U / I',
        description: '由欧姆定律，外电路电阻等于路端电压除以干路电流。',
        resultSymbol: 'R',
        resultValue: fmt(externalResistance),
        resultUnit: 'Ω',
      })
    }
    if (requested('emf') && emf !== undefined) {
      results['emf'] = { symbol: 'E', label: '电动势', value: fmt(emf), unit: 'V' }
      steps.push({
        index: steps.length + 1,
        title: 'E = U + I·r',
        description: '电动势等于路端电压加内阻电压降。',
        resultSymbol: 'E',
        resultValue: fmt(emf),
        resultUnit: 'V',
      })
    }
    if (
      requested('internal_resistance') &&
      terminalVoltage !== undefined &&
      emf !== undefined &&
      mainCurrent !== undefined &&
      Math.abs(mainCurrent) > 1e-12
    ) {
      const r = (emf - terminalVoltage) / mainCurrent
      results['internal_resistance'] = { symbol: 'r', label: '内阻', value: fmt(r), unit: 'Ω' }
      steps.push({
        index: steps.length + 1,
        title: 'r = (E − U) / I',
        description: '内阻等于电动势与路端电压之差除以干路电流。',
        resultSymbol: 'r',
        resultValue: fmt(r),
        resultUnit: 'Ω',
      })
    }
    if (requested('power') && totalPower !== undefined) {
      results['power'] = { symbol: 'P', label: '电源总功率', value: fmt(totalPower), unit: 'W' }
      steps.push({
        index: steps.length + 1,
        title: 'P = E·I',
        description: '电源总功率等于电动势乘以干路电流。',
        resultSymbol: 'P',
        resultValue: fmt(totalPower),
        resultUnit: 'W',
      })
    }
    if (requested('power') && externalPower !== undefined) {
      results['external_power'] = {
        symbol: 'P外',
        label: '外电路功率',
        value: fmt(externalPower),
        unit: 'W',
      }
    }
    if (requested('power') && internalPower !== undefined) {
      results['internal_power'] = {
        symbol: 'P内',
        label: '内阻消耗功率',
        value: fmt(internalPower),
        unit: 'W',
      }
    }

    derivationFormulas.push(
      { id: 'circuit-ohm', expression: 'I = E / (R + r)' },
      { id: 'circuit-terminal', expression: 'U = E − I·r' },
      { id: 'circuit-power', expression: 'P = E·I = U·I + I²·r' },
    )
  } else if (ir.domain === 'optics') {
    steps.push({
      index: steps.length + 1,
      title: '建立光学成像模型',
      description: '物距 u、像距 v、焦距 f 满足成像公式，放大率 m = v/u。',
    })
    const requested = (target: PhysicsSemanticIR['targets'][number]): boolean =>
      ir.targets.includes(target)
    const u = dq.find((c) => c.key === 'object_distance')?.value
    const v = dq.find((c) => c.key === 'image_distance')?.value
    const f = dq.find((c) => c.key === 'focal_length')?.value
    const m = dq.find((c) => c.key === 'magnification')?.value
    const scalarOf = (q: typeof u): number | undefined =>
      q && 'value' in q ? (q as { value: number }).value : undefined
    if (ir.model === 'plane_mirror_imaging') {
      derivationFormulas.push({
        id: 'optics-mirror-symmetry',
        expression: 'v = u, m = 1（正立等大虚像）',
      })
      if (requested('image_distance') && u !== undefined) {
        const uVal = scalarOf(u)
        if (uVal !== undefined) {
          results['image_distance'] = { symbol: 'v', label: '像距', value: fmt(uVal), unit: 'cm' }
          steps.push({
            index: steps.length + 1,
            title: '平面镜成像：v = u',
            resultSymbol: 'v',
            resultValue: fmt(uVal),
            resultUnit: 'cm',
            description: '平面镜成等大正立虚像，像距等于物距。',
          })
        }
      }
    } else if (ir.model === 'curved_mirror_imaging') {
      derivationFormulas.push(
        { id: 'optics-curved-mirror-equation', expression: '1/u + 1/v = 1/f (f = R/2)' },
        { id: 'optics-magnification', expression: 'm = v/u' },
      )
    } else {
      derivationFormulas.push(
        { id: 'optics-lens-equation', expression: '1/u + 1/v = 1/f' },
        { id: 'optics-magnification', expression: 'm = v/u' },
      )
    }
    if (requested('image_distance') && v !== undefined) {
      const vVal = scalarOf(v)
      if (vVal !== undefined) {
        results['image_distance'] = {
          symbol: 'v',
          label: '像距',
          value: fmt(Math.abs(vVal)),
          unit: 'cm',
        }
        steps.push({
          index: steps.length + 1,
          title: '解像距 v',
          resultSymbol: 'v',
          resultValue: fmt(Math.abs(vVal)),
          resultUnit: 'cm',
          description: '由 1/u + 1/v = 1/f 解得像距。',
        })
      }
    }
    if (requested('magnification') && m !== undefined) {
      const mVal = scalarOf(m)
      if (mVal !== undefined) {
        results['magnification'] = {
          symbol: 'm',
          label: '放大率',
          value: fmt(Math.abs(mVal)),
          unit: '',
        }
        steps.push({
          index: steps.length + 1,
          title: '放大率 m = v/u',
          resultSymbol: 'm',
          resultValue: fmt(Math.abs(mVal)),
          resultUnit: '',
          description: '横向放大率等于像距与物距之比。',
        })
      }
    }
    const imageHeight = dq.find((c) => c.key === 'image_height')?.value
    if (requested('image_height') && imageHeight !== undefined) {
      const hVal = scalarOf(imageHeight)
      if (hVal !== undefined) {
        results['image_height'] = { symbol: "h'", label: '像高', value: fmt(hVal), unit: 'cm' }
        steps.push({
          index: steps.length + 1,
          title: "像高 h' = m·h",
          resultSymbol: "h'",
          resultValue: fmt(hVal),
          resultUnit: 'cm',
          description: '像高等于放大率乘以物高。',
        })
      }
    }
    // The engine's imaging verdict already names the nature and orientation;
    // the solution quotes it and adds only the size word the magnification fixes.
    const outcome =
      requested('image_nature') || requested('image_orientation')
        ? resolveOpticalImaging(scene).outcome
        : undefined
    if (requested('image_orientation') && outcome !== undefined) {
      const orientation =
        outcome.kind === 'image'
          ? outcome.image.orientation === 'upright'
            ? '正立'
            : '倒立'
          : '不成像'
      results['image_orientation'] = { symbol: '', label: '像的倒正', value: orientation, unit: '' }
      steps.push({
        index: steps.length + 1,
        title: '判断像的倒正',
        description: '实像由实际光线会聚而成，必倒立；虚像由反向延长线相交而成，必正立。',
        resultSymbol: '',
        resultValue: orientation,
        resultUnit: '',
      })
    }
    if (requested('image_nature') && outcome !== undefined) {
      if (outcome.kind === 'image') {
        const mVal = outcome.image.magnification
        const size = Math.abs(mVal - 1) <= 1e-9 ? '等大' : mVal > 1 ? '放大' : '缩小'
        const nature = `${outcome.image.orientation === 'upright' ? '正立' : '倒立'}、${size}、${outcome.image.nature === 'real' ? '实像' : '虚像'}`
        results['image_nature'] = { symbol: '', label: '像的性质', value: nature, unit: '' }
        steps.push({
          index: steps.length + 1,
          title: '判断像的性质',
          description:
            outcome.image.nature === 'real'
              ? '像距为正，光线实际会聚成像：实像必倒立；|m| 与 1 的大小关系决定放大或缩小。'
              : '像距为负，反向延长线相交成像：虚像必正立；|m| 与 1 的大小关系决定放大或缩小。',
          resultSymbol: '',
          resultValue: nature,
          resultUnit: '',
        })
      } else {
        results['image_nature'] = { symbol: '', label: '像的性质', value: '不成像', unit: '' }
        steps.push({
          index: steps.length + 1,
          title: '判断像的性质',
          description: 'u = f 时折射（反射）光线平行射出，不会聚也不反向相交，因此不成像。',
          resultSymbol: '',
          resultValue: '不成像',
          resultUnit: '',
        })
      }
    }
    void f
  } else if (ir.domain === 'induction') {
    steps.push({
      index: steps.length + 1,
      title: ir.model === 'bar_motion_emf' ? '建立动生电动势模型' : '建立法拉第电磁感应模型',
      description:
        ir.model === 'bar_motion_emf'
          ? '导体棒在匀强磁场中垂直切割磁感线，产生动生电动势 E = BLv（右手定则定方向）。'
          : '线圈磁通量变化产生感应电动势，E = -dΦ/dt（楞次定律定方向）。',
    })
    steps.push({
      index: steps.length + 1,
      title: '读取验证后的引擎结果',
      description: '感应电动势与感应电流来自 Induction SimulationResult（闭式解）。',
    })

    const requested = (target: PhysicsSemanticIR['targets'][number]): boolean =>
      ir.targets.includes(target)
    const scalar = (key: string): number | undefined => {
      const entry = dq.find((candidate) => candidate.key === key)
      if (entry === undefined || 'vector' in entry.value) return undefined
      return (entry.value as Quantity).value
    }

    const emf = scalar('induced_emf')
    const current = scalar('induced_current')
    const flux = scalar('magnetic_flux')

    if (requested('induced_emf') && emf !== undefined) {
      results['induced_emf'] = { symbol: 'E', label: '感应电动势', value: fmt(emf), unit: 'V' }
      steps.push({
        index: steps.length + 1,
        title: ir.model === 'bar_motion_emf' ? 'E = BLv' : 'E = -dΦ/dt',
        description:
          ir.model === 'bar_motion_emf'
            ? '动生电动势等于磁感应强度、棒长与速度的乘积。'
            : '感应电动势的大小等于磁通量变化率，负号由楞次定律给出。',
        resultSymbol: 'E',
        resultValue: fmt(emf),
        resultUnit: 'V',
      })
    }
    if (requested('induced_current') && current !== undefined) {
      results['induced_current'] = {
        symbol: 'I',
        label: '感应电流',
        value: fmt(current),
        unit: 'A',
      }
      steps.push({
        index: steps.length + 1,
        title: 'I = E / R',
        description: '闭合回路欧姆定律：感应电流等于感应电动势除以回路电阻。',
        resultSymbol: 'I',
        resultValue: fmt(current),
        resultUnit: 'A',
      })
    }
    if (requested('magnetic_flux') && flux !== undefined) {
      results['magnetic_flux'] = { symbol: 'Φ', label: '磁通量', value: fmt(flux), unit: 'Wb' }
      steps.push({
        index: steps.length + 1,
        title: 'Φ = B·S·cosθ',
        description: '磁通量等于磁感应强度与垂直磁场方向的有效面积的乘积。',
        resultSymbol: 'Φ',
        resultValue: fmt(flux),
        resultUnit: 'Wb',
      })
    }
    if (requested('induction_direction')) {
      /* The lenz_direction sign carries OPPOSITE flux-change semantics per rig:
         for flux_change E = -dΦ/dt, so sign(E) = -sign(dΦ/dt) — a positive
         readout means the flux was DEcreasing and the induced current opposes
         that decrease. For bar_motion E = BLv and the swept flux grows with
         v·t, so sign(E) = sign(dΦ/dt) — the readout names the cutting
         direction (右手定则), not an opposition. The narratives must not be
         swapped. */
      const lenz = scalar('lenz_direction')
      const isFluxChange = ir.model === 'flux_change_emf'
      const direction =
        lenz === undefined
          ? '由楞次定律判断：感应电流的磁场阻碍原磁通量的变化。'
          : lenz === 0
            ? '磁通量不变，无感应电流'
            : isFluxChange
              ? lenz > 0
                ? '感应电流沿回路正方向（楞次定律：磁通量减少，感应磁场补偿原磁场）'
                : '感应电流沿回路负方向（楞次定律：磁通量增加，感应磁场反抗原磁场）'
              : lenz > 0
                ? '沿棒运动的右手定则正方向（切割使回路磁通量增加，感应电流阻碍增加）'
                : '沿棒运动的右手定则负方向（反向切割，感应电流阻碍磁通量减少）'
      results['induction_direction'] = {
        symbol: '',
        label: '感应电流方向',
        value: direction,
        unit: '',
      }
      steps.push({
        index: steps.length + 1,
        title: isFluxChange ? '楞次定律定方向' : '右手定则定方向',
        description: direction,
      })
    }

    derivationFormulas.push(
      ir.model === 'bar_motion_emf'
        ? { id: 'induction-bar-emf', expression: 'E = BLv' }
        : { id: 'induction-faraday', expression: 'E = -dΦ/dt' },
      { id: 'induction-ohm', expression: 'I = E / R' },
      { id: 'induction-lenz', expression: '楞次定律：感应电流的磁场阻碍原磁通量的变化' },
    )
  } else if (ir.domain === 'wave') {
    appendWaveSolution(ir, dq, steps, results, derivationFormulas)
  }

  return { steps, results, derivationFormulas }
}

/**
 * Wave solution narrative. Every number is the engine's derived value; the
 * formulas are shown as the reasoning a student writes, never evaluated here.
 * Lengths that a student reads in centimetres (amplitudes) are converted for
 * display only.
 */
function appendWaveSolution(
  ir: PhysicsSemanticIR,
  dq: readonly DerivedQuantity[],
  steps: QuestionSolutionStep[],
  results: QuestionSolution['results'],
  derivationFormulas: FormulaRef[],
): void {
  const requested = (target: PhysicsSemanticIR['targets'][number]): boolean =>
    ir.targets.includes(target)
  const scalar = (key: string): number | undefined => {
    const entry = dq.find((candidate) => candidate.key === key)
    if (entry === undefined || 'vector' in entry.value) return undefined
    return (entry.value as Quantity).value
  }
  const push = (
    title: string,
    description: string,
    result?: { symbol: string; value: string; unit: string },
  ): void => {
    steps.push({
      index: steps.length + 1,
      title,
      description,
      ...(result === undefined
        ? {}
        : { resultSymbol: result.symbol, resultValue: result.value, resultUnit: result.unit }),
    })
  }

  const speed = scalar('wave_speed')
  const wavelength = scalar('wavelength')
  const frequency = scalar('frequency')
  const period = scalar('period')

  switch (ir.model) {
    case 'travelling_wave':
      push(
        '建立绳波模型',
        '绳上的简谐横波：介质决定波速 v，波源决定频率 f，波长 λ = v/f 由两者共同决定；质点只在平衡位置附近振动。',
      )
      break
    case 'wave_interference':
      push(
        '建立双源干涉模型',
        '两个同相相干波源，观察点 P 到两源的路程差 Δ = |r₂ − r₁| 决定两列波到达时的相位差 2πΔ/λ。',
      )
      break
    case 'standing_wave':
      push(
        '建立弦驻波模型',
        '两端固定的弦只能容纳整数个半波长：L = n·λ/2，谐波频率 f_n = n·v/(2L)。',
      )
      break
    case 'longitudinal_wave':
      push(
        '建立纵波模型',
        '质点振动方向平行于传播方向，位移 ξ = A·sin(2π(x/λ − ft))；负应变处为压缩、正应变处为稀疏。',
      )
      break
    case 'reflection_refraction':
      push('建立界面传播模型', '反射角等于入射角；频率跨界面不变，sinθ₁/v₁ = sinθ₂/v₂。')
      break
    case 'wave_diffraction':
      push('建立单缝衍射模型', '暗纹满足 a·sinθ = mλ，中央明纹宽度 w₀ = 2Lλ/a。')
      break
    case 'wave_doppler':
      push('建立多普勒模型', '观察频率 f′ = f(v ± v₀)/(v ∓ vₛ)，源接近使频率升高、远离使频率降低。')
      break
  }
  push('读取验证后的引擎结果', '波速、波长、频率与叠加判定来自 Wave SimulationResult（闭式解）。')

  if (requested('wave_speed') && speed !== undefined) {
    results['wave_speed'] = { symbol: 'v', label: '波速', value: fmt(speed), unit: 'm/s' }
    push('v = λf', '波速等于波长与频率的乘积。', { symbol: 'v', value: fmt(speed), unit: 'm/s' })
  }
  if (requested('wavelength') && wavelength !== undefined) {
    results['wavelength'] = { symbol: 'λ', label: '波长', value: fmt(wavelength), unit: 'm' }
    push(
      ir.model === 'standing_wave' ? 'λ = 2L/n' : 'λ = v/f',
      ir.model === 'standing_wave'
        ? '弦长装下 n 个半波长。'
        : '同一介质中波速不变，波长随频率反比变化。',
      { symbol: 'λ', value: fmt(wavelength), unit: 'm' },
    )
  }
  if (requested('wave_frequency') && frequency !== undefined) {
    results['wave_frequency'] = { symbol: 'f', label: '频率', value: fmt(frequency), unit: 'Hz' }
    push(
      ir.model === 'standing_wave' ? 'f_n = n·v/(2L)' : 'f = v/λ',
      ir.model === 'standing_wave'
        ? '第 n 次谐波的频率是基频的 n 倍。'
        : '频率由波源决定，等于波速除以波长。',
      { symbol: 'f', value: fmt(frequency), unit: 'Hz' },
    )
  }
  if (requested('wave_period') && period !== undefined) {
    results['wave_period'] = { symbol: 'T', label: '周期', value: fmt(period), unit: 's' }
    push('T = 1/f', '周期与频率互为倒数；一个周期内波形前移一个波长。', {
      symbol: 'T',
      value: fmt(period),
      unit: 's',
    })
  }

  if (ir.model === 'wave_interference') {
    const pathDifference = scalar('path_difference')
    const ratio = scalar('path_difference_ratio')
    const resultant = scalar('resultant_amplitude')
    const sign = scalar('interference_type')
    if (requested('path_difference') && pathDifference !== undefined) {
      results['path_difference'] = {
        symbol: 'Δ',
        label: '路程差',
        value: fmt(pathDifference),
        unit: 'm',
      }
      push('Δ = |r₂ − r₁|', '路程差是两列波到达 P 点多走的路。', {
        symbol: 'Δ',
        value: fmt(pathDifference),
        unit: 'm',
      })
    }
    if (requested('interference_type') && sign !== undefined && ratio !== undefined) {
      const verdict = sign > 0 ? '振动加强' : sign < 0 ? '振动减弱' : '部分叠加'
      const reason =
        sign > 0
          ? `Δ/λ = ${fmt(ratio)} 为整数，两列波同相到达，波峰遇波峰。`
          : sign < 0
            ? `Δ/λ = ${fmt(ratio)} 为半整数，两列波反相到达，波峰遇波谷。`
            : `Δ/λ = ${fmt(ratio)} 既非整数也非半整数，两列波部分叠加。`
      results['interference_type'] = { symbol: '', label: 'P 点振动', value: verdict, unit: '' }
      push('Δ = nλ 加强，Δ = (n + ½)λ 减弱', reason)
    }
    if (requested('resultant_amplitude') && resultant !== undefined) {
      results['resultant_amplitude'] = {
        symbol: 'A_P',
        label: '合振幅',
        value: fmt(resultant * 100),
        unit: 'cm',
      }
      push('A_P = |2A·cos(πΔ/λ)|', '两列等幅波叠加后的振幅。', {
        symbol: 'A_P',
        value: fmt(resultant * 100),
        unit: 'cm',
      })
    }
    derivationFormulas.push(
      { id: 'wave-speed', expression: 'v = λf' },
      { id: 'wave-path-difference', expression: 'Δ = |r₂ − r₁|' },
      { id: 'wave-superposition', expression: 'A_P = |2A·cos(πΔ/λ)|' },
    )
    return
  }

  if (ir.model === 'reflection_refraction') {
    const reflectionAngle = scalar('reflection_angle')
    const refractedAngle = scalar('refracted_angle')
    const criticalAngle = scalar('critical_angle')
    const totalInternal = scalar('total_internal_reflection')
    if (requested('reflection_angle') && reflectionAngle !== undefined) {
      const degrees = (reflectionAngle * 180) / Math.PI
      results['reflection_angle'] = {
        symbol: 'θr',
        label: '反射角',
        value: fmt(degrees),
        unit: '°',
      }
      push('θr = θ₁', '反射角等于入射角。', { symbol: 'θr', value: fmt(degrees), unit: '°' })
    }
    if (requested('refracted_angle')) {
      if (refractedAngle !== undefined && (totalInternal ?? 0) === 0) {
        const degrees = (refractedAngle * 180) / Math.PI
        results['refracted_angle'] = {
          symbol: 'θt',
          label: '折射角',
          value: fmt(degrees),
          unit: '°',
        }
        push('sinθ₁/v₁ = sinθ₂/v₂', '由跨界面不变量解得折射角。', {
          symbol: 'θt',
          value: fmt(degrees),
          unit: '°',
        })
      } else {
        results['refracted_angle'] = {
          symbol: 'θt',
          label: '折射角',
          value: '不存在（全反射）',
          unit: '',
        }
      }
    }
    if (requested('critical_angle') && criticalAngle !== undefined) {
      const degrees = (criticalAngle * 180) / Math.PI
      results['critical_angle'] = { symbol: 'θc', label: '临界角', value: fmt(degrees), unit: '°' }
    }
  }

  if (ir.model === 'wave_diffraction') {
    const width = scalar('central_maximum_width')
    const angle = scalar('diffraction_angle')
    if (requested('central_maximum_width') && width !== undefined) {
      results['central_maximum_width'] = {
        symbol: 'w₀',
        label: '中央明纹宽度',
        value: fmt(width),
        unit: 'm',
      }
      push('w₀ = 2Lλ/a', '中央明纹宽度来自单缝衍射包络。', {
        symbol: 'w₀',
        value: fmt(width),
        unit: 'm',
      })
    }
    if (requested('diffraction_angle') && angle !== undefined) {
      const degrees = (angle * 180) / Math.PI
      results['diffraction_angle'] = {
        symbol: 'θ',
        label: '衍射角',
        value: fmt(degrees),
        unit: '°',
      }
      push('a·sinθ = mλ', '第一暗纹方向。', { symbol: 'θ', value: fmt(degrees), unit: '°' })
    }
  }

  if (ir.model === 'wave_doppler') {
    const observed = scalar('observed_frequency')
    const shift = scalar('frequency_shift')
    if (requested('observed_frequency') && observed !== undefined) {
      results['observed_frequency'] = {
        symbol: 'f′',
        label: '观察频率',
        value: fmt(observed),
        unit: 'Hz',
      }
      push('f′ = f(v ± v₀)/(v ∓ vₛ)', '运动使观察者接收到的频率发生偏移。', {
        symbol: 'f′',
        value: fmt(observed),
        unit: 'Hz',
      })
    }
    if (requested('frequency_shift') && shift !== undefined) {
      results['frequency_shift'] = {
        symbol: 'Δf',
        label: '频率变化',
        value: fmt(shift),
        unit: 'Hz',
      }
    }
  }

  if (ir.model === 'standing_wave') {
    const nodeCount = scalar('node_count')
    if (requested('node_count') && nodeCount !== undefined) {
      results['node_count'] = {
        symbol: '',
        label: '波节个数',
        value: String(nodeCount),
        unit: '个',
      }
      push('波节数 = n + 1', '两端固定的弦上，第 n 次谐波有 n + 1 个波节（含两端）和 n 个波腹。', {
        symbol: '',
        value: String(nodeCount),
        unit: '个',
      })
    }
    derivationFormulas.push(
      { id: 'wave-standing-length', expression: 'L = n·λ/2' },
      { id: 'wave-standing-frequency', expression: 'f_n = n·v/(2L)' },
      { id: 'wave-speed', expression: 'v = λf' },
    )
    return
  }

  derivationFormulas.push(
    { id: 'wave-speed', expression: 'v = λf' },
    { id: 'wave-period', expression: 'T = 1/f' },
  )
}
