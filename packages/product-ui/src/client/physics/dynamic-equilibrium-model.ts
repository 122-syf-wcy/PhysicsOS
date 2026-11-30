/**
 * Analytical Quasi-Static Solver for 5 Classic High-School Dynamic Equilibrium Models
 * (人教版高中物理必修一 第三章《相互作用——力》· 共点力动态平衡五大核心模型):
 *
 * 1. `dynamic-eq-baffle`: 斜面与挡板转动（图解法：N₁ 单调减，N₂ 先减后增，β = 90° 取最小）
 * 2. `dynamic-eq-rope-rotate`: 轻绳拉球缓慢转动（图解法：T_A 单调减，F 先减后增，F ⊥ T_A 取最小）
 * 3. `dynamic-eq-live-knot`: 晾衣绳活结模型（滑轮/光滑挂钩：移 B 高度 T 不变，增杆距 d 时 T 急增）
 * 4. `dynamic-eq-similar-triangle`: 光滑半球相似三角形法（△OAB ~ 力三角形：N 恒定，T 单调减）
 * 5. `dynamic-eq-aux-circle`: 双力恒角辅助圆法（拉密定理 / 外接辅助圆：过直径 90° 取最大）
 *
 * Every model satisfies ΣF_x = 0, ΣF_y = 0 analytically to machine precision (~1e-13 N).
 */

export type DynamicEquilibriumId =
  | 'dynamic-eq-baffle'
  | 'dynamic-eq-rope-rotate'
  | 'dynamic-eq-live-knot'
  | 'dynamic-eq-similar-triangle'
  | 'dynamic-eq-aux-circle'

export interface Vec2 {
  readonly x: number
  readonly y: number
}

export interface ForceArrowSpec {
  readonly id: string
  readonly symbol: string
  readonly label: string
  readonly colorRole: 'force' | 'normal' | 'tension' | 'weight'
  readonly magnitude: number
  readonly vector: Vec2
}

export interface DynamicEquilibriumParams {
  /** Mass m (kg) shared across all 5 models */
  readonly mass: number
  /** Model 1: incline angle θ (deg); Model 2: fixed rope OA angle from vertical θ (deg) */
  readonly thetaDeg: number
  /** Model 1: interior angle β between incline and baffle (deg) */
  readonly betaDeg: number
  /** Model 2: pull force angle α from vertical upward (deg) */
  readonly alphaDeg: number
  /** Model 3: pole horizontal separation d (m) */
  readonly spanD: number
  /** Model 3: total inextensible rope length L (m) */
  readonly ropeL: number
  /** Model 3: right anchor height offset h = y_B - y_A (m) */
  readonly heightDiff: number
  /** Model 3: playback sweep mode */
  readonly liveKnotSweep: 'height' | 'span'
  /** Model 4: hemisphere radius R (m) */
  readonly radiusR: number
  /** Model 4: pulley height H above top of hemisphere (m) */
  readonly pulleyH: number
  /** Model 4: ball polar angle φ from vertical (deg) */
  readonly phiDeg: number
  /** Model 5: constant included angle γ between OA and OB (deg) */
  readonly gammaDeg: number
  /** Model 5: angle φ₁ of OA from vertical upward (deg) */
  readonly phi1Deg: number
}

export interface DynamicEquilibriumSolution {
  readonly id: DynamicEquilibriumId
  readonly params: DynamicEquilibriumParams
  readonly gravity: number
  /** Primary contact / left-rope force (N₁, T_A, T₁, N, T₁) */
  readonly f1: ForceArrowSpec
  /** Secondary contact / right-rope / pull force (N₂, F, T₂, T, T₂) */
  readonly f2: ForceArrowSpec
  /** Weight G = (0, -mg) */
  readonly fg: ForceArrowSpec
  /** Analytic residual |ΣF| (always < 1e-10 N) */
  readonly residual: number
  /** Geometry points in world meters for 2D & 3D rendering */
  readonly bodyPos: Vec2
  readonly anchors: Readonly<Record<string, Vec2>>
  /** Key pedagogical readout / highlight conclusion at current state */
  readonly statusSummary: string
  readonly formulaText: string
  readonly keyMetrics: readonly {
    readonly id: string
    readonly label: string
    readonly symbol: string
    readonly value: number
    readonly unit: string
  }[]
  /** Auxiliary circle metadata (for Model 5 & vector triangle overlay) */
  readonly auxCircle?: {
    readonly radius: number
    readonly diameter: number
    readonly inscribedDeg: number
  }
  /** Closed force vector triangle vertices in Newtons: G from O->A, f1 from A->B, f2 from B->O */
  readonly triangle: {
    readonly o: Vec2
    readonly a: Vec2
    readonly b: Vec2
  }
}

