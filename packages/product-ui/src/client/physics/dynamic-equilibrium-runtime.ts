/**
 * Dynamic Equilibrium → WorkspaceRuntime adapter.
 *
 * Powers all 5 classic high-school quasi-static equilibrium models across BOTH
 * First Edition (2D PhysicsCanvas) and Second Edition (Gemini 3D Studio) while
 * keeping every scene a valid PhysicsScene under the `mechanics` domain.
 */

import type { PhysicsScene } from '@physicsos/physics-scene'
import {
  buildDynamicEquilibriumSweep,
  clampDynamicEquilibriumParams,
  defaultDynamicEquilibriumParams,
  DYNAMIC_EQUILIBRIUM_IDS,
  paramsAtSweepTime,
  solveDynamicEquilibrium,
  SWEEP_DURATION_SECONDS,
  sweepTimeForParams,
  type DynamicEquilibriumId,
  type DynamicEquilibriumParams,
  type DynamicEquilibriumSolution,
} from './dynamic-equilibrium-model.ts'
import {
  emptyVisualModel,
  type ChartSeries,
  type DataTableView,
  type DerivationStepView,
  type GuideVisual,
  type InspectorSection,
  type ObservableKey,
  type SceneTreeNode,
  type SceneVisualModel,
  type VectorVisual,
  type VerificationCheckView,
} from './scene-visual-model.ts'
import type { WorkspaceRuntime, WorkspaceSnapshot } from './workspace-runtime.ts'

export function dynamicEquilibriumIdOfScene(scene: PhysicsScene | undefined): DynamicEquilibriumId | undefined {
  if (scene === undefined) return undefined
  const rawId = String(scene.id)
  for (const id of DYNAMIC_EQUILIBRIUM_IDS) {
    if (rawId === `mechanics-${id}` || rawId.startsWith(`mechanics-${id}-`) || rawId === id) {
      return id
    }
  }
  return undefined
}

export function isDynamicEquilibriumScene(scene: PhysicsScene | undefined): boolean {
  return dynamicEquilibriumIdOfScene(scene) !== undefined
}

const TITLES: Readonly<Record<DynamicEquilibriumId, { readonly title: string; readonly subtitle: string }>> = {
  'dynamic-eq-baffle': {
    title: '动态平衡：斜面与挡板转动',
    subtitle: '图解法 · N₁ 方向恒定、N₂ 缓慢旋转，β = 90° 时 N₂ 最小',
  },
  'dynamic-eq-rope-rotate': {
    title: '动态平衡：轻绳拉球转动',
    subtitle: '图解法 · 定绳 OA 方向不变，F 转动至与 T_A 垂直时最小',
  },
  'dynamic-eq-live-knot': {
    title: '动态平衡：晾衣绳活结模型',
    subtitle: '光滑挂钩两侧等张力 · 上下移 B 点 T 不变，增杆距 T 剧增',
  },
  'dynamic-eq-similar-triangle': {
    title: '动态平衡：半球相似三角形',
    subtitle: '相似三角形法 · △OAB ~ 力三角形，N 恒定而 T 随绳长减小',
  },
  'dynamic-eq-aux-circle': {
    title: '动态平衡：恒角双绳辅助圆',
    subtitle: '拉密定理 · 外接辅助圆，力过 90° 直径处达极大值 mg/sinγ',
  },
}

const fmtN = (v: number): string => (Number.isFinite(v) ? v.toFixed(2) : '0.00')

export class DynamicEquilibriumWorkspaceRuntime implements WorkspaceRuntime {
  private readonly modelId: DynamicEquilibriumId
  private scene: PhysicsScene
  private params: DynamicEquilibriumParams
  private revision = 1
  private currentTime: number
  private running = false
  private rate = 1
  private visible: Partial<Record<ObservableKey, boolean>> = {
    force: true,
    gravityForce: true,
    netForce: true,
    trajectory: true,
  }

  constructor(scene: PhysicsScene, modelId: DynamicEquilibriumId) {
    this.scene = scene
    this.modelId = modelId
    this.params = defaultDynamicEquilibriumParams(modelId)
    this.currentTime = sweepTimeForParams(modelId, this.params)
  }

  getScene(): PhysicsScene {
    return this.scene
  }

  getPlaybackKind(): 'static' | 'time' {
    return 'time'
  }

