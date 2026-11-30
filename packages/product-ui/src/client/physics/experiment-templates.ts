/**
 * Experiment template registry.
 *
 * The single source of experiment templates every entry point reads — sidebar
 * "新建", the Home quick action and the Lab empty state. A template is a small
 * input for a Scene Factory plus the locale keys the chooser shows; selecting
 * one builds a REAL {@link PhysicsScene} and hands it to the Lab, so there is
 * one shared PhysicsWorkspace shell and one canvas, not a workspace per
 * experiment.
 *
 * Copy lives in {@link locales.ts}, so `title`/`hint` here are KEYS, never
 * sentences: the same template reads correctly in zh and en.
 *
 * Cyclotron is a real selectable template backed by the ideal time-varying-gap
 * model. Modern-physics templates are exported separately for controller-owned
 * registry wiring; their locale keys are not part of this task's write set.
 */

import {
  createArchimedesScene,
  createAtmosphericPressureScene,
  createCompositeFieldScene,
  createCyclotronScene,
  createConcaveMirrorScene,
  createConvexLensScene,
  createConvexMirrorScene,
  createBoilingWaterScene,
  createThermometerCalibrationScene,
  createCrystalMeltingScene,
  createHeatCapacityComparisonScene,
  createLeverBalanceScene,
  createEchoRangingScene,
  createNoiseBarrierScene,
  createEmfMeasurementScene,
  createMassSpectrometerScene,
  createMechanicsScene,
  createMixedCircuitScene,
  createMultiRegionFieldScene,
  createElectricScene,
  createMagneticScene,
  createParallelCircuitScene,
  createParallelPlateScene,
  createPlaneMirrorScene,
  createPointChargeScene,
  createRheostatCircuitScene,
  createSeriesCircuitScene,
  createShortCircuitScene,
  createVelocitySelectorScene,
  createBarMotionScene,
  createDoubleBarRailScene,
  createTransformerBenchScene,
  createFluxChangeScene,
  createLiquidPressureScene,
  createSolidPressureScene,
  createStandingWaveScene,
  createTravellingWaveScene,
  createWaveInterferenceScene,
  createDiffractionScene,
  createDopplerScene,
  createLongitudinalWaveScene,
  createPhotoelectricEffectScene,
  createReflectionRefractionScene,
  createCollisionScene,
  createElectromagnetScene,
  createMechanicalEnergyScene,
  createMotorScene,
  createPinholeScene,
  createTotalReflectionScene,
  createRampFrictionScene,
  createSolenoidFieldScene,
  createStraightWireFieldScene,
  type PhysicsScene,
} from '@physicsos/physics-scene'

import type { PhysicsosKey } from '../locales.ts'

/** Domains a template belongs to, mirrored from the Lab runtime dispatch. */
export type ExperimentDomain =
  | 'mechanics'
  | 'electric'
  | 'magnetic'
  | 'circuit'
  | 'composite'
  | 'optics'
  | 'acoustics'
  | 'fluid'
  | 'thermal'
  | 'induction'
  | 'wave'
  | 'modern'

/**
 * School stage a template belongs to (学段). Junior covers the 初中 curriculum
 * (速度与平均速度、串并联、欧姆定律、电功率…), senior the 高中 one (抛体、场、
 * 电动势内阻、复合场…). Every template declares its stage explicitly so the
 * library can partition honestly — no heuristic on titles or tags.
 */
export type ExperimentStage = 'junior' | 'senior'

/** A pickable experiment. */
export interface ExperimentTemplate {
  readonly id: string
  readonly domain: ExperimentDomain
  /** 学段 the experiment is taught in; drives the library's stage partition. */
  readonly stage: ExperimentStage
  /** Locale key for the experiment name. */
  readonly label: PhysicsosKey
  /** Locale key for the one-line description shown under the name. */
  readonly hint: PhysicsosKey
  readonly tags: readonly string[]
  /** Build the real scene for this experiment. Stamps a fresh id per call. */
  readonly createScene: (title: string) => { sceneId: string; scene: PhysicsScene }
  /** True when the runtime cannot yet model this experiment honestly. */
  readonly comingSoon?: true
}

/**
 * The experiment template group shape used by the experiment templates module.
 */
export interface ExperimentTemplateGroup {
  readonly id: ExperimentDomain
  /** Locale key for the group (tab) heading. */
  readonly label: PhysicsosKey
  readonly templates: readonly ExperimentTemplate[]
}

const g = 9.8

/* Each scene is stamped with a fresh id at creation time, so two students (or
   two creations by one student) never share a scene identity — the Lab keys its
   runtime on domain + scene id + revision, and a fixed id would silently keep
   the first runtime alive across recreations. The serial guards the same-
   millisecond double-create. */
let stampSerial = 0
const stampId = (base: string): string =>
  `${base}-${Date.now().toString(36)}-${(stampSerial++).toString(36)}`

/* ----------------------------------------------------------------- mechanics -- */