export const DYNAMIC_EQ_GRAVITY = 9.8
const DEG = Math.PI / 180

export const DYNAMIC_EQUILIBRIUM_IDS: readonly DynamicEquilibriumId[] = [
  'dynamic-eq-baffle',
  'dynamic-eq-rope-rotate',
  'dynamic-eq-live-knot',
  'dynamic-eq-similar-triangle',
  'dynamic-eq-aux-circle',
]

export function isDynamicEquilibriumId(id: string | undefined): id is DynamicEquilibriumId {
  return id !== undefined && (DYNAMIC_EQUILIBRIUM_IDS as readonly string[]).includes(id)
}

export function defaultDynamicEquilibriumParams(id: DynamicEquilibriumId): DynamicEquilibriumParams {
  const base: DynamicEquilibriumParams = {
    mass: 2.0,
    thetaDeg: id === 'dynamic-eq-rope-rotate' ? 35 : 30,
    betaDeg: 60, // vertical baffle for 30° incline (90° - 30°)
    alphaDeg: 90, // horizontal pull initially
    spanD: 2.4,
    ropeL: 4.0,
    heightDiff: 0.4,
    liveKnotSweep: 'height',
    radiusR: 1.2,
    pulleyH: 0.9,
    phiDeg: 60,
    gammaDeg: 120,
    phi1Deg: 30,
  }
  return clampDynamicEquilibriumParams(id, base)
}

export function clampDynamicEquilibriumParams(
  id: DynamicEquilibriumId,
  raw: DynamicEquilibriumParams,
): DynamicEquilibriumParams {
  const mass = Math.max(0.5, Math.min(10, Number.isFinite(raw.mass) ? raw.mass : 2))
  const thetaMax = id === 'dynamic-eq-rope-rotate' ? 65 : 60
  const thetaDeg = Math.max(15, Math.min(thetaMax, Number.isFinite(raw.thetaDeg) ? raw.thetaDeg : 30))

  // Model 1: keep θ + β ≤ 175° and β ≥ 25°
  const maxBeta = Math.min(150, 175 - thetaDeg)
  const betaDeg = Math.max(25, Math.min(maxBeta, Number.isFinite(raw.betaDeg) ? raw.betaDeg : 60))

  // Model 2: keep θ + α ≤ 165° and α ≥ 20°
  const maxAlpha = Math.min(135, 165 - thetaDeg)
  const alphaDeg = Math.max(20, Math.min(maxAlpha, Number.isFinite(raw.alphaDeg) ? raw.alphaDeg : 90))

  // Model 3: inextensible rope must exceed pole separation d and vertical difference |h|
  const ropeL = Math.max(2.2, Math.min(5.0, Number.isFinite(raw.ropeL) ? raw.ropeL : 4.0))
  const maxSpan = Math.max(0.8, Math.min(3.8, ropeL - 0.35))
  const spanD = Math.max(0.8, Math.min(maxSpan, Number.isFinite(raw.spanD) ? raw.spanD : 2.4))
  const cosTheta = Math.sqrt(Math.max(1e-4, 1 - (spanD / ropeL) ** 2))
  const maxH = Math.max(0.1, Math.min(1.2, ropeL * cosTheta * 0.72))
  const heightDiff = Math.max(-maxH, Math.min(maxH, Number.isFinite(raw.heightDiff) ? raw.heightDiff : 0.4))

  // Model 4: hemisphere
  const radiusR = Math.max(0.6, Math.min(2.0, Number.isFinite(raw.radiusR) ? raw.radiusR : 1.2))
  const pulleyH = Math.max(0.4, Math.min(2.0, Number.isFinite(raw.pulleyH) ? raw.pulleyH : 0.9))
  const phiDeg = Math.max(12, Math.min(82, Number.isFinite(raw.phiDeg) ? raw.phiDeg : 60))

  // Model 5: auxiliary circle
  const gammaDeg = Math.max(60, Math.min(150, Number.isFinite(raw.gammaDeg) ? raw.gammaDeg : 120))
  const phi1Deg = Math.max(10, Math.min(gammaDeg - 10, Number.isFinite(raw.phi1Deg) ? raw.phi1Deg : 30))

  return {
    mass,
    thetaDeg,
    betaDeg,
    alphaDeg,
    spanD,
    ropeL,
    heightDiff,
    liveKnotSweep: raw.liveKnotSweep === 'span' ? 'span' : 'height',
    radiusR,
    pulleyH,
    phiDeg,
    gammaDeg,
    phi1Deg,
  }
}

