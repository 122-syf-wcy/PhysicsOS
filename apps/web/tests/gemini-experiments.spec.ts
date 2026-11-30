import { describe, expect, it } from 'vitest'
import {
  EXPERIMENT_TEMPLATE_GROUPS,
  EXPERIMENT_TEMPLATES,
  SELECTABLE_TEMPLATE_COUNT,
} from '@product/physics/experiment-templates.ts'
import {
  getExperimentEdition,
  setExperimentEdition,
  subscribeExperimentEdition,
} from '@product/experiments/experiment-edition.ts'
import {
  buildPendulumRecord,
  classifyAngleRegime,
  createInitialPendulumState,
  exactEllipticPeriod,
  stepPendulumState,
  theoreticalSmallAnglePeriod,
} from '@product/experiments/gemini/pendulum-physics.ts'
import { EXPERIMENT_STUDIO_SPECS } from '@product/experiments/gemini/experiment-guides.ts'
import {
  ALL_GEMINI_EXPERIMENT_IDS,
  GEMINI_SCENE_REGISTRY,
} from '@product/experiments/gemini/scenes/registry.ts'
import {
  defaultDynamicEquilibriumParams,
  DYNAMIC_EQ_GRAVITY,
  solveDynamicEquilibrium,
} from '@product/physics/dynamic-equilibrium-model.ts'

describe('Gemini Second Edition — 81-Experiment Completeness & Template Integrity', () => {
  it('fixes noise placement under acoustics (2 acoustics, 4 thermal) and keeps all 81 selectable templates', () => {
    expect(SELECTABLE_TEMPLATE_COUNT).toBe(81)
    const acoustics = EXPERIMENT_TEMPLATE_GROUPS.find(g => g.id === 'acoustics')
    const thermal = EXPERIMENT_TEMPLATE_GROUPS.find(g => g.id === 'thermal')
    expect(acoustics?.templates.map(t => t.id)).toEqual(['echo-ranging', 'noise'])
    expect(thermal?.templates.map(t => t.id)).toEqual([
      'thermometer',
      'crystal-melting',
      'boiling-water',
      'heat-capacity-comparison',
    ])
  })

  it('registers bespoke 3D scene controllers and pedagogical studio specs for 100% of all 81 experiments', () => {
    const selectableIds = EXPERIMENT_TEMPLATES.filter(t => t.comingSoon !== true).map(t => t.id)
    expect(selectableIds.length).toBe(81)
    expect(ALL_GEMINI_EXPERIMENT_IDS.length).toBe(81)

    for (const id of selectableIds) {
      expect(GEMINI_SCENE_REGISTRY[id], `Missing 3D scene registry for ${id}`).toBeTypeOf('function')
      const spec = EXPERIMENT_STUDIO_SPECS[id]
      expect(spec, `Missing studio inquiry spec for ${id}`).toBeDefined()
      if (spec === undefined) continue
      expect(spec.formula.trim().length).toBeGreaterThan(0)
      expect(spec.subtitle.trim().length).toBeGreaterThan(0)
      expect(spec.inquirySteps).toHaveLength(4)
      for (const step of spec.inquirySteps) {
        expect(step.trim().length).toBeGreaterThan(6)
      }
    }
  })

  it('switches experiment edition reactively between gpt-v1 and gemini-v2', () => {
    const events: string[] = []
    const unsub = subscribeExperimentEdition(() => {
      events.push(getExperimentEdition())
    })
    setExperimentEdition('gpt-v1')
    expect(getExperimentEdition()).toBe('gpt-v1')
    setExperimentEdition('gemini-v2')
    expect(getExperimentEdition()).toBe('gemini-v2')
    unsub()
    expect(events).toContain('gpt-v1')
    expect(events).toContain('gemini-v2')
  })
})

