import type { PhysicsSceneSnapshot, PhysicsSceneSolveSummary } from './physics-code-types.ts'
import type { CodeVisualizationState } from './physics-code-types.ts'
export type { PhysicsSceneSolveSummary, PhysicsSceneSnapshot }
export interface PhysicsSceneCardData {
  readonly sceneId: string
  readonly revision: number
  readonly title: string
  readonly domain: string
  readonly cause: 'created' | 'solved' | 'command'
  readonly commandType: string | undefined
  readonly solve: PhysicsSceneSolveSummary | undefined
  readonly visualization?: CodeVisualizationState
  readonly scene: PhysicsSceneSnapshot['scene']
}
