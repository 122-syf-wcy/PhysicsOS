import type { WorkspaceSnapshot } from '../../../physics/workspace-runtime.ts'
import type { PendulumParams, PendulumState } from '../pendulum-physics.ts'
import type { StudioPalette } from '../materials.ts'
import type { CameraPresetSpec, StudioCoreHandle } from '../studio-core.ts'

export interface PendulumLiveInput {
  readonly params: PendulumParams
  readonly state: PendulumState
}

export interface GeminiSceneController {
  readonly experimentId: string
  readonly cameraPresets: readonly CameraPresetSpec[]
  /**
   * Called on every animation frame to synchronize 3D transforms.
   * Return `true` when scene visuals changed and need a WebGL draw.
   */
  sync(snapshot: WorkspaceSnapshot, elapsed: number, pendulum?: PendulumLiveInput): boolean | void
  /** Re-theme dynamic textures when PhysicsOS switches light/dark mode. */
  onThemeChange?(palette: StudioPalette): void
  /** Optional dynamic preset resolver (e.g. bob close-up tracks live string length). */
  resolvePreset?(presetId: string): CameraPresetSpec | undefined
  dispose(): void
}

export interface GeminiSceneBuildContext {
  readonly experimentId: string
  readonly core: StudioCoreHandle
}
