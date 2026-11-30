import type { CodeExperimentRef, CodeVisualizationSource, CodeVisualizationState } from '@physicsos/agent-tools'
import type { JsonValue } from '@physicsos/physics-workbench/types'
import type { QuantityProvenance } from '@physicsos/physics-core'

export type { CodeExperimentRef, CodeVisualizationSource, CodeVisualizationState }
export type PhysicsSceneSnapshotCause = 'created' | 'solved' | 'command'
export interface PhysicsSceneSolveSummary {
  readonly knowns: readonly { readonly key: string; readonly label: string; readonly symbol: string; readonly value: number | null; readonly unit: string }[]
  readonly targets: readonly string[]
  readonly answers: readonly { readonly key: string; readonly label: string; readonly symbol: string; readonly value: string; readonly unit: string; readonly provenance: QuantityProvenance | null }[]
  readonly steps: readonly { readonly index: number; readonly title: string; readonly description: string; readonly substitution?: string; readonly result?: string }[]
  readonly verification?: { readonly status: string; readonly checks: readonly { readonly id: string; readonly passed: boolean; readonly message?: string }[] }
  readonly issues: readonly { readonly code: string; readonly message: string; readonly severity: string }[]
  readonly goldenQuestionId?: string
}
export interface PhysicsSceneSnapshot {
  sceneId: string; revision: number; domain: string; engineId: string; title: string; experimentId?: string; model?: string
  cause: PhysicsSceneSnapshotCause; commandType?: string; eventType?: string; sourceQuestionId?: string; turn?: number
  solve?: PhysicsSceneSolveSummary; visualization?: CodeVisualizationState; scene: JsonValue
}
export interface PhysicsSolveTrace {
  turn?: number; status: 'solved' | 'rejected'; workflowState: string; domain?: string; model?: string
  goldenQuestionId?: string; attempt?: number; sceneId?: string; reusedScene?: boolean
  verification?: { status: string; passed: number; total: number; failed: readonly { readonly id: string; readonly message?: string }[] }
  answers: readonly { readonly key: string; readonly value: string; readonly unit: string }[]
  issues: readonly { readonly code: string; readonly severity: string }[]; retryGuidance: readonly { readonly code: string }[]; durationMs: number
}
