/** Shared runtime entry for independent Web and Android consumers. Engines remain in their existing domain packages. */
export { createWorkbenchInstanceRuntime } from './client/physics/workbench-instance-runtime.ts'
export type { WorkbenchInstanceRuntime, WorkbenchInstanceSummary, CreateWorkbenchInstanceOptions, WorkbenchCommittedState } from './client/physics/workbench-instance-runtime.ts'
export { buildWorkspaceRuntime } from './client/physics/build-workspace-runtime.ts'
export type { WorkspaceRuntime, WorkspaceFrame } from './client/physics/workspace-runtime.ts'