const mechanicsTemplates: readonly ExperimentTemplate[] = [
  {
    id: 'uniform-linear',
    domain: 'mechanics',
    stage: 'junior',
    label: 'lab.template.uniformLinear',
    hint: 'lab.template.uniformLinear.hint',
    tags: ['运动学'],
    createScene: (title) => {
      const scene = createMechanicsScene({
        sceneId: stampId('mechanics-uniform-linear'),
        model: 'uniform_linear_motion',
        mass: 1,
        position: { x: 0, y: 0, z: 0 },
        velocity: { x: 4, y: 0, z: 0 },
        title,
      })
      return { sceneId: String(scene.id), scene }
    },
  },
  {
    id: 'average-speed',
    domain: 'mechanics',
    stage: 'junior',
    label: 'lab.template.averageSpeed',
    hint: 'lab.template.averageSpeed.hint',
    tags: ['运动学', '初中', '平均速度'],
    createScene: (title) => {
      /* 初中「测平均速度」：小车从静止沿缓坡滑下，全程与前后半程分别计
         v̄ = s/t。缓加速度让数字落在停表能读的量级。 */
      const scene = createMechanicsScene({
        sceneId: stampId('mechanics-average-speed'),
        model: 'uniformly_accelerated_motion',
        mass: 0.5,
        position: { x: 0, y: 0, z: 0 },
        velocity: { x: 0, y: 0, z: 0 },
        acceleration: { x: 0.4, y: 0, z: 0 },
        title,
      })
      return { sceneId: String(scene.id), scene }
    },
  },
  {
    id: 'uniform-acceleration',
    domain: 'mechanics',
    stage: 'senior',
    label: 'lab.template.uniformAcceleration',
    hint: 'lab.template.uniformAcceleration.hint',
    tags: ['运动学'],
    createScene: (title) => {
      const scene = createMechanicsScene({
        sceneId: stampId('mechanics-uniform-acceleration'),
        model: 'uniformly_accelerated_motion',
        mass: 1,
        position: { x: 0, y: 0, z: 0 },
        velocity: { x: 2, y: 0, z: 0 },
        acceleration: { x: 1.5, y: 0, z: 0 },
        title,
      })
      return { sceneId: String(scene.id), scene }
    },
  },
  {
    id: 'projectile-horizontal',
    domain: 'mechanics',
    stage: 'senior',
    label: 'lab.template.projectileHorizontal',
    hint: 'lab.template.projectileHorizontal.hint',
    tags: ['抛体'],
    createScene: (title) => {
      const scene = createMechanicsScene({
        sceneId: stampId('mechanics-projectile-horizontal'),
        model: 'projectile_motion',
        mass: 1,
        position: { x: 0, y: 20, z: 0 },
        velocity: { x: 10, y: 0, z: 0 },
        gravity: { x: 0, y: -g, z: 0 },
        groundY: 0,
        launchAngle: 0,
        title,
      })
      return { sceneId: String(scene.id), scene }
    },
  },
  {
    id: 'projectile-oblique',
    domain: 'mechanics',
    stage: 'senior',
    label: 'lab.template.projectileOblique',
    hint: 'lab.template.projectileOblique.hint',
    tags: ['抛体'],
    createScene: (title) => {
      const scene = createMechanicsScene({
        sceneId: stampId('mechanics-projectile-oblique'),
        model: 'projectile_motion',
        mass: 1,
        position: { x: 0, y: 0, z: 0 },
        velocity: {
          x: 20 * Math.cos((40 * Math.PI) / 180),
          y: 20 * Math.sin((40 * Math.PI) / 180),
          z: 0,
        },
        gravity: { x: 0, y: -g, z: 0 },
        groundY: 0,
        launchAngle: 40,
        title,
      })
      return { sceneId: String(scene.id), scene }
    },
  },
  {
    id: 'newton-second-law',
    domain: 'mechanics',
    stage: 'senior',
    label: 'lab.template.newton',
    hint: 'lab.template.newton.hint',
    tags: ['力与运动'],
    createScene: (title) => {
      const scene = createMechanicsScene({
        sceneId: stampId('mechanics-newton-second-law'),
        model: 'newton_second_law',
        mass: 2,
        position: { x: 0, y: 0, z: 0 },
        velocity: { x: 0, y: 0, z: 0 },
        gravity: { x: 0, y: -g, z: 0 },
        appliedForce: { x: 10, y: 0, z: 0 },
        title,
      })
      return { sceneId: String(scene.id), scene }
    },
  },
  {
    id: 'incline',
    domain: 'mechanics',
    stage: 'senior',
    label: 'lab.template.incline',
    hint: 'lab.template.incline.hint',
    tags: ['力与运动'],
    createScene: (title) => {
      const scene = createMechanicsScene({
        sceneId: stampId('mechanics-incline'),
        model: 'inclined_plane',
        mass: 2,
        position: { x: 0, y: 0, z: 0 },
        velocity: { x: 0, y: 0, z: 0 },
        gravity: { x: 0, y: -g, z: 0 },
        inclineAngle: 30,
        frictionCoefficient: 0.2,
        title,
      })
      return { sceneId: String(scene.id), scene }
    },
  },
  {
    id: 'mechanical-energy',
    domain: 'mechanics',
    stage: 'junior',
    label: 'lab.template.mechanicalEnergy',
    hint: 'lab.template.mechanicalEnergy.hint',
    tags: ['机械能', '动能', '势能', '能量守恒', '初中', '能量转化', '斜面'],
    createScene: (title) => {
      /* 机械能守恒：2 kg 的小车从 90 cm 高处沿光滑斜面滑下，Ep = mgh = 17.64 J
         全部变成动能，到底端 v = √(2gh) = 4.2 m/s —— 两个数都落在整数上。 */
      const scene = createMechanicalEnergyScene({ sceneId: stampId('mechanics-energy') })
      return {
        sceneId: String(scene.id),
        scene: { ...scene, metadata: { ...scene.metadata, title } },
      }
    },
  },
  {
    id: 'ramp-friction',
    domain: 'mechanics',
    stage: 'junior',
    label: 'lab.template.rampFriction',
    hint: 'lab.template.rampFriction.hint',
    tags: ['机械能', '能量守恒', '摩擦生热', '初中', '动能', '势能', '能量损失'],
    createScene: (title) => {
      /* 同样的车与斜面，只把表面换成粗糙的（μ = 0.2）：到底端的动能少掉
         μmg·cosθ·L = 3.53 J，那部分变成了热。把斜面调缓一些，摩擦反而拿走得更多。 */
      const scene = createRampFrictionScene({ sceneId: stampId('mechanics-ramp-friction') })
      return {
        sceneId: String(scene.id),
        scene: { ...scene, metadata: { ...scene.metadata, title } },
      }
    },
  },
  {
    id: 'lever-balance',
    domain: 'mechanics',
    stage: 'junior',
    label: 'lab.template.leverBalance',
    hint: 'lab.template.leverBalance.hint',
    tags: ['力学', '杠杆', '初中'],
    createScene: (title) => {
      const scene = createLeverBalanceScene({
        sceneId: stampId('mechanics-lever-balance'),
        title,
      })
      return { sceneId: String(scene.id), scene }
    },
  },
  {
    id: 'collision-elastic',
    domain: 'mechanics',
    stage: 'senior',
    label: 'lab.template.collisionElastic',
    hint: 'lab.template.collisionElastic.hint',
    tags: ['动量守恒', '碰撞'],
    createScene: (title) => {
      /* 弹性对心碰撞：等质量相向，交换速度；动量动能双守恒。 */
      const scene = createCollisionScene({
        sceneId: stampId('collision-elastic'),
        bodies: [
          {
            id: 'ball-a',
            mass: 1,
            position: [-2.4, 0],
            velocity: [2, 0],
            radius: 0.5,
            restitution: 1,
          },
          {
            id: 'ball-b',
            mass: 1,
            position: [2.4, 0],
            velocity: [-1.5, 0],
            radius: 0.5,
            restitution: 1,
          },
        ],
        boundary: { width: 12, height: 5 },
        boundaryRestitution: 1,
        title,
      })
      return { sceneId: String(scene.id), scene }
    },
  },
  {
    id: 'collision-inelastic',
    domain: 'mechanics',
    stage: 'senior',
    label: 'lab.template.collisionInelastic',
    hint: 'lab.template.collisionInelastic.hint',
    tags: ['动量守恒', '碰撞'],
    createScene: (title) => {
      /* 部分弹性（e = 0.5）：大球追小球，碰撞后相对速度缩小一半。 */
      const scene = createCollisionScene({
        sceneId: stampId('collision-inelastic'),
        bodies: [
          {
            id: 'ball-a',
            mass: 2,
            position: [-2.6, 0],
            velocity: [1.6, 0],
            radius: 0.55,
            restitution: 0.5,
          },
          {
            id: 'ball-b',
            mass: 1,
            position: [2.6, 0],
            velocity: [0, 0],
            radius: 0.4,
            restitution: 0.5,
          },
        ],
        boundary: { width: 12, height: 5 },
        boundaryRestitution: 0.8,
        title,
      })
      return { sceneId: String(scene.id), scene }
    },
  },
  {
    id: 'collision-perfectly-inelastic',
    domain: 'mechanics',
    stage: 'senior',
    label: 'lab.template.collisionPerfectlyInelastic',
    hint: 'lab.template.collisionPerfectlyInelastic.hint',
    tags: ['动量守恒', '碰撞'],
    createScene: (title) => {
      /* 完全非弹性：两球粘合共速，动能损失最大。 */
      const scene = createCollisionScene({
        sceneId: stampId('collision-perfectly-inelastic'),
        bodies: [
          {
            id: 'ball-a',
            mass: 1,
            position: [-2.6, 0],
            velocity: [3, 0],
            radius: 0.45,
            restitution: 0,
          },
          {
            id: 'ball-b',
            mass: 1,
            position: [2.6, 0],
            velocity: [0, 0],
            radius: 0.45,
            restitution: 0,
          },
        ],
        boundary: { width: 12, height: 5 },
        boundaryRestitution: 1,
        title,
      })
      return { sceneId: String(scene.id), scene }
    },
  },
  {
    id: 'vt-area',
    domain: 'mechanics',
    stage: 'senior',
    label: 'lab.template.vtArea',
    hint: 'lab.template.vtArea.hint',
    tags: ['运动学', '图像'],
    createScene: (title) => {
      /* v–t 图线下面积 = 位移：v₀ = 2、a = 1.5 让梯形面积在一屏内既看得出
         斜率也算得出数值。 */
      const scene = createMechanicsScene({
        sceneId: stampId('mechanics-vt-area'),
        model: 'uniformly_accelerated_motion',
        mass: 1,
        position: { x: 0, y: 0, z: 0 },
        velocity: { x: 2, y: 0, z: 0 },
        acceleration: { x: 1.5, y: 0, z: 0 },
        title,
      })
      return { sceneId: String(scene.id), scene }
    },
  },
  {
    id: 'force-composition',
    domain: 'mechanics',
    stage: 'senior',
    label: 'lab.template.forceComposition',
    hint: 'lab.template.forceComposition.hint',
    tags: ['力与运动', '力的合成'],
    createScene: (title) => {
      /* 3-4-5：F₁ = 3 N 向东、F₂ = 4 N 向北，合力恰为 5 N——平行四边形法则
         的数值在加速度上直接可验。自由物体不声明重力场：mg/N 力对只会
         互相抵消、还给受力图添两个虚构箭头，零重力下合力仍严格为 5 N。 */
      const scene = createMechanicsScene({
        sceneId: stampId('mechanics-force-composition'),
        model: 'newton_second_law',
        mass: 1,
        position: { x: 0, y: 0, z: 0 },
        velocity: { x: 0, y: 0, z: 0 },
        gravity: { x: 0, y: 0, z: 0 },
        appliedForce: { x: 3, y: 0, z: 0 },
        appliedForces: [{ x: 0, y: 4, z: 0 }],
        title,
      })
      return { sceneId: String(scene.id), scene }
    },
  },
  {
    id: 'concurrent-equilibrium',
    domain: 'mechanics',
    stage: 'senior',
    label: 'lab.template.concurrentEquilibrium',
    hint: 'lab.template.concurrentEquilibrium.hint',
    tags: ['力与运动', '平衡'],
    createScene: (title) => {
      /* 三力共点平衡：F₁ = 8 N 向东，F₂/F₃ 各 8 N、与 F₁ 成 ±120°，合力
         严格为零——物块静止，受力图本身就是结论。 */
      const side = 4 * Math.sqrt(3)
      const scene = createMechanicsScene({
        sceneId: stampId('mechanics-concurrent-equilibrium'),
        model: 'newton_second_law',
        mass: 2,
        position: { x: 0, y: 0, z: 0 },
        velocity: { x: 0, y: 0, z: 0 },
        gravity: { x: 0, y: -g, z: 0 },
        appliedForce: { x: 8, y: 0, z: 0 },
        appliedForces: [
          { x: -4, y: side, z: 0 },
          { x: -4, y: -side, z: 0 },
        ],
        title,
      })
      return { sceneId: String(scene.id), scene }
    },
  },
  {
    id: 'dynamic-eq-baffle',
    domain: 'mechanics',
    stage: 'senior',
    label: 'lab.template.dynamicEqBaffle',
    hint: 'lab.template.dynamicEqBaffle.hint',
    tags: ['力与运动', '动态平衡', '共点力平衡'],
    createScene: (title) => {
      const scene = createMechanicsScene({
        sceneId: stampId('mechanics-dynamic-eq-baffle'),
        model: 'newton_second_law',
        mass: 2,
        position: { x: 0, y: 0, z: 0 },
        velocity: { x: 0, y: 0, z: 0 },
        gravity: { x: 0, y: -g, z: 0 },
        title,
      })
      return { sceneId: String(scene.id), scene }
    },
  },
  {
    id: 'dynamic-eq-rope-rotate',
    domain: 'mechanics',
    stage: 'senior',
    label: 'lab.template.dynamicEqRopeRotate',
    hint: 'lab.template.dynamicEqRopeRotate.hint',
    tags: ['力与运动', '动态平衡', '共点力平衡'],
    createScene: (title) => {
      const scene = createMechanicsScene({
        sceneId: stampId('mechanics-dynamic-eq-rope-rotate'),
        model: 'newton_second_law',
        mass: 2,
        position: { x: 0, y: 0, z: 0 },
        velocity: { x: 0, y: 0, z: 0 },
        gravity: { x: 0, y: -g, z: 0 },
        title,
      })
      return { sceneId: String(scene.id), scene }
    },
  },
  {
    id: 'dynamic-eq-live-knot',
    domain: 'mechanics',
    stage: 'senior',
    label: 'lab.template.dynamicEqLiveKnot',
    hint: 'lab.template.dynamicEqLiveKnot.hint',
    tags: ['力与运动', '动态平衡', '共点力平衡'],
    createScene: (title) => {
      const scene = createMechanicsScene({
        sceneId: stampId('mechanics-dynamic-eq-live-knot'),
        model: 'newton_second_law',
        mass: 2,
        position: { x: 0, y: 0, z: 0 },
        velocity: { x: 0, y: 0, z: 0 },
        gravity: { x: 0, y: -g, z: 0 },
        title,
      })
      return { sceneId: String(scene.id), scene }
    },
  },
  {
    id: 'dynamic-eq-similar-triangle',
    domain: 'mechanics',
    stage: 'senior',
    label: 'lab.template.dynamicEqSimilarTriangle',
    hint: 'lab.template.dynamicEqSimilarTriangle.hint',
    tags: ['力与运动', '动态平衡', '共点力平衡'],
    createScene: (title) => {
      const scene = createMechanicsScene({
        sceneId: stampId('mechanics-dynamic-eq-similar-triangle'),
        model: 'newton_second_law',
        mass: 2,
        position: { x: 0, y: 0, z: 0 },
        velocity: { x: 0, y: 0, z: 0 },
        gravity: { x: 0, y: -g, z: 0 },
        title,
      })
      return { sceneId: String(scene.id), scene }
    },
  },
  {
    id: 'dynamic-eq-aux-circle',
    domain: 'mechanics',
    stage: 'senior',
    label: 'lab.template.dynamicEqAuxCircle',
    hint: 'lab.template.dynamicEqAuxCircle.hint',
    tags: ['力与运动', '动态平衡', '共点力平衡'],
    createScene: (title) => {
      const scene = createMechanicsScene({
        sceneId: stampId('mechanics-dynamic-eq-aux-circle'),
        model: 'newton_second_law',
        mass: 2,
        position: { x: 0, y: 0, z: 0 },
        velocity: { x: 0, y: 0, z: 0 },
        gravity: { x: 0, y: -g, z: 0 },
        title,
      })
      return { sceneId: String(scene.id), scene }
    },
  },
  {
    id: 'apparent-weight',
    domain: 'mechanics',
    stage: 'senior',
    label: 'lab.template.apparentWeight',
    hint: 'lab.template.apparentWeight.hint',
    tags: ['力与运动', '超重失重'],
    createScene: (title) => {
      /* 电梯加速上行：人随轿厢以 a = 2 m/s² 上升，支持力 N = m(g + a) 即
         视重，由引擎加速度实时派生——竖直加速度非零的线性模型自动出现
         「视重」派生行，a_y = −g 时读数为 0 即完全失重。 */
      const scene = createMechanicsScene({
        sceneId: stampId('mechanics-apparent-weight'),
        model: 'uniformly_accelerated_motion',
        mass: 60,
        position: { x: 0, y: 0, z: 0 },
        velocity: { x: 0, y: 1, z: 0 },
        acceleration: { x: 0, y: 2, z: 0 },
        title,
      })
      return { sceneId: String(scene.id), scene }
    },
  },
  {
    id: 'chase-meeting',
    domain: 'mechanics',
    stage: 'senior',
    label: 'lab.template.chaseMeeting',
    hint: 'lab.template.chaseMeeting.hint',
    tags: ['运动学', '追及相遇'],
    createScene: (title) => {
      /* 同向匀速追及：快者 3 m/s 落后 4 m 追 1 m/s 慢者，t = 2 s 在 x = 2 m
         处相遇。两球错开一条车道（y 间距 1.4 m > 两半径之和），永不碰撞，
         双体引擎只负责真实运动学；x–t 图交点即相遇时刻。 */
      const scene = createCollisionScene({
        sceneId: stampId('mechanics-chase-meeting'),
        bodies: [
          {
            id: 'chaser',
            mass: 1,
            position: [-4, 0.7],
            velocity: [3, 0],
            radius: 0.45,
            restitution: 1,
          },
          {
            id: 'leader',
            mass: 1,
            position: [0, -0.7],
            velocity: [1, 0],
            radius: 0.45,
            restitution: 1,
          },
        ],
        boundary: { width: 24, height: 4 },
        boundaryRestitution: 1,
        title,
      })
      return { sceneId: String(scene.id), scene }
    },
  },
  {
    id: 'hooke-law',
    domain: 'mechanics',
    stage: 'junior',
    label: 'lab.template.hookeLaw',
    hint: 'lab.template.hookeLaw.hint',
    tags: ['力与运动', '弹簧', '初中'],
    createScene: (title) => {
      /* 竖直悬挂胡克台：m = 1 kg、k = 49 N/m → Δx = mg/k = 0.2 m，物块恰停
         在 anchor − L0 − Δx = 0.8 m 处（引擎 equilibrium_position 校验要求
         场景如实放置）。改 k 或 m，弹力与伸长量同步变。 */
      const mass = 1
      const stiffness = 49
      const anchor = { x: 0, y: 3, z: 0 }
      const natural = 2
      const extension = (mass * g) / stiffness
      const scene = createMechanicsScene({
        sceneId: stampId('mechanics-hooke-law'),
        model: 'spring_statics',
        mass,
        position: { x: 0, y: anchor.y - natural - extension, z: 0 },
        velocity: { x: 0, y: 0, z: 0 },
        gravity: { x: 0, y: -g, z: 0 },
        springConstant: stiffness,
        springNaturalLength: natural,
        springAnchor: anchor,
        title,
      })
      return { sceneId: String(scene.id), scene }
    },
  },
  {
    id: 'spring-oscillator',
    domain: 'mechanics',
    stage: 'senior',
    label: 'lab.template.springOscillator',
    hint: 'lab.template.springOscillator.hint',
    tags: ['振动', '弹簧', '简谐运动'],
    createScene: (title) => {
      /* 水平弹簧振子：墙在 x = −3，L0 = 2 → 平衡位置 x = −1；从 x = −0.5
         释放（A = 0.5 m），m = 1、k = 50 → T = 2π√(1/50) ≈ 0.89 s。 */
      const scene = createMechanicsScene({
        sceneId: stampId('mechanics-spring-oscillator'),
        model: 'spring_oscillator',
        mass: 1,
        position: { x: -0.5, y: 0, z: 0 },
        velocity: { x: 0, y: 0, z: 0 },
        gravity: { x: 0, y: -g, z: 0 },
        springConstant: 50,
        springNaturalLength: 2,
        springAnchor: { x: -3, y: 0, z: 0 },
        title,
      })
      return { sceneId: String(scene.id), scene }
    },
  },
  {
    id: 'circular-orbit',
    domain: 'mechanics',
    stage: 'senior',
    label: 'lab.template.circularOrbit',
    hint: 'lab.template.circularOrbit.hint',
    tags: ['万有引力', '向心力', '圆轨道', '卫星', '高中', '天体', '开普勒'],
    createScene: (title) => {
      /* 万有引力与向心力：地球 GM = 3.986×10¹⁴ m³/s²，轨道的半径 6.8×10⁶ m
         （地面以上约 420 km）—— v = √(GM/r) = 7.656 km/s、T = 93.0 min。 */
      const scene = createMechanicsScene({
        sceneId: stampId('mechanics-circular-orbit'),
        model: 'circular_orbit',
        mass: 420_000,
        gravitationalParameter: 3.986004418e14,
        orbitRadius: 6.8e6,
        title,
      })
      return { sceneId: String(scene.id), scene }
    },
  },
  {
    id: 'simple-pendulum',
    domain: 'mechanics',
    stage: 'senior',
    label: 'lab.template.simplePendulum',
    hint: 'lab.template.simplePendulum.hint',
    tags: ['振动', '单摆', '简谐运动'],
    createScene: (title) => {
      /* 摆长 2 m、悬点 (0, 3)，摆角 15° 释放——小角近似内 T = 2π√(L/g)
         ≈ 2.84 s 成立，且大得足以看清弧线。 */
      const length = 2
      const pivot = { x: 0, y: 3, z: 0 }
      const radians = (15 * Math.PI) / 180
      const scene = createMechanicsScene({
        sceneId: stampId('mechanics-simple-pendulum'),
        model: 'simple_pendulum',
        mass: 0.5,
        position: {
          x: pivot.x + length * Math.sin(radians),
          y: pivot.y - length * Math.cos(radians),
          z: 0,
        },
        velocity: { x: 0, y: 0, z: 0 },
        gravity: { x: 0, y: -g, z: 0 },
        pendulumLength: length,
        pendulumPivot: pivot,
        title,
      })
      return { sceneId: String(scene.id), scene }
    },
  },
  {
    id: 'friction-static',
    domain: 'mechanics',
    stage: 'junior',
    label: 'lab.template.frictionStatic',
    hint: 'lab.template.frictionStatic.hint',
    tags: ['力与运动', '摩擦', '初中'],
    createScene: (title) => {
      /* 弹簧测力计协议：拉力以 2 N/s 渐增，m = 2、μs = 0.5、μk = 0.3 →
         N = 19.6 N、最大静摩擦 9.8 N，t = 4.9 s 起滑；静段 f = F 逐帧同步，
         滑动瞬间 f 跌为 5.88 N——一次播放看全「等拉力→突变→恒值」。 */
      const scene = createMechanicsScene({
        sceneId: stampId('mechanics-friction-static'),
        model: 'horizontal_friction',
        mass: 2,
        position: { x: 0, y: 0.6, z: 0 },
        velocity: { x: 0, y: 0, z: 0 },
        gravity: { x: 0, y: -g, z: 0 },
        appliedForce: { x: 0, y: 0, z: 0 },
        frictionCoefficient: 0.3,
        staticFrictionCoefficient: 0.5,
        appliedForceRamp: 2,
        maxAppliedForce: 30,
        title,
      })
      return { sceneId: String(scene.id), scene }
    },
  },
  {
    id: 'friction-mu',
    domain: 'mechanics',
    stage: 'junior',
    label: 'lab.template.frictionMu',
    hint: 'lab.template.frictionMu.hint',
    tags: ['力与运动', '摩擦', '测量', '初中'],
    createScene: (title) => {
      /* 恒定拉力 15 N 立即起滑（μsN = 7.84 N < 15 N）：滑动后数据面板读
         f = μkN = 5.88 N 与 N = 19.6 N，μk = f/N 由学生自己算。 */
      const scene = createMechanicsScene({
        sceneId: stampId('mechanics-friction-mu'),
        model: 'horizontal_friction',
        mass: 2,
        position: { x: 0, y: 0.6, z: 0 },
        velocity: { x: 0, y: 0, z: 0 },
        gravity: { x: 0, y: -g, z: 0 },
        appliedForce: { x: 15, y: 0, z: 0 },
        frictionCoefficient: 0.3,
        staticFrictionCoefficient: 0.4,
        appliedForceRamp: 0,
        maxAppliedForce: 15,
        title,
      })
      return { sceneId: String(scene.id), scene }
    },
  },
]

