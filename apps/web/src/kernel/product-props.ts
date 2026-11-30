import { useMemo } from 'react'
import { bindSource } from './observable.ts'
import type { ProductRuntime } from '../product-runtime.ts'
import type { ProductSurfaceBaseProps } from '@product/surface-props.ts'

/** The retained views receive their exact observable data seats; no Session/controller services are mocked. */
export function useProductHooks(runtime: ProductRuntime) {
  return useMemo(() => ({
    useAuth: bindSource(runtime.auth.store),
    usePhysicsSurface: bindSource(runtime.surface.store),
    useLearningRecord: bindSource(runtime.learning.store),
    useRecentExperiments: bindSource(runtime.surface.recent),
    // These two structural adapters map product HTTP records to the older presentation-only list types.
    useSessions: bindSource(runtime.sessions) as ProductSurfaceBaseProps['useSessions'],
    useWorkspaces: bindSource(runtime.workspaces) as ProductSurfaceBaseProps['useWorkspaces'],
  }), [runtime])
}
