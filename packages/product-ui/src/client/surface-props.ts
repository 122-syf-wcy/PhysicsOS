/**
 * Shared props for PhysicsOS product surfaces.
 *
 * The product surfaces are global panels, but they are rendered by the single
 * registered `main` occupant (`PhysicsSurface`), not each registered directly.
 * That means they must NOT compose `PropsRuntime<'main'>`: the framework
 * standard kit belongs to the occupant that the slot registry actually renders.
 * They declare exactly the seats they read instead.
 */

import type { TranslateNS } from '../view-props.ts'
import type { UseSessions } from '../view-props.ts'
import type { SnapshotSelectorHook } from '../store.ts'
import type { ProductWorkspaceSnapshot as WorkspaceSnapshot } from './session-view-types.ts'

/** Seats every product page reads: product copy plus the two list hooks. */
export interface ProductSurfaceBaseProps {
  t: TranslateNS<'physicsos'>
  /** Session list and current selection. */
  useSessions: UseSessions
  /** Workspace registry snapshot. */
  useWorkspaces: SnapshotSelectorHook<WorkspaceSnapshot>
}