/* ------------------------------------------------------------------ electric -- */

const electricTemplates: readonly ExperimentTemplate[] = [
  {
    id: 'point-charge',
    domain: 'electric',
    stage: 'senior',
    label: 'lab.template.pointCharge',
    hint: 'lab.template.pointCharge.hint',
    tags: ['电场'],
    createScene: (title) => {
      const scene = createPointChargeScene({
        sceneId: stampId('electric-point-charge'),
        charges: [{ id: 'source-1', charge: 5e-6, position: { x: 0, y: 0, z: 0 } }],
        samplePoint: { x: 0.2, y: 0, z: 0 },
        title,
      })
      return { sceneId: String(scene.id), scene }
    },
  },
  {
    id: 'multi-point-charge',
    domain: 'electric',
    stage: 'senior',
    label: 'lab.template.multiPointCharge',
    hint: 'lab.template.multiPointCharge.hint',
    tags: ['电场', '叠加'],
    createScene: (title) => {
      const scene = createPointChargeScene({
        sceneId: stampId('electric-multi-point-charge'),
        charges: [
          { id: 'source-1', charge: 4e-6, position: { x: -0.1, y: 0, z: 0 } },
          { id: 'source-2', charge: -4e-6, position: { x: 0.1, y: 0, z: 0 } },
        ],
        samplePoint: { x: 0, y: 0.1, z: 0 },
        title,
      })
      return { sceneId: String(scene.id), scene }
    },
  },
  {
    id: 'uniform-electric',
    domain: 'electric',
    stage: 'senior',
    label: 'lab.template.uniformElectric',
    hint: 'lab.template.uniformElectric.hint',
    tags: ['电场'],
    createScene: (title) => {
      /* A real uniform-field scene: the charged小球 enters horizontally and
         the constant qE curves it into a projectile-like parabola — the
         electric analogue of 平抛. A point-charge scene here would draw radial
         field lines and contradict the template's own name. */
      const scene = createElectricScene({
        sceneId: stampId('electric-uniform-particle'),
        charge: 1e-6,
        mass: 0.01,
        position: { x: -2.5, y: 0.5, z: 0 },
        velocity: { x: 2, y: 0, z: 0 },
        electricFieldStrength: 1e4,
        electricFieldDirection: 'down',
        duration: 3,
        title,
      })
      return { sceneId: String(scene.id), scene }
    },
  },
  {
    id: 'parallel-plate',
    domain: 'electric',
    stage: 'senior',
    label: 'lab.template.parallelPlate',
    hint: 'lab.template.parallelPlate.hint',
    tags: ['电场', '偏转'],
    createScene: (title) => {
      const scene = createParallelPlateScene({
        sceneId: stampId('electric-parallel-plate'),
        title,
      })
      return { sceneId: String(scene.id), scene }
    },
  },
]