describe('Gemini Second Edition — Nonlinear Simple Pendulum RK4 ODE Engine', () => {
  const simulateSeconds = (
    params: { length: number; initialAngleDeg: number; gravity: number },
    seconds: number,
  ) => {
    let state = createInitialPendulumState(params)
    const dt = 1 / 60
    const steps = Math.round(seconds / dt)
    for (let i = 0; i < steps; i++) {
      state = stepPendulumState(state, params, dt)
    }
    return state
  }

  it('matches small-angle theoretical period T₀ = 2π√(L/g) closely at θ₀ = 5°', () => {
    const params = { length: 0.5, initialAngleDeg: 5, gravity: 9.8 }
    const state = simulateSeconds(params, 6.0)
    const t0 = theoreticalSmallAnglePeriod(params.length, params.gravity)
    const tExact = exactEllipticPeriod(params.length, params.gravity, params.initialAngleDeg)

    expect(classifyAngleRegime(params.initialAngleDeg)).toBe('small')
    expect(state.cycleCount).toBeGreaterThanOrEqual(3)
    expect(state.averageMeasuredPeriod).not.toBeNull()

    const measured = state.averageMeasuredPeriod!
    expect(Math.abs(measured - t0) / t0).toBeLessThan(0.0015)
    expect(Math.abs(measured - tExact) / tExact).toBeLessThan(0.0005)
  })

  it('verifies linear proportionality T² ∝ L across different lengths', () => {
    const g = 9.8
    const s1 = simulateSeconds({ length: 0.5, initialAngleDeg: 5, gravity: g }, 6.0)
    const s2 = simulateSeconds({ length: 2.0, initialAngleDeg: 5, gravity: g }, 9.0)

    const ratio = (s2.averageMeasuredPeriod! ** 2) / (s1.averageMeasuredPeriod! ** 2)
    expect(ratio).toBeCloseTo(4.0, 2)
  })

  it('captures authentic large-angle anharmonic period lengthening (~+7.3%) at θ₀ = 60°', () => {
    const params = { length: 1.5, initialAngleDeg: 60, gravity: 9.8 }
    const state = simulateSeconds(params, 9.5)
    const t0 = theoreticalSmallAnglePeriod(params.length, params.gravity)
    const tExact = exactEllipticPeriod(params.length, params.gravity, params.initialAngleDeg)

    expect(classifyAngleRegime(params.initialAngleDeg)).toBe('large')
    expect(state.cycleCount).toBeGreaterThanOrEqual(2)
    const measured = state.averageMeasuredPeriod!

    // True nonlinear period at 60° is ~1.07318 * T₀ (+7.32%)
    const record = buildPendulumRecord(1, params, measured)
    expect(record.deviationPct).toBeGreaterThan(7.0)
    expect(record.deviationPct).toBeLessThan(7.6)
    expect(Math.abs(measured - tExact) / tExact).toBeLessThan(0.001)
    expect(t0).toBeCloseTo(2.458, 2)
  })
})

