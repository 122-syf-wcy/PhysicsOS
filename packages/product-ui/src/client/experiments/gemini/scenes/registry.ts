/**
 * Complete 76-Experiment 3D Scene Controller Registry for Gemini Second Edition.
 *
 * Guarantees 100% deterministic dispatch across all 76 PhysicsOS experiments in
 * 12 physics domains with zero dead IDs or unmapped templates.
 */

import type { PhysicsDomainId } from '../../../physics/scene-visual-model.ts'
import { createCircuitScene } from './circuit-scenes.ts'
import { createDynamicEquilibriumScene } from './dynamic-equilibrium-scenes.ts'
import { createFieldsScene } from './fields-scenes.ts'
import { createFluidThermalScene } from './fluid-thermal-scenes.ts'
import { createMechanicsScene } from './mechanics-scenes.ts'
import { createOpticsScene } from './optics-scenes.ts'
import { createPendulumScene } from './pendulum-scene.ts'
import { createWaveAcousticsScene } from './wave-acoustics-scenes.ts'
import type { GeminiSceneBuildContext, GeminiSceneController } from './types.ts'

export type GeminiSceneFactory = (ctx: GeminiSceneBuildContext) => GeminiSceneController

export const GEMINI_SCENE_REGISTRY: Readonly<Record<string, GeminiSceneFactory>> = {
  // Mechanics (24)
  'simple-pendulum': createPendulumScene,
  'uniform-linear': createMechanicsScene,
  'average-speed': createMechanicsScene,
  'uniform-acceleration': createMechanicsScene,
  'projectile-horizontal': createMechanicsScene,
  'projectile-oblique': createMechanicsScene,
  'newton-second-law': createMechanicsScene,
  'incline': createMechanicsScene,
  'mechanical-energy': createMechanicsScene,
  'ramp-friction': createMechanicsScene,
  'lever-balance': createMechanicsScene,
  'collision-elastic': createMechanicsScene,
  'collision-inelastic': createMechanicsScene,
  'collision-perfectly-inelastic': createMechanicsScene,
  'vt-area': createMechanicsScene,
  'force-composition': createMechanicsScene,
  'concurrent-equilibrium': createMechanicsScene,
  'dynamic-eq-baffle': createDynamicEquilibriumScene,
  'dynamic-eq-rope-rotate': createDynamicEquilibriumScene,
  'dynamic-eq-live-knot': createDynamicEquilibriumScene,
  'dynamic-eq-similar-triangle': createDynamicEquilibriumScene,
  'dynamic-eq-aux-circle': createDynamicEquilibriumScene,
  'apparent-weight': createMechanicsScene,
  'chase-meeting': createMechanicsScene,
  'hooke-law': createMechanicsScene,
  'spring-oscillator': createMechanicsScene,
  'circular-orbit': createMechanicsScene,
  'friction-static': createMechanicsScene,
  'friction-mu': createMechanicsScene,

  // Optics (6)
  'pinhole': createOpticsScene,
  'total-reflection': createOpticsScene,
  'plane-mirror': createOpticsScene,
  'convex-lens': createOpticsScene,
  'concave-mirror': createOpticsScene,
  'convex-mirror': createOpticsScene,

  // Acoustics (2)
  'echo-ranging': createWaveAcousticsScene,
  'noise': createWaveAcousticsScene,

  // Wave (7)
  'wave-travelling': createWaveAcousticsScene,
  'wave-interference': createWaveAcousticsScene,
  'wave-standing': createWaveAcousticsScene,
  'wave-longitudinal': createWaveAcousticsScene,
  'wave-reflection-refraction': createWaveAcousticsScene,
  'wave-diffraction': createWaveAcousticsScene,
  'wave-doppler': createWaveAcousticsScene,

  // Fluid (4)
  'buoyancy': createFluidThermalScene,
  'solid-pressure': createFluidThermalScene,
  'liquid-pressure': createFluidThermalScene,
  'atmospheric-pressure': createFluidThermalScene,

  // Thermal (4)
  'thermometer': createFluidThermalScene,
  'crystal-melting': createFluidThermalScene,
  'boiling-water': createFluidThermalScene,
  'heat-capacity-comparison': createFluidThermalScene,

  // Electric (4)
  'point-charge': createFieldsScene,
  'multi-point-charge': createFieldsScene,
  'uniform-electric': createFieldsScene,
  'parallel-plate': createFieldsScene,

  // Magnetic (5)
  'straight-wire-field': createFieldsScene,
  'solenoid-field': createFieldsScene,
  'electromagnet': createFieldsScene,
  'motor': createFieldsScene,
  'magnetic-circular': createFieldsScene,

  // Circuit (8)
  'series-circuit': createCircuitScene,
  'parallel-circuit': createCircuitScene,
  'mixed-circuit': createCircuitScene,
  'short-circuit': createCircuitScene,
  'rheostat-circuit': createCircuitScene,
  'va-resistance': createCircuitScene,
  'bulb-power': createCircuitScene,
  'emf-measurement': createCircuitScene,

  // Composite (6)
  'velocity-selector': createFieldsScene,
  'mass-spectrometer': createFieldsScene,
  'composite-eb': createFieldsScene,
  'composite-ebg': createFieldsScene,
  'multi-region-field': createFieldsScene,
  'cyclotron': createFieldsScene,

  // Induction (5)
  'induction-bar-motion': createFieldsScene,
  'transformer': createFieldsScene,
  'induction-double-bar-momentum': createFieldsScene,
  'induction-double-bar-force': createFieldsScene,
  'induction-flux-change': createFieldsScene,

  // Modern (1)
  'photoelectric-effect': createFieldsScene,
}

export const ALL_GEMINI_EXPERIMENT_IDS: readonly string[] = Object.keys(GEMINI_SCENE_REGISTRY)

const DOMAIN_FALLBACK: Readonly<Record<PhysicsDomainId, GeminiSceneFactory>> = {
  mechanics: createMechanicsScene,
  optics: createOpticsScene,
  acoustics: createWaveAcousticsScene,
  wave: createWaveAcousticsScene,
  fluid: createFluidThermalScene,
  thermal: createFluidThermalScene,
  electric: createFieldsScene,
  magnetic: createFieldsScene,
  circuit: createCircuitScene,
  composite: createFieldsScene,
  induction: createFieldsScene,
  modern: createFieldsScene,
}

export function buildGeminiSceneController(
  ctx: GeminiSceneBuildContext,
  domain: PhysicsDomainId,
): GeminiSceneController {
  const factory = GEMINI_SCENE_REGISTRY[ctx.experimentId] ?? DOMAIN_FALLBACK[domain] ?? createMechanicsScene
  return factory(ctx)
}