/* ------------------------------------------------------------------ magnetic -- */

const magneticTemplates: readonly ExperimentTemplate[] = [
  {
    id: 'straight-wire-field',
    domain: 'magnetic',
    stage: 'junior',
    label: 'lab.template.straightWireField',
    hint: 'lab.template.straightWireField.hint',
    tags: ['电生磁', '安培定则', '通电直导线', '磁场', '初中', '右手螺旋'],
    createScene: (title) => {
      /* 通电直导线周围的磁场：10 A 的电流在 5 cm 处产生 40 µT，10 cm 处正好
         20 µT —— μ₀ 里的 π 与 2πr 抵消，两个读数都是整数。导线画成垂直纸面
         （⊙ 出纸面），磁场就是一圈圈同心圆，安培定则直接读得出来。 */
      const scene = createStraightWireFieldScene({ sceneId: stampId('magnetic-straight-wire') })
      return {
        sceneId: String(scene.id),
        scene: { ...scene, metadata: { ...scene.metadata, title } },
      }
    },
  },
  {
    id: 'solenoid-field',
    domain: 'magnetic',
    stage: 'junior',
    label: 'lab.template.solenoidField',
    hint: 'lab.template.solenoidField.hint',
    tags: ['电生磁', '通电螺线管', '安培定则', '磁场', '初中', '匝数', '右手螺旋定则'],
    createScene: (title) => {
      /* 通电螺线管内部的磁场：n = N/L = 2000 匝/米、I = 5 A → B = μ₀nI =
         4π×10⁻³ T ≈ 12.57 mT，匝数翻到 800 磁场正好翻倍；管口处恰好是管内的
         一半。N 极所在端由安培定则给出，电流反向南北极互换。 */
      const scene = createSolenoidFieldScene({ sceneId: stampId('magnetic-solenoid') })
      return {
        sceneId: String(scene.id),
        scene: { ...scene, metadata: { ...scene.metadata, title } },
      }
    },
  },
  {
    id: 'electromagnet',
    domain: 'magnetic',
    stage: 'junior',
    label: 'lab.template.electromagnet',
    hint: 'lab.template.electromagnet.hint',
    tags: ['电磁铁', '电生磁', '铁芯', '安培定则', '磁场', '初中', '磁性强弱'],
    createScene: (title) => {
      /* 电磁铁：N = 200 匝绕在 20 cm 上、I = 1 A。空气芯只有 1.257 mT，插上
         μ_r = 200 的铁芯变成 0.2513 T；吸力按 B² 走，于是 4 cm² 的极面从
         0.25 mN 变成 10.05 N —— 一句话：铁芯把吸力抬高了四万倍。 */
      const scene = createElectromagnetScene({ sceneId: stampId('magnetic-electromagnet') })
      return {
        sceneId: String(scene.id),
        scene: { ...scene, metadata: { ...scene.metadata, title } },
      }
    },
  },
  {
    id: 'motor',
    domain: 'magnetic',
    stage: 'junior',
    label: 'lab.template.motor',
    hint: 'lab.template.motor.hint',
    tags: ['电动机', '安培力', '磁场对电流的作用', '左手定则', '初中', '换向器', '力矩'],
    createScene: (title) => {
      /* 电动机：0.5 T 的磁场里，100 匝、6 cm × 4 cm 的线圈通 2 A 电流。两条边
         各受 F = BIL = 0.06 N，方向相反相距 4 cm，力矩 τ = nBIA·cosθ 最大
         0.24 N·m；转过 90° 力矩恰好为零 —— 那就是换向器要跨过去的平衡位置。 */
      const scene = createMotorScene({ sceneId: stampId('magnetic-motor') })
      return {
        sceneId: String(scene.id),
        scene: { ...scene, metadata: { ...scene.metadata, title } },
      }
    },
  },
  {
    id: 'magnetic-circular',
    domain: 'magnetic',
    stage: 'senior',
    label: 'lab.template.magnetic',
    hint: 'lab.template.magnetic.hint',
    tags: ['磁场'],
    createScene: (title) => {
      const scene = createMagneticScene({
        sceneId: stampId('magnetic-circular'),
        charge: 1.6e-19,
        mass: 1.67e-27,
        velocity: { x: 2e6, y: 0, z: 0 },
        magneticFieldStrength: 0.5,
        magneticFieldDirection: 'into_page',
        title,
      })
      return { sceneId: String(scene.id), scene }
    },
  },
]