  /** Exposed cleanly for Gemini 3D studio scene to read full analytical geometry + triangle + aux circle. */
  getSolution(): DynamicEquilibriumSolution {
    return solveDynamicEquilibrium(this.modelId, this.params)
  }

  editParameter(id: string, value: number): WorkspaceSnapshot {
    if (!Number.isFinite(value)) return this.getSnapshot()
    const next = { ...this.params }
    if (id === 'mass') next.mass = value
    else if (id === 'thetaDeg') next.thetaDeg = value
    else if (id === 'betaDeg') next.betaDeg = value
    else if (id === 'alphaDeg') next.alphaDeg = value
    else if (id === 'spanD') next.spanD = value
    else if (id === 'ropeL') next.ropeL = value
    else if (id === 'heightDiff') next.heightDiff = value
    else if (id === 'radiusR') next.radiusR = value
    else if (id === 'pulleyH') next.pulleyH = value
    else if (id === 'phiDeg') next.phiDeg = value
    else if (id === 'gammaDeg') next.gammaDeg = value
    else if (id === 'phi1Deg') next.phi1Deg = value

    this.params = clampDynamicEquilibriumParams(this.modelId, next)
    this.currentTime = sweepTimeForParams(this.modelId, this.params)
    this.revision += 1
    this.scene = { ...this.scene, revision: this.revision }
    return this.getSnapshot()
  }

  commitParameter(id: string, value: number): WorkspaceSnapshot {
    return this.editParameter(id, value)
  }

  previewParameter(id: string, value: number): WorkspaceSnapshot {
    return this.editParameter(id, value)
  }

  setChoice(id: string, value: string): WorkspaceSnapshot {
    if (id === 'liveKnotSweep' && (value === 'height' || value === 'span')) {
      this.params = clampDynamicEquilibriumParams(this.modelId, { ...this.params, liveKnotSweep: value })
      this.currentTime = sweepTimeForParams(this.modelId, this.params)
      this.revision += 1
      this.scene = { ...this.scene, revision: this.revision }
    }
    return this.getSnapshot()
  }

  setObservable(key: ObservableKey, enabled: boolean): WorkspaceSnapshot {
    this.visible = { ...this.visible, [key]: enabled }
    this.revision += 1
    return this.getSnapshot()
  }

  setRunning(running: boolean): WorkspaceSnapshot {
    if (running && this.currentTime >= SWEEP_DURATION_SECONDS - 0.02) {
      this.currentTime = 0
      this.params = paramsAtSweepTime(this.modelId, this.params, 0)
    }
    this.running = running
    return this.getSnapshot()
  }

  setRate(rate: number): WorkspaceSnapshot {
    if (Number.isFinite(rate) && rate > 0) this.rate = rate
    return this.getSnapshot()
  }

  seek(time: number): WorkspaceSnapshot {
    this.running = false
    this.currentTime = Number.isFinite(time) ? Math.max(0, Math.min(SWEEP_DURATION_SECONDS, time)) : 0
    this.params = paramsAtSweepTime(this.modelId, this.params, this.currentTime)
    return this.getSnapshot()
  }

  step(delta: number): WorkspaceSnapshot {
    return this.seek(this.currentTime + delta)
  }

  advance(wallClockSeconds: number): WorkspaceSnapshot {
    if (!this.running || !Number.isFinite(wallClockSeconds) || wallClockSeconds < 0) {
      return this.getSnapshot()
    }
    const nextT = this.currentTime + wallClockSeconds * this.rate
    if (nextT >= SWEEP_DURATION_SECONDS) {
      this.currentTime = SWEEP_DURATION_SECONDS
      this.running = false
    } else {
      this.currentTime = nextT
    }
    this.params = paramsAtSweepTime(this.modelId, this.params, this.currentTime)
    return this.getSnapshot()
  }

  setHighlight(_ids: readonly string[]): WorkspaceSnapshot {
    return this.getSnapshot()
  }