export const SWEEP_DURATION_SECONDS = 10.0

/** Map quasi-static playback clock t ∈ [0, 10s] to the active sweeping parameter. */
export function paramsAtSweepTime(
  id: DynamicEquilibriumId,
  base: DynamicEquilibriumParams,
  t: number,
): DynamicEquilibriumParams {
  const u = Math.max(0, Math.min(1, t / SWEEP_DURATION_SECONDS))
  const c = clampDynamicEquilibriumParams(id, base)
  switch (id) {
    case 'dynamic-eq-baffle': {
      // Sweep from vertical baffle (90 - θ) past perpendicular (90°) toward flattened (min(145, 172 - θ))
      const startBeta = Math.max(30, 90 - c.thetaDeg)
      const endBeta = Math.min(145, 172 - c.thetaDeg)
      return clampDynamicEquilibriumParams(id, { ...c, betaDeg: startBeta + (endBeta - startBeta) * u })
    }
    case 'dynamic-eq-rope-rotate': {
      // Sweep pull force F from downward-tilted (120°) through horizontal (90°) & perpendicular (90-θ) to upward (25°)
      const startAlpha = Math.min(125, 160 - c.thetaDeg)
      const endAlpha = 25
      return clampDynamicEquilibriumParams(id, { ...c, alphaDeg: startAlpha + (endAlpha - startAlpha) * u })
    }
    case 'dynamic-eq-live-knot': {
      if (c.liveKnotSweep === 'span') {
        const minD = 1.0
        const maxD = Math.min(3.6, c.ropeL - 0.35)
        return clampDynamicEquilibriumParams(id, { ...c, spanD: minD + (maxD - minD) * u })
      }
      const cosTheta = Math.sqrt(Math.max(1e-4, 1 - (c.spanD / c.ropeL) ** 2))
      const maxH = Math.max(0.15, Math.min(1.1, c.ropeL * cosTheta * 0.68))
      return clampDynamicEquilibriumParams(id, { ...c, heightDiff: -maxH + 2 * maxH * u })
    }
    case 'dynamic-eq-similar-triangle': {
      // Pull ball slowly upward along smooth hemisphere from φ = 78° to φ = 14°
      return clampDynamicEquilibriumParams(id, { ...c, phiDeg: 78 - (78 - 14) * u })
    }
    case 'dynamic-eq-aux-circle': {
      // Rotate constant-angle two-rope frame synchronously from φ₁ = 12° to γ - 12°
      const startP1 = 12
      const endP1 = Math.max(startP1 + 10, c.gammaDeg - 12)
      return clampDynamicEquilibriumParams(id, { ...c, phi1Deg: startP1 + (endP1 - startP1) * u })
    }
  }
}