/* ------------------------------------------------------------------- circuit -- */

const circuitTemplates: readonly ExperimentTemplate[] = [
  {
    id: 'series-circuit',
    domain: 'circuit',
    stage: 'junior',
    label: 'lab.template.seriesCircuit',
    hint: 'lab.template.seriesCircuit.hint',
    tags: ['电路', '串联'],
    createScene: (title) => {
      const scene = createSeriesCircuitScene({
        sceneId: stampId('circuit-series'),
        title,
      })
      return { sceneId: String(scene.id), scene }
    },
  },
  {
    id: 'parallel-circuit',
    domain: 'circuit',
    stage: 'junior',
    label: 'lab.template.parallelCircuit',
    hint: 'lab.template.parallelCircuit.hint',
    tags: ['电路', '并联'],
    createScene: (title) => {
      const scene = createParallelCircuitScene({
        sceneId: stampId('circuit-parallel'),
        title,
      })
      return { sceneId: String(scene.id), scene }
    },
  },
  {
    id: 'mixed-circuit',
    domain: 'circuit',
    stage: 'junior',
    label: 'lab.template.mixedCircuit',
    hint: 'lab.template.mixedCircuit.hint',
    tags: ['电路', '混联'],
    createScene: (title) => {
      const scene = createMixedCircuitScene({
        sceneId: stampId('circuit-mixed'),
        title,
      })
      return { sceneId: String(scene.id), scene }
    },
  },
  {
    id: 'short-circuit',
    domain: 'circuit',
    stage: 'junior',
    label: 'lab.template.shortCircuit',
    hint: 'lab.template.shortCircuit.hint',
    tags: ['短路', '电路', '安全用电', '初中', '内阻', '欧姆定律', '故障'],
    createScene: (title) => {
      /* 短路：负载整个拿掉，只剩电源、开关、电流表。E = 6 V、内阻 0.5 Ω →
         I = E/r = 12 A，路端电压 0 V —— 限制电流的只有电源内阻。 */
      const scene = createShortCircuitScene({ sceneId: stampId('circuit-short') })
      return {
        sceneId: String(scene.id),
        scene: { ...scene, metadata: { ...scene.metadata, title } },
      }
    },
  },
  {
    id: 'rheostat-circuit',
    domain: 'circuit',
    stage: 'junior',
    label: 'lab.template.rheostat',
    hint: 'lab.template.rheostat.hint',
    tags: ['电路', '动态电路'],
    createScene: (title) => {
      const scene = createRheostatCircuitScene({
        sceneId: stampId('circuit-rheostat'),
        title,
      })
      return { sceneId: String(scene.id), scene }
    },
  },
  {
    id: 'va-resistance',
    domain: 'circuit',
    stage: 'junior',
    label: 'lab.template.vaResistance',
    hint: 'lab.template.vaResistance.hint',
    tags: ['电路', '欧姆定律', '初中', '伏安法'],
    createScene: (title) => {
      /* 伏安法测电阻：定值电阻扮演待测 Rx，滑动变阻器移动工作点，读出多组
         U、I 由 R = U/I 求值 —— 与教材同一套接线。 */
      const scene = createRheostatCircuitScene({
        sceneId: stampId('circuit-va-resistance'),
        voltage: 3,
        fixedResistance: 5,
        totalResistance: 20,
        sliderPosition: 0.25,
        title,
        description: '移动滑片改变工作点，读出多组 U、I，由 R = U/I 求出待测电阻。',
      })
      return { sceneId: String(scene.id), scene }
    },
  },
  {
    id: 'bulb-power',
    domain: 'circuit',
    stage: 'junior',
    label: 'lab.template.bulbPower',
    hint: 'lab.template.bulbPower.hint',
    tags: ['电路', '电功率', '初中'],
    createScene: (title) => {
      /* 测小灯泡电功率：灯泡按额定 2.5 V / 0.3 A 的定值电阻近似（R ≈ 8.3 Ω）。
         引擎解线性电阻网络，灯丝温度非线性不在模型内 —— P = UI 的测法本身
         不受影响，读数即功率。 */
      const scene = createRheostatCircuitScene({
        sceneId: stampId('circuit-bulb-power'),
        voltage: 4.5,
        fixedResistance: 8.3,
        totalResistance: 20,
        sliderPosition: 0.3,
        title,
        description: '调节滑片让灯泡电压达到额定值，P = UI 直接读出实际电功率。',
      })
      return { sceneId: String(scene.id), scene }
    },
  },
  {
    id: 'emf-measurement',
    domain: 'circuit',
    stage: 'senior',
    label: 'lab.template.emfMeasurement',
    hint: 'lab.template.emfMeasurement.hint',
    tags: ['电路', '电动势', '内阻'],
    createScene: (title) => {
      const scene = createEmfMeasurementScene({
        sceneId: stampId('circuit-emf'),
        title,
      })
      return { sceneId: String(scene.id), scene }
    },
  },
]

/* -------------------------------------------------------------------- optics -- */

const opticsTemplates: readonly ExperimentTemplate[] = [
  {
    id: 'pinhole',
    domain: 'optics',
    stage: 'junior',
    label: 'lab.template.pinhole',
    hint: 'lab.template.pinhole.hint',
    tags: ['小孔成像', '光的直线传播', '初中', '倒立的像', '光学', '影'],
    createScene: (title) => {
      /* 小孔成像：6 cm 的箭头在孔前 30 cm，孔后 15 cm 的屏上得到 3 cm 的倒像
         —— v/u = 1/2，两个数都是整数，因为 6 的一半就是 3。 */
      const scene = createPinholeScene({ sceneId: stampId('optics-pinhole') })
      return {
        sceneId: String(scene.id),
        scene: { ...scene, metadata: { ...scene.metadata, title } },
      }
    },
  },
  {
    id: 'total-reflection',
    domain: 'optics',
    stage: 'junior',
    label: 'lab.template.totalReflection',
    hint: 'lab.template.totalReflection.hint',
    tags: ['全反射', '折射', '临界角', '初中', '光学', '光纤', 'Snell'],
    createScene: (title) => {
      /* 全反射：玻璃（n = 1.5）→ 空气（n = 1），临界角 arcsin(1/1.5) = 41.8°。
         45° 入射已过临界角，折射光线不复存在 —— 光被全部反射回去。 */
      const scene = createTotalReflectionScene({ sceneId: stampId('optics-total-reflection') })
      return {
        sceneId: String(scene.id),
        scene: { ...scene, metadata: { ...scene.metadata, title } },
      }
    },
  },
  {
    id: 'plane-mirror',
    domain: 'optics',
    stage: 'junior',
    label: 'lab.template.planeMirror',
    hint: 'lab.template.planeMirror.hint',
    tags: ['光学', '初中', '平面镜'],
    createScene: (title) => {
      /* 探究平面镜成像特点：蜡烛在玻璃板前 10 cm，光屏一开始就摆在像的位置
         (镜后 10 cm) —— 「光屏上接不到像」从第一帧就可观察，虚像由此立住。 */
      const scene = createPlaneMirrorScene({
        sceneId: stampId('optics-plane-mirror'),
      })
      return {
        sceneId: String(scene.id),
        scene: { ...scene, metadata: { ...scene.metadata, title } },
      }
    },
  },
  {
    id: 'convex-lens',
    domain: 'optics',
    stage: 'junior',
    label: 'lab.template.convexLens',
    hint: 'lab.template.convexLens.hint',
    tags: ['光学', '初中', '凸透镜', '成像规律'],
    createScene: (title) => {
      /* 凸透镜成像规律：f = 10 cm、u = 30 cm 起步（u > 2f，倒立缩小实像），
         光屏默认停在清晰像平面。学生把 u 扫过 2f、f 就复现整张成像规律表。 */
      const scene = createConvexLensScene({
        sceneId: stampId('optics-convex-lens'),
      })
      return {
        sceneId: String(scene.id),
        scene: { ...scene, metadata: { ...scene.metadata, title } },
      }
    },
  },
  {
    id: 'concave-mirror',
    domain: 'optics',
    stage: 'junior',
    label: 'lab.template.concaveMirror',
    hint: 'lab.template.concaveMirror.hint',
    tags: ['光学', '初中', '凹面镜', '球面镜'],
    createScene: (title) => {
      /* 凹面镜成像：f = 10 cm、u = 30 cm 起步（u > 2f，倒立缩小实像成在镜
         前），光屏默认停在镜前的清晰像平面。u 扫过 2f、f 复现成像规律表；
         把 f 拖成负值即变凸面镜（永远正立缩小的虚像）。 */
      const scene = createConcaveMirrorScene({
        sceneId: stampId('optics-concave-mirror'),
      })
      return {
        sceneId: String(scene.id),
        scene: { ...scene, metadata: { ...scene.metadata, title } },
      }
    },
  },
  {
    id: 'convex-mirror',
    domain: 'optics',
    stage: 'junior',
    label: 'lab.template.convexMirror',
    hint: 'lab.template.convexMirror.hint',
    tags: ['光学', '初中', '凸面镜', '后视镜', '球面镜'],
    createScene: (title) => {
      /* 凸面镜后视镜：f = −10 cm、后车在 30 cm 外。发散镜没有分区可扫 ——
         无论物距多远都是正立、缩小的虚像，光屏永远接不到。学生拖物距验证
         「像变小但视野变大」，正是后视镜「物体比看起来更近」的由来。 */
      const scene = createConvexMirrorScene({
        sceneId: stampId('optics-convex-mirror'),
      })
      return {
        sceneId: String(scene.id),
        scene: { ...scene, metadata: { ...scene.metadata, title } },
      }
    },
  },
]

