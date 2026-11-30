/**
 * Nonlinear Simple Pendulum ODE Physics Engine (RK4 + Exact Elliptic Period).
 *
 * Solves the true nonlinear equation of motion:
 *   d²θ / dt² = -(g / L) * sin(θ)
 * using fixed-step 4th-order Runge-Kutta integration (dt = 1/480 s) so large-angle
 * anharmonicity is physically genuine rather than a fixed-period cosine animation.
 *
 * Period measurement detects exact positive-going equilibrium crossings
 * (θ crossing 0 with ω > 0) via linear sub-step interpolation, yielding high-precision
 * full-oscillation period readings `T测` that agree with the exact AGM complete elliptic
 * integral `T_exact = 4√(L/g) K(sin(θ₀/2))` to < 0.05%.
 */

export interface PendulumParams {
  /** Pendulum length L in meters (0.20 – 2.50 m). */
  readonly length: number
  /** Initial release angle θ₀ in degrees (2° – 75°). */
  readonly initialAngleDeg: number
  /** Gravitational acceleration g in m/s² (1.0 – 25.0 m/s²). */
  readonly gravity: number
}

export type AngleRegime = 'small' | 'near-small' | 'large'

export interface PendulumState {
  readonly theta: number
  readonly omega: number
  readonly elapsedTime: number
  readonly cycleCount: number
  /** Most recent measured full oscillation period (s), or null until first cycle completes. */
  readonly measuredPeriod: number | null
  /** Running average of measured full oscillation periods (s). */
  readonly averageMeasuredPeriod: number | null
  /** Progress 0..1 towards the next complete oscillation period measurement. */
  readonly cycleProgress: number
  /** Timestamp (s) of the last upward zero-crossing (θ: - -> +, ω > 0). */
  readonly lastUpwardCrossing: number | null
  /** Number of upward zero crossings seen since reset. */
  readonly crossingCount: number
  /** Individual measured periods for averaging. */
  readonly periodSamples: readonly number[]
}

export interface PendulumRecord {
  readonly id: number
  readonly length: number
  readonly initialAngleDeg: number
  readonly gravity: number
  readonly measuredPeriod: number
  readonly measuredPeriodSq: number
  readonly theoreticalPeriod: number
  readonly exactEllipticPeriod: number
  readonly deviationPct: number
  readonly regime: AngleRegime
}

const FIXED_SUBSTEP = 1 / 480
const MAX_FRAME_DT = 0.25
const MAX_PERIOD_SAMPLES = 12

export const DEG_TO_RAD = Math.PI / 180
export const RAD_TO_DEG = 180 / Math.PI

/** Small-angle theoretical period T₀ = 2π√(L / g). */
export function theoreticalSmallAnglePeriod(length: number, gravity: number): number {
  const safeL = Math.max(0.05, length)
  const safeG = Math.max(0.1, gravity)
  return 2 * Math.PI * Math.sqrt(safeL / safeG)
}

/**
 * Exact nonlinear period via Arithmetic-Geometric Mean (AGM) for the complete
 * elliptic integral of the first kind K(k):
 *   T_exact = (2π / AGM(1, cos(θ₀/2))) * √(L / g)
 */
export function exactEllipticPeriod(length: number, gravity: number, initialAngleDeg: number): number {
  const t0 = theoreticalSmallAnglePeriod(length, gravity)
  const theta0 = Math.min(Math.abs(initialAngleDeg), 175) * DEG_TO_RAD
  let a = 1
  let b = Math.cos(theta0 * 0.5)
  for (let i = 0; i < 12; i++) {
    const nextA = 0.5 * (a + b)
    const nextB = Math.sqrt(a * b)
    if (Math.abs(nextA - nextB) < 1e-13) {
      a = nextA
      break
    }
    a = nextA
    b = nextB
  }
  return t0 / a
}

/** Classify angle into textbook small-angle, near-small, or large-angle nonlinear regime. */
export function classifyAngleRegime(initialAngleDeg: number): AngleRegime {
  const absDeg = Math.abs(initialAngleDeg)
  if (absDeg <= 5.001) return 'small'
  if (absDeg <= 10.001) return 'near-small'
  return 'large'
}

export function regimeLabel(regime: AngleRegime): string {
  if (regime === 'small') return '小摆角近似成立 (θ₀ ≤ 5°)'
  if (regime === 'near-small') return '近似临界区 (5° < θ₀ ≤ 10°)'
  return '大摆角非线性区 (θ₀ > 10°)'
}

export function createInitialPendulumState(params: PendulumParams): PendulumState {
  return {
    theta: params.initialAngleDeg * DEG_TO_RAD,
    omega: 0,
    elapsedTime: 0,
    cycleCount: 0,
    measuredPeriod: null,
    averageMeasuredPeriod: null,
    cycleProgress: 0,
    lastUpwardCrossing: null,
    crossingCount: 0,
    periodSamples: [],
  }
}

/**
 * Advance the pendulum ODE state by `dtSeconds` using fixed sub-steps of RK4.
 * Pure function returning the updated immutable state.
 */