/** Inverse mapping from current parameter to initial playback clock t so editing a slider updates playhead cleanly. */
export function sweepTimeForParams(id: DynamicEquilibriumId, raw: DynamicEquilibriumParams): number {
  const c = clampDynamicEquilibriumParams(id, raw)
  let u = 0
  switch (id) {
    case 'dynamic-eq-baffle': {
      const s = Math.max(30, 90 - c.thetaDeg)
      const e = Math.min(145, 172 - c.thetaDeg)
      u = (c.betaDeg - s) / Math.max(1e-6, e - s)
      break
    }
    case 'dynamic-eq-rope-rotate': {
      const s = Math.min(125, 160 - c.thetaDeg)
      const e = 25
      u = (c.alphaDeg - s) / Math.min(-1e-6, e - s)
      break
    }
    case 'dynamic-eq-live-knot': {
      if (c.liveKnotSweep === 'span') {
        const minD = 1.0
        const maxD = Math.min(3.6, c.ropeL - 0.35)
        u = (c.spanD - minD) / Math.max(1e-6, maxD - minD)
      } else {
        const cosTheta = Math.sqrt(Math.max(1e-4, 1 - (c.spanD / c.ropeL) ** 2))
        const maxH = Math.max(0.15, Math.min(1.1, c.ropeL * cosTheta * 0.68))
        u = (c.heightDiff + maxH) / Math.max(1e-6, 2 * maxH)
      }
      break
    }
    case 'dynamic-eq-similar-triangle': {
      u = (78 - c.phiDeg) / (78 - 14)
      break
    }
    case 'dynamic-eq-aux-circle': {
      const s = 12
      const e = Math.max(s + 10, c.gammaDeg - 12)
      u = (c.phi1Deg - s) / Math.max(1e-6, e - s)
      break
    }
  }
  return Math.max(0, Math.min(SWEEP_DURATION_SECONDS, u * SWEEP_DURATION_SECONDS))
}

function buildTriangle(fg: Vec2, f1: Vec2): { o: Vec2; a: Vec2; b: Vec2 } {
  // Vector polygon: O -> A is G (0, -mg), A -> B is F1, B -> O is F2 (so G + F1 + F2 = 0)
  const o: Vec2 = { x: 0, y: 0 }
  const a: Vec2 = { x: fg.x, y: fg.y }
  const b: Vec2 = { x: a.x + f1.x, y: a.y + f1.y }
  return { o, a, b }
}