/* ----------------------------------------------------------------- acoustics -- */

const acousticsTemplates: readonly ExperimentTemplate[] = [
  {
    id: 'echo-ranging',
    domain: 'acoustics',
    stage: 'junior',
    label: 'lab.template.echoRanging',
    hint: 'lab.template.echoRanging.hint',
    tags: ['声学', '初中', '回声', '声速'],
    createScene: (title) => {
      /* 回声测距：峭壁在 340 m 外、15 ℃ 空气声速 340 m/s —— 往返恰好 2.0 s，
         正是教材例题的数字。学生改峭壁距离或换介质，重测回声时间验证
         d = v·t/2。 */
      const scene = createEchoRangingScene({
        sceneId: stampId('acoustics-echo-ranging'),
      })
      return {
        sceneId: String(scene.id),
        scene: { ...scene, metadata: { ...scene.metadata, title } },
      }
    },
  },
  {
    id: 'noise',
    domain: 'acoustics',
    stage: 'junior',
    label: 'lab.template.noise',
    hint: 'lab.template.noise.hint',
    tags: ['噪声', '声级', '分贝', '初中', '声学', '隔声', '噪声控制'],
    createScene: (title) => {
      /* 噪声：声源功率级 100 dB 的机器，1 m 处读 89.0 dB、2 m 处 83.0 dB ——
         距离加倍少 6 dB（声强只剩四分之一）；再加一道 15 dB 的屏障再减 15。 */
      const scene = createNoiseBarrierScene({ sceneId: stampId('acoustics-noise') })
      return {
        sceneId: String(scene.id),
        scene: { ...scene, metadata: { ...scene.metadata, title } },
      }
    },
  },
]

/* --------------------------------------------------------------------- fluid -- */

const fluidTemplates: readonly ExperimentTemplate[] = [
  {
    id: 'buoyancy',
    domain: 'fluid',
    stage: 'junior',
    label: 'lab.template.buoyancy',
    hint: 'lab.template.buoyancy.hint',
    tags: ['浮力', '初中', '阿基米德原理', '称重法'],
    createScene: (title) => {
      /* 探究浮力的大小：100 cm³ / 270 g 的铝块（ρ = 2.7 g/cm³）在水里缓慢下放。
         G = 2.646 N，全浸后 F_浮 = 0.98 N、读数 1.666 N —— 每个数都是整数级。
         继续往深处放读数不变，这就是「浮力与深度无关」；把质量调到 60 g 物块
         就浮起来，换盐水浮力随之变大。 */
      const scene = createArchimedesScene({
        sceneId: stampId('fluid-buoyancy'),
      })
      return {
        sceneId: String(scene.id),
        scene: { ...scene, metadata: { ...scene.metadata, title } },
      }
    },
  },
  {
    id: 'solid-pressure',
    domain: 'fluid',
    stage: 'junior',
    label: 'lab.template.solidPressure',
    hint: 'lab.template.solidPressure.hint',
    tags: ['压强', '压力', '初中', '受力面积', '压力的作用效果'],
    createScene: (title) => {
      /* 探究压力的作用效果：同一个 20 N 的压力，先压 200 cm² 的面（1000 Pa），
         再压 50 cm² 的面（4000 Pa）。压力一动不动，压强翻四倍 —— 这正是
         「压力不是压强」最干净的一次演示，两个数都是整数倍关系。 */
      const scene = createSolidPressureScene({ sceneId: stampId('fluid-solid-pressure') })
      return {
        sceneId: String(scene.id),
        scene: { ...scene, metadata: { ...scene.metadata, title } },
      }
    },
  },
  {
    id: 'liquid-pressure',
    domain: 'fluid',
    stage: 'junior',
    label: 'lab.template.liquidPressure',
    hint: 'lab.template.liquidPressure.hint',
    tags: ['压强', '液体压强', '初中', '深度', '密度'],
    createScene: (title) => {
      /* 探究液体内部的压强：水（1000 kg/m³）中 20 cm 深处 1960 Pa、40 cm 深处
         3920 Pa —— 深度加倍压强加倍；同样 20 cm 换成盐水（1100 kg/m³）是 2156 Pa。
         两次比较各只动一个量，ρgh 的两条正比关系一次都不用讲。 */
      const scene = createLiquidPressureScene({ sceneId: stampId('fluid-liquid-pressure') })
      return {
        sceneId: String(scene.id),
        scene: { ...scene, metadata: { ...scene.metadata, title } },
      }
    },
  },
  {
    id: 'atmospheric-pressure',
    domain: 'fluid',
    stage: 'junior',
    label: 'lab.template.atmosphericPressure',
    hint: 'lab.template.atmosphericPressure.hint',
    tags: ['大气压', '大气压强', '初中', '托里拆利', '马德堡半球'],
    createScene: (title) => {
      /* 大气压的测量：p₀ = 101300 Pa 让汞柱停在 760 mm —— 课本上的 760 mmHg
         的来历；同一个 p₀ 压在半径 5 cm 的马德堡半球上要 796 N 才能拉开，
         相当于提起一个 81 kg 的人。这两个数场景里一个都没写，全是算出来的。 */
      const scene = createAtmosphericPressureScene({
        sceneId: stampId('fluid-atmospheric-pressure'),
      })
      return {
        sceneId: String(scene.id),
        scene: { ...scene, metadata: { ...scene.metadata, title } },
      }
    },
  },
]

/* ------------------------------------------------------------------- thermal -- */

const thermalTemplates: readonly ExperimentTemplate[] = [
  {
    id: 'thermometer',
    domain: 'thermal',
    stage: 'junior',
    label: 'lab.template.thermometer',
    hint: 'lab.template.thermometer.hint',
    tags: ['温度计', '刻度', '量程', '分度值', '初中', '热学', '固定点', '膨胀'],
    createScene: (title) => {
      /* 温度计的刻度：0.1 cm³ 的泡 + 0.16 mm 的细管 + β = 2×10⁻⁴ 的液体 →
         每摄氏度液柱升 0.9947 mm。冰水 0 °C 与沸水 100 °C 是这把尺子的两个
         固定点，它们之间的距离被分成 100 等份。 */
      const scene = createThermometerCalibrationScene({ sceneId: stampId('thermal-thermometer') })
      return {
        sceneId: String(scene.id),
        scene: { ...scene, metadata: { ...scene.metadata, title } },
      }
    },
  },
  {
    id: 'crystal-melting',
    domain: 'thermal',
    stage: 'junior',
    label: 'lab.template.crystalMelting',
    hint: 'lab.template.crystalMelting.hint',
    tags: ['热学', '初中', '熔化', '晶体', '比热容'],
    createScene: (title) => {
      /* 探究晶体的熔化过程：100 g 冰、50 W 恒功率。升温 84 s 到 0 ℃，熔化
         668 s 温度一动不动，再升温 84 s 到 10 ℃ —— 水平段占了图像的四分之三，
         「熔化吸热但温度不变」不用讲就能看见。把熔化热改成 0 就是非晶体。 */
      const scene = createCrystalMeltingScene({
        sceneId: stampId('thermal-crystal-melting'),
      })
      return {
        sceneId: String(scene.id),
        scene: { ...scene, metadata: { ...scene.metadata, title } },
      }
    },
  },
  {
    id: 'boiling-water',
    domain: 'thermal',
    stage: 'junior',
    label: 'lab.template.boilingWater',
    hint: 'lab.template.boilingWater.hint',
    tags: ['沸腾', '水的沸腾', '汽化', '初中', '热学', '温度不变', '物态变化'],
    createScene: (title) => {
      /* 水的沸腾：500 g 水从 20 °C 起、500 W 加热，336 s 到 100 °C 后温度停住，
         接下来 2260 s 的热全部用于汽化 —— 温度不变而持续吸热。 */
      const scene = createBoilingWaterScene({ sceneId: stampId('thermal-boiling') })
      return {
        sceneId: String(scene.id),
        scene: { ...scene, metadata: { ...scene.metadata, title } },
      }
    },
  },
  {
    id: 'heat-capacity-comparison',
    domain: 'thermal',
    stage: 'junior',
    label: 'lab.template.heatCapacityComparison',
    hint: 'lab.template.heatCapacityComparison.hint',
    tags: ['热学', '初中', '比热容', '吸热'],
    createScene: (title) => {
      /* 比较不同物质的吸热能力：等质量的水和煤油、相同的 50 W 加热器、加热
         420 s。两边各吸 21000 J，水升 50 ℃、煤油升 100 ℃，比热容的反比直接
         写在两支温度计上。 */
      const scene = createHeatCapacityComparisonScene({
        sceneId: stampId('thermal-heat-capacity'),
      })
      return {
        sceneId: String(scene.id),
        scene: { ...scene, metadata: { ...scene.metadata, title } },
      }
    },
  },
]