export function stepPendulumState(
  state: PendulumState,
  params: PendulumParams,
  dtSeconds: number,
): PendulumState {
  if (dtSeconds <= 0 || !Number.isFinite(dtSeconds)) return state

  const gOverL = Math.max(0.1, params.gravity) / Math.max(0.05, params.length)
  const clampedDt = Math.min(dtSeconds, MAX_FRAME_DT)
  const steps = Math.max(1, Math.ceil(clampedDt / FIXED_SUBSTEP))
  const h = clampedDt / steps

  let theta = state.theta
  let omega = state.omega
  let t = state.elapsedTime
  let cycleCount = state.cycleCount
  let measuredPeriod = state.measuredPeriod
  let averageMeasuredPeriod = state.averageMeasuredPeriod
  let lastUpwardCrossing = state.lastUpwardCrossing
  let crossingCount = state.crossingCount
  let periodSamples = state.periodSamples

  for (let i = 0; i < steps; i++) {
    const prevTheta = theta
    const prevOmega = omega
    const prevT = t

    // RK4 for dθ/dt = ω, dω/dt = -(g/L) sin(θ)
    const k1Theta = omega
    const k1Omega = -gOverL * Math.sin(theta)

    const k2Theta = omega + 0.5 * h * k1Omega
    const k2Omega = -gOverL * Math.sin(theta + 0.5 * h * k1Theta)

    const k3Theta = omega + 0.5 * h * k2Omega
    const k3Omega = -gOverL * Math.sin(theta + 0.5 * h * k2Theta)

    const k4Theta = omega + h * k3Omega
    const k4Omega = -gOverL * Math.sin(theta + h * k3Theta)

    theta += (h / 6) * (k1Theta + 2 * k2Theta + 2 * k3Theta + k4Theta)
    omega += (h / 6) * (k1Omega + 2 * k2Omega + 2 * k3Omega + k4Omega)
    t += h

    // First full oscillation from rest (+θ₀, ω=0): exact return peak when ω crosses + -> <= 0 at θ > 0
    if (cycleCount === 0 && prevOmega > 0 && omega <= 0 && theta > 0 && t > 0.1) {
      const denom = prevOmega - omega
      const frac = denom > 1e-12 ? prevOmega / denom : 0.5
      const period = prevT + frac * h
      if (period > 0.05 && Number.isFinite(period)) {
        cycleCount = 1
        measuredPeriod = period
        periodSamples = [period]
        averageMeasuredPeriod = period
      }
    }

    // Subsequent full oscillations via positive-going equilibrium crossing (θ: <= 0 -> > 0 with ω > 0)
    if (prevTheta <= 0 && theta > 0 && omega > 0) {
      const denom = theta - prevTheta
      const frac = denom > 1e-12 ? -prevTheta / denom : 0.5
      const crossingTime = prevT + frac * h
      crossingCount += 1

      if (lastUpwardCrossing !== null) {
        const period = crossingTime - lastUpwardCrossing
        if (period > 0.05 && Number.isFinite(period)) {
          cycleCount += 1
          measuredPeriod = period
          const nextSamples =
            periodSamples.length >= MAX_PERIOD_SAMPLES
              ? [...periodSamples.slice(1), period]
              : [...periodSamples, period]
          periodSamples = nextSamples
          averageMeasuredPeriod =
            nextSamples.reduce((sum, value) => sum + value, 0) / nextSamples.length
        }
      }
      lastUpwardCrossing = crossingTime
    }
  }

  const expectedT = exactEllipticPeriod(params.length, params.gravity, params.initialAngleDeg)
  const cycleProgress =
    cycleCount === 0
      ? Math.min(0.99, t / Math.max(0.1, expectedT))
      : Math.min(1, (t % expectedT) / Math.max(0.1, expectedT))

  return {
    theta,
    omega,
    elapsedTime: t,
    cycleCount,
    measuredPeriod,
    averageMeasuredPeriod,
    cycleProgress,
    lastUpwardCrossing,
    crossingCount,
    periodSamples,
  }
}

/** Build a structured measurement row comparing measured T against small-angle T₀. */
export function buildPendulumRecord(
  id: number,
  params: PendulumParams,
  measuredPeriod: number,
): PendulumRecord {
  const t0 = theoreticalSmallAnglePeriod(params.length, params.gravity)
  const tExact = exactEllipticPeriod(params.length, params.gravity, params.initialAngleDeg)
  const deviationPct = ((measuredPeriod - t0) / t0) * 100
  return {
    id,
    length: params.length,
    initialAngleDeg: params.initialAngleDeg,
    gravity: params.gravity,
    measuredPeriod,
    measuredPeriodSq: measuredPeriod * measuredPeriod,
    theoreticalPeriod: t0,
    exactEllipticPeriod: tExact,
    deviationPct,
    regime: classifyAngleRegime(params.initialAngleDeg),
  }
}

/** Instantaneous linear speed of the pendulum bob (m/s). */
export function bobLinearSpeed(state: PendulumState, length: number): number {
  return Math.abs(state.omega) * Math.max(0.05, length)
}

/** Instantaneous tangential restoring acceleration magnitude (m/s²). */
export function bobRestoringAcceleration(state: PendulumState, gravity: number): number {
  return -gravity * Math.sin(state.theta)
}