describe('Dynamic Equilibrium 5 Classic High-School Models — Exact Analytical Physics', () => {
  it('baffle rotation: ΣF = 0, N₁ strictly decreases, and N₂ reaches exact minimum mg·sinθ at β = 90°', () => {
    const base = { ...defaultDynamicEquilibriumParams('dynamic-eq-baffle'), mass: 2, thetaDeg: 30 }
    const s60 = solveDynamicEquilibrium('dynamic-eq-baffle', { ...base, betaDeg: 60 })
    const s90 = solveDynamicEquilibrium('dynamic-eq-baffle', { ...base, betaDeg: 90 })
    const s120 = solveDynamicEquilibrium('dynamic-eq-baffle', { ...base, betaDeg: 120 })
    for (const s of [s60, s90, s120]) expect(s.residual).toBeLessThan(1e-10)
    expect(s60.f1.magnitude).toBeGreaterThan(s90.f1.magnitude)
    expect(s90.f1.magnitude).toBeGreaterThan(s120.f1.magnitude)
    expect(s90.f2.magnitude).toBeCloseTo(2 * DYNAMIC_EQ_GRAVITY * Math.sin(Math.PI / 6), 10)
    expect(s60.f2.magnitude).toBeGreaterThan(s90.f2.magnitude)
    expect(s120.f2.magnitude).toBeGreaterThan(s90.f2.magnitude)
  })

  it('rope rotation: ΣF = 0, T_A strictly decreases as α drops, F hits exact minimum mg·sinθ when F ⊥ T_A', () => {
    const base = { ...defaultDynamicEquilibriumParams('dynamic-eq-rope-rotate'), mass: 3, thetaDeg: 30 }
    const s90 = solveDynamicEquilibrium('dynamic-eq-rope-rotate', { ...base, alphaDeg: 90 })
    const s60 = solveDynamicEquilibrium('dynamic-eq-rope-rotate', { ...base, alphaDeg: 60 })
    const s30 = solveDynamicEquilibrium('dynamic-eq-rope-rotate', { ...base, alphaDeg: 30 })
    for (const s of [s90, s60, s30]) expect(s.residual).toBeLessThan(1e-10)
    expect(s90.f1.magnitude).toBeGreaterThan(s60.f1.magnitude)
    expect(s60.f1.magnitude).toBeGreaterThan(s30.f1.magnitude)
    expect(s60.f2.magnitude).toBeCloseTo(3 * DYNAMIC_EQ_GRAVITY * Math.sin(Math.PI / 6), 10)
    expect(s90.f2.magnitude).toBeGreaterThan(s60.f2.magnitude)
    expect(s30.f2.magnitude).toBeGreaterThan(s60.f2.magnitude)
  })

  it('live-knot clothesline: tension T₁ = T₂ is strictly invariant to right anchor height h and grows with span d', () => {
    const base = { ...defaultDynamicEquilibriumParams('dynamic-eq-live-knot'), mass: 2, spanD: 2.4, ropeL: 4.0 }
    const low = solveDynamicEquilibrium('dynamic-eq-live-knot', { ...base, heightDiff: -0.8 })
    const mid = solveDynamicEquilibrium('dynamic-eq-live-knot', { ...base, heightDiff: 0 })
    const high = solveDynamicEquilibrium('dynamic-eq-live-knot', { ...base, heightDiff: 0.8 })
    const wider = solveDynamicEquilibrium('dynamic-eq-live-knot', { ...base, spanD: 3.2, heightDiff: 0 })
    for (const s of [low, mid, high, wider]) {
      expect(s.residual).toBeLessThan(1e-10)
      expect(s.f1.magnitude).toBeCloseTo(s.f2.magnitude, 10)
    }
    expect(low.f1.magnitude).toBeCloseTo(mid.f1.magnitude, 10)
    expect(high.f1.magnitude).toBeCloseTo(mid.f1.magnitude, 10)
    expect(wider.f1.magnitude).toBeGreaterThan(mid.f1.magnitude * 1.25)
  })

  it('hemisphere similar triangle: normal force N = mgR/(R+H) stays strictly constant while T decreases with φ', () => {
    const base = { ...defaultDynamicEquilibriumParams('dynamic-eq-similar-triangle'), mass: 2, radiusR: 1.2, pulleyH: 0.8 }
    const s75 = solveDynamicEquilibrium('dynamic-eq-similar-triangle', { ...base, phiDeg: 75 })
    const s45 = solveDynamicEquilibrium('dynamic-eq-similar-triangle', { ...base, phiDeg: 45 })
    const s15 = solveDynamicEquilibrium('dynamic-eq-similar-triangle', { ...base, phiDeg: 15 })
    const expectedN = (2 * DYNAMIC_EQ_GRAVITY * 1.2) / (1.2 + 0.8)
    for (const s of [s75, s45, s15]) {
      expect(s.residual).toBeLessThan(1e-10)
      expect(s.f1.magnitude).toBeCloseTo(expectedN, 10)
    }
    expect(s75.f2.magnitude).toBeGreaterThan(s45.f2.magnitude)
    expect(s45.f2.magnitude).toBeGreaterThan(s15.f2.magnitude)
  })

  it('auxiliary circle (Lami theorem): obtuse γ = 120° peaks at circumcircle diameter mg/sinγ when φ₁ = 90°', () => {
    const base = { ...defaultDynamicEquilibriumParams('dynamic-eq-aux-circle'), mass: 2, gammaDeg: 120 }
    const s60 = solveDynamicEquilibrium('dynamic-eq-aux-circle', { ...base, phi1Deg: 60 })
    const s90 = solveDynamicEquilibrium('dynamic-eq-aux-circle', { ...base, phi1Deg: 90 })
    const s105 = solveDynamicEquilibrium('dynamic-eq-aux-circle', { ...base, phi1Deg: 105 })
    const diameter = (2 * DYNAMIC_EQ_GRAVITY) / Math.sin((120 * Math.PI) / 180)
    for (const s of [s60, s90, s105]) expect(s.residual).toBeLessThan(1e-10)
    expect(s90.f2.magnitude).toBeCloseTo(diameter, 10)
    expect(s60.f2.magnitude).toBeLessThan(s90.f2.magnitude)
    expect(s105.f2.magnitude).toBeLessThan(s90.f2.magnitude)
  })
})