/* ----------------------------------------------------------------- composite -- */

const compositeTemplates: readonly ExperimentTemplate[] = [
  {
    id: 'velocity-selector',
    domain: 'composite',
    stage: 'senior',
    label: 'lab.template.velocitySelector',
    hint: 'lab.template.velocitySelector.hint',
    tags: ['复合场'],
    createScene: (title) => {
      /* Defaults are chosen so v₀ = E/B exactly (E = 2.0e4 V/m, B = 0.20 T,
         v₀ = 1.0e5 m/s) AND the two forces actually oppose: with q > 0 and v
         along +x, qE points up only cancels qv×B when B points OUT of the page.
         The student breaks the balance by editing v₀ in the Lab. */
      const scene = createVelocitySelectorScene({
        sceneId: stampId('composite-velocity-selector'),
        charge: 1.6e-19,
        mass: 1.67e-27,
        velocity: { x: 1.0e5, y: 0, z: 0 },
        electricFieldStrength: 2.0e4,
        electricFieldDirection: 'up',
        magneticFieldStrength: 0.2,
        magneticFieldOrientation: 'out_of_page',
        regionWidth: 0.4,
        regionHeight: 0.2,
        title,
      })
      return { sceneId: String(scene.id), scene }
    },
  },
  {
    id: 'mass-spectrometer',
    domain: 'composite',
    stage: 'senior',
    label: 'lab.template.massSpectrometer',
    hint: 'lab.template.massSpectrometer.hint',
    tags: ['复合场'],
    createScene: (title) => {
      /* Field magnitudes are chosen so the apparatus is legible as well as
         correct: v = E/B = 1.0e5 m/s selects, and the deflection radius
         r = mv/(qB) ≈ 0.52 m is comparable to the 1.2 m deflection region, so the
         arc is a visible curve inside the apparatus rather than a proton-scale
         curl a student cannot see. */
      const scene = createMassSpectrometerScene({
        sceneId: stampId('composite-mass-spectrometer'),
        charge: 1.6e-19,
        mass: 1.67e-27,
        velocity: { x: 1.0e5, y: 0, z: 0 },
        electricFieldStrength: 200,
        electricFieldDirection: 'up',
        magneticFieldStrength: 2.0e-3,
        magneticFieldOrientation: 'out_of_page',
        deflectionWidth: 1.2,
        deflectionHeight: 1.2,
        duration: 2.4e-5,
        title,
      })
      return { sceneId: String(scene.id), scene }
    },
  },
  {
    id: 'composite-eb',
    domain: 'composite',
    stage: 'senior',
    label: 'lab.template.compositeEB',
    hint: 'lab.template.compositeEB.hint',
    tags: ['复合场', 'E+B'],
    createScene: (title) => {
      /* B out of the page so qE (up) and qv×B (down) oppose at q > 0, v ∥ +x —
         the crossed-field drift world, not a rigged double-deflection. */
      const scene = createCompositeFieldScene({
        sceneId: stampId('composite-eb'),
        charge: 1.6e-19,
        mass: 1.67e-27,
        velocity: { x: 1.0e5, y: 0, z: 0 },
        electricFieldStrength: 2.0e4,
        electricFieldDirection: 'up',
        magneticFieldStrength: 0.2,
        magneticFieldOrientation: 'out_of_page',
        title,
      })
      return { sceneId: String(scene.id), scene }
    },
  },
  {
    id: 'composite-ebg',
    domain: 'composite',
    stage: 'senior',
    label: 'lab.template.compositeEBG',
    hint: 'lab.template.compositeEBG.hint',
    tags: ['复合场', 'E+B+g'],
    createScene: (title) => {
      const scene = createCompositeFieldScene({
        sceneId: stampId('composite-ebg'),
        charge: 1.6e-19,
        mass: 1.67e-27,
        velocity: { x: 1.0e5, y: 0, z: 0 },
        electricFieldStrength: 2.0e4,
        electricFieldDirection: 'up',
        magneticFieldStrength: 0.2,
        magneticFieldOrientation: 'out_of_page',
        gravity: 9.8,
        /* Gravity is off by default in the factory (most composite questions
           neglect it); in the three-field experiment it is the point. */
        observableVisibility: { gravityForce: true },
        title,
      })
      return { sceneId: String(scene.id), scene }
    },
  },
  {
    id: 'multi-region-field',
    domain: 'composite',
    stage: 'senior',
    label: 'lab.template.multiRegion',
    hint: 'lab.template.multiRegion.hint',
    tags: ['复合场', '多场区'],
    createScene: (title) => {
      const scene = createMultiRegionFieldScene({
        sceneId: stampId('composite-multi-region'),
        charge: 1.6e-19,
        mass: 1.67e-27,
        velocity: { x: 1.0e5, y: 0, z: 0 },
        electricFieldStrength: 2.0e4,
        electricFieldDirection: 'up',
        magneticFieldStrength: 0.2,
        magneticFieldOrientation: 'out_of_page',
        title,
      })
      return { sceneId: String(scene.id), scene }
    },
  },
  {
    id: 'cyclotron',
    domain: 'composite',
    stage: 'senior',
    label: 'lab.template.cyclotron',
    hint: 'lab.template.cyclotron.hint',
    tags: ['复合场'],
    createScene: (title) => {
      const scene = createCyclotronScene({
        sceneId: stampId('composite-cyclotron'),
        title,
      })
      return { sceneId: String(scene.id), scene }
    },
  },
]

/* ---------------------------------------------------------------- induction -- */

const inductionTemplates: readonly ExperimentTemplate[] = [
  {
    id: 'induction-bar-motion',
    domain: 'induction',
    stage: 'senior',
    label: 'lab.template.inductionBarMotion',
    hint: 'lab.template.inductionBarMotion.hint',
    tags: ['电磁感应', '高中'],
    createScene: (title) => {
      const scene = createBarMotionScene({
        sceneId: stampId('induction-bar-motion'),
        title,
      })
      return { sceneId: String(scene.id), scene }
    },
  },
  {
    id: 'transformer',
    domain: 'induction',
    stage: 'senior',
    label: 'lab.template.transformer',
    hint: 'lab.template.transformer.hint',
    tags: ['变压器', '理想变压器', '匝数比', '高中', '电磁感应', '升压', '降压'],
    createScene: (title) => {
      /* 理想变压器：1000 匝进 200 匝出，220 V / 0.1 A —— 电压降到 44 V，
         电流升到 0.5 A，而功率始终 22 W。 */
      const scene = createTransformerBenchScene({ sceneId: stampId('induction-transformer') })
      return {
        sceneId: String(scene.id),
        scene: { ...scene, metadata: { ...scene.metadata, title } },
      }
    },
  },
  {
    id: 'induction-double-bar-momentum',
    domain: 'induction',
    stage: 'senior',
    label: 'lab.template.inductionDoubleBarMomentum',
    hint: 'lab.template.inductionDoubleBarMomentum.hint',
    tags: ['电磁感应', '高中', '双棒', '动量守恒'],
    createScene: (title) => {
      /* 双棒冲量型：棒 1 在前，以 2 m/s 远离静止的棒 2 —— 磁力刹前棒、拽后棒，
         两棒间距只增不减，永不相撞（若把运动棒放在后方，相对位移 τ·u₀ 会让它
         直接穿过前棒，引擎不建模碰撞）。无外力 → 系统动量守恒，共同速度
         v = m₁v₀/(m₁+m₂) = 1 m/s；相对速度按 u(t) = u₀·e^(−t/τ) 衰减，
         τ = R·m₁m₂/(B²L²(m₁+m₂)) = 0.25 s，一次运行内看完整个交换过程。 */
      const scene = createDoubleBarRailScene({
        sceneId: stampId('induction-double-bar-momentum'),
        title,
        magneticFluxDensity: 0.5,
        barLength: 20,
        resistance: 0.1,
        barMasses: [50, 50],
        barVelocities: [2, 0],
        barPositions: [20, -20],
      })
      return { sceneId: String(scene.id), scene }
    },
  },
  {
    id: 'induction-double-bar-force',
    domain: 'induction',
    stage: 'senior',
    label: 'lab.template.inductionDoubleBarForce',
    hint: 'lab.template.inductionDoubleBarForce.hint',
    tags: ['电磁感应', '高中', '双棒', '恒定外力'],
    createScene: (title) => {
      /* 双棒恒力型：0.1 N 恒定外力拉前棒 1。终态相对速度
         u∞ = F·R·m₂/(B²L²(m₁+m₂)) = 0.5 m/s，终态电流 I∞ = F·m₂/(BL(m₁+m₂)) = 0.5 A，
         两棒共同加速度 a = F/(m₁+m₂) = 1 m/s²。 */
      const scene = createDoubleBarRailScene({
        sceneId: stampId('induction-double-bar-force'),
        title,
        magneticFluxDensity: 0.5,
        barLength: 20,
        resistance: 0.1,
        barMasses: [50, 50],
        barVelocities: [0, 0],
        externalForce: 0.1,
        barPositions: [20, -20],
      })
      return { sceneId: String(scene.id), scene }
    },
  },
  {
    id: 'induction-flux-change',
    domain: 'induction',
    stage: 'senior',
    label: 'lab.template.inductionFluxChange',
    hint: 'lab.template.inductionFluxChange.hint',
    tags: ['电磁感应', '高中'],
    createScene: (title) => {
      const scene = createFluxChangeScene({
        sceneId: stampId('induction-flux-change'),
        title,
      })
      return { sceneId: String(scene.id), scene }
    },
  },
]