/** Exact analytical共点力平衡 solution for any of the 5 models. */
export function solveDynamicEquilibrium(
  id: DynamicEquilibriumId,
  rawParams: DynamicEquilibriumParams,
): DynamicEquilibriumSolution {
  const p = clampDynamicEquilibriumParams(id, rawParams)
  const mg = p.mass * DYNAMIC_EQ_GRAVITY
  const fgVec: Vec2 = { x: 0, y: -mg }
  const fg: ForceArrowSpec = {
    id: 'gravity',
    symbol: 'G',
    label: '重力 G',
    colorRole: 'weight',
    magnitude: mg,
    vector: fgVec,
  }

  if (id === 'dynamic-eq-baffle') {
    const th = p.thetaDeg * DEG
    const bt = p.betaDeg * DEG
    const sinB = Math.sin(bt)
    const n2Mag = (mg * Math.sin(th)) / sinB
    const n1Mag = (mg * Math.sin(th + bt)) / sinB
    const n1Vec: Vec2 = { x: n1Mag * Math.sin(th), y: n1Mag * Math.cos(th) }
    const n2Vec: Vec2 = { x: -n2Mag * Math.sin(th + bt), y: -n2Mag * Math.cos(th + bt) }
    const residual = Math.hypot(n1Vec.x + n2Vec.x + fgVec.x, n1Vec.y + n2Vec.y + fgVec.y)

    // Ball tangent to both slope (up-left at angle π - θ) and baffle (angle π - θ - β)
    const ballR = 0.28
    const hinge: Vec2 = { x: 0.45, y: 0.35 }
    const halfB = bt / 2
    const bisectorAngle = Math.PI - th - halfB
    const distFromHinge = ballR / Math.sin(halfB)
    const bodyPos: Vec2 = {
      x: hinge.x + distFromHinge * Math.cos(bisectorAngle),
      y: hinge.y + distFromHinge * Math.sin(bisectorAngle),
    }
    const baffleAngle = Math.PI - th - bt
    const baffleLen = 1.65
    const baffleTip: Vec2 = {
      x: hinge.x + baffleLen * Math.cos(baffleAngle),
      y: hinge.y + baffleLen * Math.sin(baffleAngle),
    }
    const slopeTop: Vec2 = {
      x: hinge.x - 2.3 * Math.cos(th),
      y: hinge.y + 2.3 * Math.sin(th),
    }
    const n2Min = mg * Math.sin(th)
    const atMin = Math.abs(p.betaDeg - 90) <= 2

    return {
      id,
      params: p,
      gravity: mg,
      f1: { id: 'normal-slope', symbol: 'N₁', label: '斜面支持力 N₁', colorRole: 'normal', magnitude: n1Mag, vector: n1Vec },
      f2: { id: 'normal-baffle', symbol: 'N₂', label: '挡板弹力 N₂', colorRole: 'force', magnitude: n2Mag, vector: n2Vec },
      fg,
      residual,
      bodyPos,
      anchors: { hinge, baffleTip, slopeTop },
      statusSummary: atMin
        ? `挡板恰垂直斜面（β = 90°）：N₂ 达到最小值 mg·sinθ = ${n2Min.toFixed(2)} N`
        : p.betaDeg < 90
          ? `β < 90°：增大 β（放平挡板）时，N₁ 减小、N₂ 正在减小（向 90° 最小值逼近）`
          : `β > 90°：继续增大 β 时，N₁ 持续减小、N₂ 越过极小值后开始增大`,
      formulaText: 'N₁ = mg·sin(θ+β)/sinβ · N₂ = mg·sinθ/sinβ',
      keyMetrics: [
        { id: 'n1', label: '斜面支持力 N₁', symbol: 'N₁', value: n1Mag, unit: 'N' },
        { id: 'n2', label: '挡板弹力 N₂', symbol: 'N₂', value: n2Mag, unit: 'N' },
        { id: 'n2min', label: '最小弹力 N₂min', symbol: 'mg sinθ', value: n2Min, unit: 'N' },
        { id: 'beta', label: '挡板夹角 β', symbol: 'β', value: p.betaDeg, unit: '°' },
      ],
      triangle: buildTriangle(fgVec, n1Vec),
    }
  }

  if (id === 'dynamic-eq-rope-rotate') {
    const th = p.thetaDeg * DEG
    const al = p.alphaDeg * DEG
    const sinSum = Math.sin(th + al)
    const tAMag = (mg * Math.sin(al)) / sinSum
    const fMag = (mg * Math.sin(th)) / sinSum
    const tAVec: Vec2 = { x: -tAMag * Math.sin(th), y: tAMag * Math.cos(th) }
    const fVec: Vec2 = { x: fMag * Math.sin(al), y: fMag * Math.cos(al) }
    const residual = Math.hypot(tAVec.x + fVec.x + fgVec.x, tAVec.y + fVec.y + fgVec.y)

    const bodyPos: Vec2 = { x: 0, y: 1.0 }
    const ropeLen = 1.45
    const anchorA: Vec2 = { x: bodyPos.x - ropeLen * Math.sin(th), y: bodyPos.y + ropeLen * Math.cos(th) }
    const anchorB: Vec2 = { x: bodyPos.x + 1.25 * Math.sin(al), y: bodyPos.y + 1.25 * Math.cos(al) }
    const fMin = mg * Math.sin(th)
    const perpAlpha = 90 - p.thetaDeg
    const atMin = Math.abs(p.alphaDeg - perpAlpha) <= 2

    return {
      id,
      params: p,
      gravity: mg,
      f1: { id: 'tension-a', symbol: 'T_A', label: '定绳拉力 T_A', colorRole: 'normal', magnitude: tAMag, vector: tAVec },
      f2: { id: 'pull-f', symbol: 'F', label: '旋转拉力 F', colorRole: 'force', magnitude: fMag, vector: fVec },
      fg,
      residual,
      bodyPos,
      anchors: { anchorA, anchorB },
      statusSummary: atMin
        ? `两绳恰好垂直（α = ${perpAlpha.toFixed(0)}°）：F 取得最小值 mg·sinθ = ${fMin.toFixed(2)} N`
        : p.alphaDeg > perpAlpha
          ? `F 逆时针向上转动（α 减小）：T_A 持续减小，F 先减小（垂直点 α = ${perpAlpha.toFixed(0)}°）`
          : `已越过垂直点（α < ${perpAlpha.toFixed(0)}°）：T_A 继续减小，F 开始增大`,
      formulaText: 'T_A = mg·sinα/sin(θ+α) · F = mg·sinθ/sin(θ+α)',
      keyMetrics: [
        { id: 'ta', label: '定绳拉力 T_A', symbol: 'T_A', value: tAMag, unit: 'N' },
        { id: 'f', label: '旋转拉力 F', symbol: 'F', value: fMag, unit: 'N' },
        { id: 'fmin', label: '最小拉力 F_min', symbol: 'mg sinθ', value: fMin, unit: 'N' },
        { id: 'alpha', label: '拉力夹角 α', symbol: 'α', value: p.alphaDeg, unit: '°' },
      ],
      triangle: buildTriangle(fgVec, tAVec),
    }
  }

  if (id === 'dynamic-eq-live-knot') {
    const sinTh = p.spanD / p.ropeL
    const cosTh = Math.sqrt(Math.max(1e-6, 1 - sinTh * sinTh))
    const halfAngleDeg = Math.asin(Math.min(1, sinTh)) / DEG
    const tMag = mg / (2 * cosTh)
    const t1Vec: Vec2 = { x: -tMag * sinTh, y: tMag * cosTh }
    const t2Vec: Vec2 = { x: tMag * sinTh, y: tMag * cosTh }
    const residual = Math.hypot(t1Vec.x + t2Vec.x + fgVec.x, t1Vec.y + t2Vec.y + fgVec.y)

    const yA = 2.05
    const yB = yA + p.heightDiff
    const anchorA: Vec2 = { x: -p.spanD / 2, y: yA }
    const anchorB: Vec2 = { x: p.spanD / 2, y: yB }
    const l1 = (p.ropeL - p.heightDiff / cosTh) / 2
    const bodyPos: Vec2 = {
      x: anchorA.x + l1 * sinTh,
      y: anchorA.y - l1 * cosTh,
    }

    return {
      id,
      params: p,
      gravity: mg,
      f1: { id: 'tension-left', symbol: 'T₁', label: '左段绳拉力 T₁', colorRole: 'normal', magnitude: tMag, vector: t1Vec },
      f2: { id: 'tension-right', symbol: 'T₂', label: '右段绳拉力 T₂', colorRole: 'force', magnitude: tMag, vector: t2Vec },
      fg,
      residual,
      bodyPos,
      anchors: { anchorA, anchorB },
      statusSummary: `活结两侧等角 θ = ${halfAngleDeg.toFixed(1)}°、等拉力 T = ${tMag.toFixed(2)} N：只调右端高度 h 时 T 严格不变，增大杆距 d 时 T 急剧增大`,
      formulaText: 'sinθ = d / L · T = mg / (2cosθ)',
      keyMetrics: [
        { id: 't', label: '绳拉力 T₁=T₂', symbol: 'T', value: tMag, unit: 'N' },
        { id: 'angle', label: '半顶角 θ', symbol: 'θ', value: halfAngleDeg, unit: '°' },
        { id: 'd', label: '两杆间距 d', symbol: 'd', value: p.spanD, unit: 'm' },
        { id: 'h', label: '右端高差 h', symbol: 'h', value: p.heightDiff, unit: 'm' },
      ],
      triangle: buildTriangle(fgVec, t1Vec),
    }
  }

  if (id === 'dynamic-eq-similar-triangle') {
    const phi = p.phiDeg * DEG
    const h = p.radiusR + p.pulleyH
    const ropeLen = Math.sqrt(h * h + p.radiusR * p.radiusR - 2 * h * p.radiusR * Math.cos(phi))
    const nMag = (mg * p.radiusR) / h
    const tMag = (mg * ropeLen) / h

    const nVec: Vec2 = { x: nMag * Math.sin(phi), y: nMag * Math.cos(phi) }
    const tVec: Vec2 = {
      x: (tMag * (-p.radiusR * Math.sin(phi))) / ropeLen,
      y: (tMag * (h - p.radiusR * Math.cos(phi))) / ropeLen,
    }
    const residual = Math.hypot(nVec.x + tVec.x + fgVec.x, nVec.y + tVec.y + fgVec.y)

    const centerO: Vec2 = { x: 0, y: 0.2 }
    const pulleyA: Vec2 = { x: centerO.x, y: centerO.y + h }
    const bodyPos: Vec2 = {
      x: centerO.x + p.radiusR * Math.sin(phi),
      y: centerO.y + p.radiusR * Math.cos(phi),
    }

    return {
      id,
      params: p,
      gravity: mg,
      f1: { id: 'normal-sphere', symbol: 'N', label: '半球支持力 N', colorRole: 'normal', magnitude: nMag, vector: nVec },
      f2: { id: 'tension-rope', symbol: 'T', label: '轻绳拉力 T', colorRole: 'force', magnitude: tMag, vector: tVec },
      fg,
      residual,
      bodyPos,
      anchors: { centerO, pulleyA },
      statusSummary: `相似三角形 △OAB ~ 力三角形：拉球上移时 N = mgR/(R+H) = ${nMag.toFixed(2)} N 严格不变，拉力 T 随绳长 l = ${ropeLen.toFixed(2)} m 缩短而单调减小`,
      formulaText: 'G / (R+H) = N / R = T / l',
      keyMetrics: [
        { id: 'n', label: '半球支持力 N（恒定）', symbol: 'N', value: nMag, unit: 'N' },
        { id: 't', label: '轻绳拉力 T', symbol: 'T', value: tMag, unit: 'N' },
        { id: 'l', label: '有效绳长 l', symbol: 'l', value: ropeLen, unit: 'm' },
        { id: 'phi', label: '球面极角 φ', symbol: 'φ', value: p.phiDeg, unit: '°' },
      ],
      triangle: buildTriangle(fgVec, nVec),
    }
  }

  // Model 5: `dynamic-eq-aux-circle` (Lami's theorem & circumcircle)
  const gamma = p.gammaDeg * DEG
  const phi1 = p.phi1Deg * DEG
  const phi2 = gamma - phi1
  const sinG = Math.sin(gamma)
  const t1Mag = (mg * Math.sin(phi2)) / sinG
  const t2Mag = (mg * Math.sin(phi1)) / sinG
  const t1Vec: Vec2 = { x: -t1Mag * Math.sin(phi1), y: t1Mag * Math.cos(phi1) }
  const t2Vec: Vec2 = { x: t2Mag * Math.sin(phi2), y: t2Mag * Math.cos(phi2) }
  const residual = Math.hypot(t1Vec.x + t2Vec.x + fgVec.x, t1Vec.y + t2Vec.y + fgVec.y)

  const bodyPos: Vec2 = { x: 0, y: 1.05 }
  const trackR = 1.38
  const anchorA: Vec2 = { x: bodyPos.x - trackR * Math.sin(phi1), y: bodyPos.y + trackR * Math.cos(phi1) }
  const anchorB: Vec2 = { x: bodyPos.x + trackR * Math.sin(phi2), y: bodyPos.y + trackR * Math.cos(phi2) }
  const diameter = mg / sinG
  const phi2Deg = p.gammaDeg - p.phi1Deg
  const peakHint =
    p.gammaDeg > 90
      ? `钝角 γ = ${p.gammaDeg.toFixed(0)}°：力过 90°（辅助圆直径）取最大值 ${diameter.toFixed(2)} N`
      : `锐角/直角 γ = ${p.gammaDeg.toFixed(0)}°：T₁ 单调减，T₂ 单调增（辅助圆直径 ${diameter.toFixed(2)} N）`

  return {
    id,
    params: p,
    gravity: mg,
    f1: { id: 'tension-1', symbol: 'T₁', label: '左绳拉力 T₁', colorRole: 'normal', magnitude: t1Mag, vector: t1Vec },
    f2: { id: 'tension-2', symbol: 'T₂', label: '右绳拉力 T₂', colorRole: 'force', magnitude: t2Mag, vector: t2Vec },
    fg,
    residual,
    bodyPos,
    anchors: { anchorA, anchorB },
    statusSummary: `φ₁ = ${p.phi1Deg.toFixed(0)}°、φ₂ = ${phi2Deg.toFixed(0)}° · ${peakHint}`,
    formulaText: 'T₁/sinφ₂ = T₂/sinφ₁ = mg/sinγ = 2R圆',
    keyMetrics: [
      { id: 't1', label: '左绳拉力 T₁', symbol: 'T₁', value: t1Mag, unit: 'N' },
      { id: 't2', label: '右绳拉力 T₂', symbol: 'T₂', value: t2Mag, unit: 'N' },
      { id: 'diam', label: '辅助圆直径 F_max', symbol: 'mg/sinγ', value: diameter, unit: 'N' },
      { id: 'phi1', label: '左绳倾角 φ₁', symbol: 'φ₁', value: p.phi1Deg, unit: '°' },
    ],
    auxCircle: {
      radius: diameter / 2,
      diameter,
      inscribedDeg: 180 - p.gammaDeg,
    },
    triangle: buildTriangle(fgVec, t1Vec),
  }
}