  private buildVisual(sol: DynamicEquilibriumSolution): SceneVisualModel {
    const scaleF = 1.15 / Math.max(sol.gravity, sol.f1.magnitude, sol.f2.magnitude, 1)
    const p = sol.bodyPos
    const toVec = (
      id: string,
      symbol: string,
      role: VectorVisual['role'],
      vec: { readonly x: number; readonly y: number },
    ): VectorVisual => ({
      id,
      role,
      observable: 'force',
      symbol,
      from: p,
      to: { x: p.x + vec.x * scaleF, y: p.y + vec.y * scaleF },
    })

    const vectors: VectorVisual[] = [
      toVec('vec-g', `G=${fmtN(sol.fg.magnitude)}N`, 'gravity', sol.fg.vector),
      toVec('vec-f1', `${sol.f1.symbol}=${fmtN(sol.f1.magnitude)}N`, 'normal', sol.f1.vector),
      toVec('vec-f2', `${sol.f2.symbol}=${fmtN(sol.f2.magnitude)}N`, 'force', sol.f2.vector),
    ]

    const guides: GuideVisual[] = []
    if (sol.id === 'dynamic-eq-baffle') {
      const hinge = sol.anchors['hinge']!
      const slopeTop = sol.anchors['slopeTop']!
      const baffleTip = sol.anchors['baffleTip']!
      guides.push(
        { id: 'incline-surface', observable: 'force', from: slopeTop, to: hinge, label: `斜面 θ=${sol.params.thetaDeg}°` },
        { id: 'baffle-surface', observable: 'force', from: hinge, to: baffleTip, label: `挡板 β=${sol.params.betaDeg.toFixed(0)}°` },
      )
    } else if (sol.id === 'dynamic-eq-rope-rotate') {
      guides.push(
        { id: 'rope-oa', observable: 'force', from: sol.anchors['anchorA']!, to: p, label: `OA (${sol.params.thetaDeg}°)` },
        { id: 'rope-ob', observable: 'force', from: sol.anchors['anchorB']!, to: p, label: `F (${sol.params.alphaDeg.toFixed(0)}°)` },
      )
    } else if (sol.id === 'dynamic-eq-live-knot') {
      const a = sol.anchors['anchorA']!
      const b = sol.anchors['anchorB']!
      guides.push(
        { id: 'pole-a', observable: 'force', from: { x: a.x, y: 0 }, to: { x: a.x, y: 3.4 }, label: '左杆 A' },
        { id: 'pole-b', observable: 'force', from: { x: b.x, y: 0 }, to: { x: b.x, y: 3.4 }, label: '右杆 B' },
        { id: 'rope-left', observable: 'force', from: a, to: p, label: 'T₁' },
        { id: 'rope-right', observable: 'force', from: b, to: p, label: 'T₂' },
      )
    } else if (sol.id === 'dynamic-eq-similar-triangle') {
      const o = sol.anchors['centerO']!
      const a = sol.anchors['pulleyA']!
      guides.push(
        { id: 'axis-oa', observable: 'force', from: o, to: a, label: `OA=${(sol.params.radiusR + sol.params.pulleyH).toFixed(2)}m` },
        { id: 'radius-ob', observable: 'force', from: o, to: p, label: `R=${sol.params.radiusR.toFixed(2)}m` },
        { id: 'rope-ab', observable: 'force', from: a, to: p, label: '轻绳 AB' },
      )
    } else if (sol.id === 'dynamic-eq-aux-circle') {
      guides.push(
        { id: 'rope-1', observable: 'force', from: sol.anchors['anchorA']!, to: p, label: 'T₁' },
        { id: 'rope-2', observable: 'force', from: sol.anchors['anchorB']!, to: p, label: 'T₂' },
      )
    }

    return emptyVisualModel('mechanics', {
      origin: { x: -2.6, y: -0.4 },
      extent: { width: 5.4, height: 3.8 },
      grid: { minor: 0.25, major: 1 },
      axes: { x: 'x / m', y: 'y / m' },
      tickStep: 1,
      bodies: [
        {
          id: 'eq-body',
          at: p,
          size: sol.id === 'dynamic-eq-baffle' || sol.id === 'dynamic-eq-similar-triangle' ? 0.26 : 0.22,
          kind: sol.id === 'dynamic-eq-baffle' || sol.id === 'dynamic-eq-similar-triangle' ? 'ball' : 'weight-hook',
          label: `m = ${sol.params.mass.toFixed(1)} kg`,
        },
      ],
      guides,
      vectors,
      trajectories: [],
      overlay: {
        readout: [
          `G = ${fmtN(sol.gravity)} N`,
          `${sol.f1.symbol} = ${fmtN(sol.f1.magnitude)} N`,
          `${sol.f2.symbol} = ${fmtN(sol.f2.magnitude)} N`,
          `|ΣF| = ${sol.residual.toExponential(1)} N（共点力平衡）`,
        ],
        scale: { label: '1 m', length: 1 },
      },
      visible: this.visible,
    })
  }