/* --------------------------------------------------------------------- wave -- */

const waveTemplates: readonly ExperimentTemplate[] = [
  {
    id: 'wave-travelling',
    domain: 'wave',
    stage: 'junior',
    label: 'lab.template.waveTravelling',
    hint: 'lab.template.waveTravelling.hint',
    tags: ['机械波', '初中', '波速', 'v = λf'],
    createScene: (title) => {
      /* 绳上的简谐横波：A = 5 cm、λ = 0.4 m、f = 5 Hz、绳长 1.2 m —— v = λf = 2 m/s、
         T = 0.2 s，正是教材建立 v = λf 的那组数。标记质点只上下振动、不随波走。 */
      const scene = createTravellingWaveScene({ sceneId: stampId('wave-travelling'), title })
      return { sceneId: String(scene.id), scene }
    },
  },
  {
    id: 'wave-interference',
    domain: 'wave',
    stage: 'senior',
    label: 'lab.template.waveInterference',
    hint: 'lab.template.waveInterference.hint',
    tags: ['机械波', '高中', '干涉', '路程差'],
    createScene: (title) => {
      /* 双源干涉：两个 3 cm 的相干波源相距 0.8 m，λ = 0.2 m、f = 10 Hz；观察点到两源
         1.0 m 与 1.4 m，路程差 0.4 m = 2λ 是加强点，合振幅 6 cm。拖路程差到 0.1 m
         （λ/2）就变成减弱点。 */
      const scene = createWaveInterferenceScene({ sceneId: stampId('wave-interference'), title })
      return { sceneId: String(scene.id), scene }
    },
  },
  {
    id: 'wave-standing',
    domain: 'wave',
    stage: 'senior',
    label: 'lab.template.waveStanding',
    hint: 'lab.template.waveStanding.hint',
    tags: ['机械波', '高中', '驻波', '谐波'],
    createScene: (title) => {
      /* 两端固定的弦驻波：L = 1.0 m、v = 40 m/s、二次谐波 —— λ = 2L/n = 1.0 m、
         f₂ = n·v/(2L) = 40 Hz，波节在 0 / 0.5 / 1.0 m。改 n 复现整张谐波表。 */
      const scene = createStandingWaveScene({ sceneId: stampId('wave-standing'), title })
      return { sceneId: String(scene.id), scene }
    },
  },
  {
    id: 'wave-longitudinal',
    domain: 'wave',
    stage: 'senior',
    label: 'lab.template.waveLongitudinal',
    hint: 'lab.template.waveLongitudinal.hint',
    tags: ['机械波', '高中', '纵波', '压缩', '稀疏'],
    createScene: (title) => {
      const scene = createLongitudinalWaveScene({ sceneId: stampId('wave-longitudinal'), title })
      return { sceneId: String(scene.id), scene }
    },
  },
  {
    id: 'wave-reflection-refraction',
    domain: 'wave',
    stage: 'senior',
    label: 'lab.template.waveBoundary',
    hint: 'lab.template.waveBoundary.hint',
    tags: ['机械波', '高中', '反射', '折射'],
    createScene: (title) => {
      const scene = createReflectionRefractionScene({
        sceneId: stampId('wave-reflection-refraction'),
        title,
      })
      return { sceneId: String(scene.id), scene }
    },
  },
  {
    id: 'wave-diffraction',
    domain: 'wave',
    stage: 'senior',
    label: 'lab.template.waveDiffraction',
    hint: 'lab.template.waveDiffraction.hint',
    tags: ['机械波', '高中', '单缝', '衍射'],
    createScene: (title) => {
      const scene = createDiffractionScene({ sceneId: stampId('wave-diffraction'), title })
      return { sceneId: String(scene.id), scene }
    },
  },
  {
    id: 'wave-doppler',
    domain: 'wave',
    stage: 'senior',
    label: 'lab.template.waveDoppler',
    hint: 'lab.template.waveDoppler.hint',
    tags: ['机械波', '高中', '多普勒', '频移'],
    createScene: (title) => {
      const scene = createDopplerScene({ sceneId: stampId('wave-doppler'), title })
      return { sceneId: String(scene.id), scene }
    },
  },
]

/* ----------------------------------------------------------------- modern -- */

const modernTemplates: readonly ExperimentTemplate[] = [
  {
    id: 'photoelectric-effect',
    domain: 'modern',
    stage: 'senior',
    label: 'lab.template.photoelectric',
    hint: 'lab.template.photoelectric.hint',
    tags: ['近代物理', '光电效应', '光子', '爱因斯坦方程'],
    createScene: (title) => {
      const scene = createPhotoelectricEffectScene({
        sceneId: stampId('modern-photoelectric'),
        title,
      })
      return { sceneId: String(scene.id), scene }
    },
  },
]

/** Ordered groups, one per domain. The "全部" tab is built by flattening these. */
export const EXPERIMENT_TEMPLATE_GROUPS: readonly ExperimentTemplateGroup[] = [
  { id: 'mechanics', label: 'lab.template.group.mechanics', templates: mechanicsTemplates },
  { id: 'optics', label: 'lab.template.group.optics', templates: opticsTemplates },
  { id: 'acoustics', label: 'lab.template.group.acoustics', templates: acousticsTemplates },
  { id: 'wave', label: 'lab.template.group.wave', templates: waveTemplates },
  { id: 'fluid', label: 'lab.template.group.fluid', templates: fluidTemplates },
  { id: 'thermal', label: 'lab.template.group.thermal', templates: thermalTemplates },
  { id: 'electric', label: 'lab.template.group.electric', templates: electricTemplates },
  { id: 'magnetic', label: 'lab.template.group.magnetic', templates: magneticTemplates },
  { id: 'circuit', label: 'lab.template.group.circuit', templates: circuitTemplates },
  { id: 'composite', label: 'lab.template.group.composite', templates: compositeTemplates },
  { id: 'induction', label: 'lab.template.group.induction', templates: inductionTemplates },
  { id: 'modern', label: 'lab.template.group.modern', templates: modernTemplates },
]

/** The modern-physics templates, in registry order, for tests and callers. */
export const MODERN_EXPERIMENT_TEMPLATES: readonly ExperimentTemplate[] = modernTemplates

/** Every selectable template, flattened across groups. */
export const EXPERIMENT_TEMPLATES: readonly ExperimentTemplate[] =
  EXPERIMENT_TEMPLATE_GROUPS.flatMap(group => group.templates)

/** Count of templates a student can actually create (excludes comingSoon). */
export const SELECTABLE_TEMPLATE_COUNT = EXPERIMENT_TEMPLATES.filter(
  template => template.comingSoon !== true,
).length

/**
 * The experiment templates helper `findExperimentTemplate`.
 * @returns the experiment template.
 * @param id - the target row id.
 */
export const findExperimentTemplate = (id: string): ExperimentTemplate | undefined =>
  EXPERIMENT_TEMPLATES.find(template => template.id === id)

/**
 * Build the scene handover for a template.
 *
 * Shared by every entry point so the sidebar popover, the Home action and the
 * Lab empty state produce byte-identical scenes; the title is passed in because
 * it is UI copy and only the caller holds the translator.
 * @returns the {.
 * @param title - the title.
 * @param template - the experiment template.
 */
export const createExperimentSceneRef = (
  template: ExperimentTemplate,
  title: string,
): { sceneId: string; scene: PhysicsScene } => template.createScene(title)
