/**
 * Floating-pane layout kit and split-tree engine extracted for PhysicsOS Web.
 */

export type {
  ApplyResult, DockMode, DockZone, FloatRect, LayoutNode, LayoutOp, LayoutState, NodeId,
  PaneAttachment, PaneHost, PaneId, PaneNode, SplitAxis, SplitDirection, SplitId,
  SplitNode, TabId, TabRecord,
} from './dockkit-core/contract/types.ts'
export { applyOp, replay } from './dockkit-core/engine/operations.ts'
export {
  dockPaneIds, findParent, findTabPane, getNode, getPane, getSplit, getTab, topRightPaneId,
} from './dockkit-core/engine/tree.ts'
export {
  canSplit, clampSizes, DOCK_EDGE_FRACTION, DOCK_ZONES, dockPaneCount,
  FLOAT_DEFAULT_SIZE, FLOAT_MIN_SIZE, MAX_DOCK_PANES, MIN_PANE_FRACTION, zoneAt, zoneSplit,
} from './dockkit-core/engine/constraints.ts'
export {
  containsPoint, dividerSizes, DRAG_THRESHOLD, floatRectAt, halvesFit, insertionIndex,
  movedRect, passedThreshold, resizedRect, SPLIT_MINIMUMS, zoneInRect,
} from './dockkit-core/engine/geometry.ts'
export type { DropTarget, HalvesFit, PaneMeasure, Rect, Size, SplitMinimums } from './dockkit-core/engine/geometry.ts'
export {
  activeDockPaneId, findContentTab, findPaneContentTab, planAddTab, planDropTab, planDuplicateTab, planFloatTab,
  planOpenContent, planPlaceTab, planResizeSplit, planSetExpanded, planSetMode,
  planSettle, planSplitPane, planUnfloatPane,
} from './dockkit-core/engine/planner.ts'
export type { Mint, OpenContentInput, PlannedTab } from './dockkit-core/engine/planner.ts'
export { createIdMinter, createInitialState } from './dockkit-core/engine/initial.ts'
export type { IdMinter, TabFactory } from './dockkit-core/engine/initial.ts'
export type { DockIntents, DockLabels, TabMenuExtras, TabRenderer } from './dockkit-core/contract/adapter.ts'
export { FloatLayer } from './dockkit-core/components/FloatLayer.tsx'
export type { FloatLayerProps } from './dockkit-core/components/FloatLayer.tsx'