  private buildInspector(sol: DynamicEquilibriumSolution): readonly InspectorSection[] {
    const p = sol.params
    const commonMass = {
      id: 'mass',
      label: '物体质量 m',
      symbol: 'm',
      unit: 'kg',
      value: p.mass,
      min: 0.5,
      max: 10,
      step: 0.5,
    }
    let parameters: NonNullable<InspectorSection['parameters']> = [commonMass]
    let choices: InspectorSection['choices']

    if (this.modelId === 'dynamic-eq-baffle') {
      parameters = [
        {
          id: 'betaDeg',
          label: '挡板与斜面夹角 β',
          symbol: 'β',
          unit: '°',
          value: p.betaDeg,
          min: 25,
          max: Math.min(150, 175 - p.thetaDeg),
          step: 1,
        },
        {
          id: 'thetaDeg',
          label: '斜面倾角 θ',
          symbol: 'θ',
          unit: '°',
          value: p.thetaDeg,
          min: 15,
          max: 60,
          step: 1,
        },
        commonMass,
      ]
    } else if (this.modelId === 'dynamic-eq-rope-rotate') {
      parameters = [
        {
          id: 'alphaDeg',
          label: '拉力 F 方向角 α',
          symbol: 'α',
          unit: '°',
          value: p.alphaDeg,
          min: 20,
          max: Math.min(135, 165 - p.thetaDeg),
          step: 1,
        },
        {
          id: 'thetaDeg',
          label: '定绳 OA 倾角 θ',
          symbol: 'θ',
          unit: '°',
          value: p.thetaDeg,
          min: 15,
          max: 65,
          step: 1,
        },
        commonMass,
      ]
    } else if (this.modelId === 'dynamic-eq-live-knot') {
      const cosTh = Math.sqrt(Math.max(1e-4, 1 - (p.spanD / p.ropeL) ** 2))
      const maxH = Number(Math.max(0.15, Math.min(1.2, p.ropeL * cosTh * 0.7)).toFixed(2))
      parameters = [
        {
          id: 'heightDiff',
          label: '右端 B 高度差 h',
          symbol: 'h',
          unit: 'm',
          value: p.heightDiff,
          min: -maxH,
          max: maxH,
          step: 0.05,
        },
        {
          id: 'spanD',
          label: '两杆间距 d',
          symbol: 'd',
          unit: 'm',
          value: p.spanD,
          min: 0.8,
          max: Number(Math.min(3.8, p.ropeL - 0.35).toFixed(2)),
          step: 0.05,
        },
        {
          id: 'ropeL',
          label: '轻绳总长 L',
          symbol: 'L',
          unit: 'm',
          value: p.ropeL,
          min: Number(Math.max(2.2, p.spanD + 0.35).toFixed(2)),
          max: 5.0,
          step: 0.1,
        },
        commonMass,
      ]
      choices = [
        {
          id: 'liveKnotSweep',
          label: '自动演示变量',
          value: p.liveKnotSweep,
          options: [
            { value: 'height', label: '上下移右端 B（看 T 不变）' },
            { value: 'span', label: '水平移右杆 d（看 T 剧增）' },
          ],
        },
      ]
    } else if (this.modelId === 'dynamic-eq-similar-triangle') {
      parameters = [
        {
          id: 'phiDeg',
          label: '小球极角 φ（上拉减小）',
          symbol: 'φ',
          unit: '°',
          value: p.phiDeg,
          min: 12,
          max: 82,
          step: 1,
        },
        {
          id: 'radiusR',
          label: '光滑半球半径 R',
          symbol: 'R',
          unit: 'm',
          value: p.radiusR,
          min: 0.6,
          max: 2.0,
          step: 0.05,
        },
        {
          id: 'pulleyH',
          label: '滑轮距球顶高 H',
          symbol: 'H',
          unit: 'm',
          value: p.pulleyH,
          min: 0.4,
          max: 2.0,
          step: 0.05,
        },
        commonMass,
      ]
    } else {
      parameters = [
        {
          id: 'phi1Deg',
          label: '左绳 OA 倾角 φ₁',
          symbol: 'φ₁',
          unit: '°',
          value: p.phi1Deg,
          min: 10,
          max: Math.max(20, p.gammaDeg - 10),
          step: 1,
        },
        {
          id: 'gammaDeg',
          label: '两绳恒定夹角 γ',
          symbol: 'γ',
          unit: '°',
          value: p.gammaDeg,
          min: 60,
          max: 150,
          step: 5,
        },
        commonMass,
      ]
    }

    return [
      {
        id: 'params',
        title: '动态平衡参数',
        parameters,
        ...(choices === undefined ? {} : { choices }),
      },
      {
        id: 'derived',
        title: '实时平衡力读数',
        derived: sol.keyMetrics.map(m => ({
          id: m.id,
          label: m.label,
          symbol: m.symbol,
          value: m.unit === '°' ? m.value.toFixed(1) : m.value.toFixed(2),
          unit: m.unit,
        })),
      },
    ]
  }