export interface DynamicEquilibriumSweepSeries {
  readonly xLabel: string
  readonly f1Title: string
  readonly f2Title: string
  readonly points: readonly {
    readonly t: number
    readonly x: number
    readonly f1: number
    readonly f2: number
  }[]
}

/** Pre-compute quasi-static sweep curve across t ∈ [0, 10s] for charts and data tables. */
export function buildDynamicEquilibriumSweep(
  id: DynamicEquilibriumId,
  baseParams: DynamicEquilibriumParams,
  sampleCount = 60,
): DynamicEquilibriumSweepSeries {
  const points: { t: number; x: number; f1: number; f2: number }[] = []
  for (let i = 0; i <= sampleCount; i++) {
    const t = (i / sampleCount) * SWEEP_DURATION_SECONDS
    const p = paramsAtSweepTime(id, baseParams, t)
    const sol = solveDynamicEquilibrium(id, p)
    const x =
      id === 'dynamic-eq-baffle'
        ? p.betaDeg
        : id === 'dynamic-eq-rope-rotate'
          ? p.alphaDeg
          : id === 'dynamic-eq-live-knot'
            ? (p.liveKnotSweep === 'span' ? p.spanD : p.heightDiff)
            : id === 'dynamic-eq-similar-triangle'
              ? p.phiDeg
              : p.phi1Deg
    points.push({ t, x, f1: sol.f1.magnitude, f2: sol.f2.magnitude })
  }
  switch (id) {
    case 'dynamic-eq-baffle':
      return { xLabel: 'β / °', f1Title: 'N₁ - 过程', f2Title: 'N₂ - 过程', points }
    case 'dynamic-eq-rope-rotate':
      return { xLabel: 'α / °', f1Title: 'T_A - 过程', f2Title: 'F - 过程', points }
    case 'dynamic-eq-live-knot':
      return {
        xLabel: baseParams.liveKnotSweep === 'span' ? 'd / m' : 'h / m',
        f1Title: 'T₁ - 过程',
        f2Title: 'T₂ - 过程',
        points,
      }
    case 'dynamic-eq-similar-triangle':
      return { xLabel: 'φ / °', f1Title: 'N（恒定）', f2Title: 'T - 过程', points }
    case 'dynamic-eq-aux-circle':
      return { xLabel: 'φ₁ / °', f1Title: 'T₁ - 过程', f2Title: 'T₂ - 过程', points }
  }
}