  getSnapshot(): WorkspaceSnapshot {
    const sol = this.getSolution()
    const sweep = buildDynamicEquilibriumSweep(this.modelId, this.params, 60)
    const meta = TITLES[this.modelId]

    const charts: ChartSeries[] = [
      {
        id: 'f2-sweep',
        title: sweep.f2Title,
        xLabel: sweep.xLabel,
        yLabel: `${sol.f2.symbol} / N`,
        role: 'force',
        points: sweep.points.map(pt => ({ t: pt.t, value: pt.f2 })),
      },
      {
        id: 'f1-sweep',
        title: sweep.f1Title,
        xLabel: sweep.xLabel,
        yLabel: `${sol.f1.symbol} / N`,
        role: 'trajectory',
        points: sweep.points.map(pt => ({ t: pt.t, value: pt.f1 })),
      },
    ]

    const stride = 5
    const table: DataTableView = {
      columns: [sweep.xLabel, `${sol.f1.symbol} / N`, `${sol.f2.symbol} / N`, 'G / N'],
      rows: sweep.points
        .filter((_, idx) => idx % stride === 0 || idx === sweep.points.length - 1)
        .map((pt, idx) => ({
          step: idx,
          values: [pt.x.toFixed(2), pt.f1.toFixed(2), pt.f2.toFixed(2), sol.gravity.toFixed(2)],
        })),
    }

    const derivation: DerivationStepView[] = [
      {
        id: 'eq-law',
        title: '共点力动态平衡判据',
        expression: sol.formulaText,
        detail: sol.statusSummary,
      },
    ]

    const verification: VerificationCheckView[] = [
      {
        id: 'force-balance-x',
        label: '水平方向共点力平衡 ΣFx = 0',
        status: Math.abs(sol.f1.vector.x + sol.f2.vector.x + sol.fg.vector.x) < 1e-6 ? 'passed' : 'failed',
      },
      {
        id: 'force-balance-y',
        label: '竖直方向共点力平衡 ΣFy = 0',
        status: Math.abs(sol.f1.vector.y + sol.f2.vector.y + sol.fg.vector.y) < 1e-6 ? 'passed' : 'failed',
      },
      {
        id: 'closed-triangle',
        label: '闭合矢量三角形校验 |G + F₁ + F₂| = 0',
        status: sol.residual < 1e-6 ? 'passed' : 'failed',
      },
    ]

    const tree: SceneTreeNode[] = [
      { id: 'eq-body', label: '研究对象（平衡体）', icon: 'body', kind: 'object' },
      { id: 'vec-f1', label: sol.f1.label, icon: 'force', kind: 'observable', observable: 'force' },
      { id: 'vec-f2', label: sol.f2.label, icon: 'force', kind: 'observable', observable: 'force' },
    ]

    return {
      domain: 'mechanics',
      title: meta.title,
      subtitle: meta.subtitle,
      status: 'verified',
      sceneRevision: this.revision,
      view: this.buildVisual(sol),
      ariaLabel: `${meta.title} 交互物理实验`,
      tree,
      inspector: this.buildInspector(sol),
      charts,
      table,
      derivation,
      verification,
      events: [],
      clock: {
        time: this.currentTime,
        total: SWEEP_DURATION_SECONDS,
        running: this.running,
        rate: this.rate,
      },
      trajectoryTimes: sweep.points.map(pt => pt.t),
    }
  }
}

export function createDynamicEquilibriumWorkspaceRuntime(scene: PhysicsScene): WorkspaceRuntime | null {
  const id = dynamicEquilibriumIdOfScene(scene)
  if (id === undefined) return null
  return new DynamicEquilibriumWorkspaceRuntime(scene, id)
}
