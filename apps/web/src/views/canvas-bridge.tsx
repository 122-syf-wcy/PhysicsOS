import { createElement, useEffect, useMemo, type ComponentType, type ReactNode } from 'react'
import { createCanvasViewStore } from '@product/canvas/view-store.ts'
import { createCanvasRendererController } from '@product/canvas/renderer-controller.ts'
import { canvasCallbacks, createCanvasEntryController } from '@product/canvas/callbacks.ts'
import { canvasExperimentOf } from '@product/canvas/scene-handover.ts'
import { CanvasSurface } from '@product/canvas/CanvasSurface.tsx'
import { CanvasWorkspace } from '@product/canvas/CanvasWorkspace.tsx'
import { CanvasInstanceView, CanvasFrameStage } from '@product/canvas/CanvasInstanceViews.tsx'
import { CanvasOverlay } from '@product/canvas/CanvasOverlay.tsx'
import type { CanvasInjected } from '@product/canvas/contract.ts'
import type { PhysicsSceneRef } from '@product/surface-store.ts'
import { loadWorkspaceModule } from '@product/optional-modules.ts'
import { createSceneObject } from '@physicsos/physics-workbench/codec'
import { copyJsonObject } from '@physicsos/physics-workbench/json'
import { randomUUID } from '../kernel/crypto.ts'
import { bindSource, bindKeyedSource } from '../kernel/observable.ts'
import type { ProductRuntime } from '../product-runtime.ts'

/** Only these retained component assemblies exist; this is not a plugin or Slot registry. */
function element<P extends object>(component: ComponentType<P>, props: Record<string, unknown>): ReactNode {
  return createElement(component, props as P)
}
const bridges = new WeakMap<ProductRuntime, ReturnType<typeof assembleCanvas>>()

function assembleCanvas(runtime: ProductRuntime) {
  const { canvas, surface, auth, learning } = runtime
  const view = createCanvasViewStore().create()
  const renderers = createCanvasRendererController(canvas, location.origin)
  const isCurrent = (): boolean => {
    const account = runtime.account(), state = canvas.getSnapshot()
    return account !== undefined && state.authScope !== 'paused' && state.namespace === `${encodeURIComponent(account.id)}|${encodeURIComponent(account.schoolId)}`
  }
  const entry = createCanvasEntryController({ controller: canvas, openCanvas: id => surface.openCanvas(id), isCurrent,
    sceneInput: async ref => {
      const input = canvasExperimentOf(ref)
      if (ref.canvasTemplateId || input.source.kind !== 'import') return input
      const module = await loadWorkspaceModule(), templateId = module.artTemplateIdOfSceneId(ref.sceneId)
      return templateId ? { ...input, templateId, source: { ...input.source, kind: 'template', id: templateId,
        metadata: { ...(input.source.metadata ?? {}), restoredTemplateSceneId: ref.sceneId } } } : input
    },
  })
  const releaseActions = entry.bindViewActions(view.actions)
  const commands = canvasCallbacks(canvas)
  const injected: Omit<CanvasInjected, 'hooks' | 'keyedHooks'> = {
    ...entry.callbacks,
    canvasCommands: commands,
    canvasInstanceKey: (canvasId, instanceId) => canvas.instanceKey(canvasId, instanceId),
    openCanvasView: entry.callbacks.openCanvasView,
    returnToExperiments: () => surface.openExperimentPicker(),
    getCanvasReadout: (instanceKey, index) => canvas.getSampleReadout(instanceKey, index),
    openCanvasInstanceInLab: async (canvasId, instanceId, signal) => {
      signal?.throwIfAborted()
      const namespace = canvas.getSnapshot().namespace
      await canvas.flush(canvasId)
      signal?.throwIfAborted()
      if (!isCurrent() || namespace !== canvas.getSnapshot().namespace || surface.store.getSnapshot().canvasId !== canvasId) throw new Error('CANVAS_VIEW_CHANGED')
      const document = canvas.documentSource(canvasId).getSnapshot(), instance = document.manifest?.instances.find(item => item.instanceId === instanceId)
      const current = instance && document.objects[instance.currentScene.digest], origin = instance && document.objects[instance.originScene.digest]
      if (!instance || current?.kind !== 'scene' || origin?.kind !== 'scene') throw new Error('CANVAS_INSTANCE_MISSING')
      const id = `lab-copy-${randomUUID()}`, scene = createSceneObject({ ...copyJsonObject(current.scene), id, revision: 0 }).scene
      surface.open('lab', { sceneId: id, scene, originScene: origin.scene, canvasSource: instance.source,
        ...(instance.templateId ? { canvasTemplateId: instance.templateId } : {}), ...(instance.templateRelease ? { canvasTemplateRelease: instance.templateRelease } : {}),
        ...(instance.buildMode === 'construct' ? { buildMode: true } : {}) })
    },
    attachCanvasRenderer: renderers.attach,
    retryCanvasRenderer: renderers.refresh,
    applyCanvasRendererIntent: renderers.applyIntent,
    cancelCanvasRendererPreview: renderers.releasePreview,
    applyCanvasNativeAction: renderers.nativeAction,
    ownsCanvasNativePreview: renderers.ownsPreview,
  }
  const bindings: Record<string, unknown> = {
    ...injected, t: runtime.t, actions: view.actions, useStore: bindSource(view),
    useCanvasRoster: bindSource(canvas.state), usePhysicsSurface: bindSource(surface.store), useCanvasRecent: bindSource(surface.recent), useCanvasLearning: bindSource(learning.store),
    useCanvasDocument: bindKeyedSource(key => key ? canvas.documentSource(key) : undefined),
    useCanvasNoteDraft: bindKeyedSource(key => key ? canvas.noteDraftSource(key) : undefined),
    useCanvasInstance: bindKeyedSource(canvas.instanceSource), useCanvasFrame: bindKeyedSource(canvas.frameSource),
    useCanvasIncomingSource: bindKeyedSource(entry.incomingSource), useCanvasRenderer: bindKeyedSource(renderers.source),
    useSessions: bindSource(runtime.sessions), useWorkspaces: bindSource(runtime.workspaces),
    renderFactorySlot(name: string, owner: Record<string, unknown>): ReactNode {
      if (name === 'physicsos.canvas.workbench') return element(CanvasWorkspace, { ...bindings, ...owner })
      if (name === 'physicsos.canvas.instance') return element(CanvasInstanceView, { ...bindings, ...owner })
      throw new Error(`未连接的画布组件：${name}`)
    },
    renderSlot(name: string, owner: Record<string, unknown>): ReactNode {
      if (name === 'physicsos.canvas.frame') return element(CanvasFrameStage, { ...bindings, ...owner })
      throw new Error(`未连接的画布视图：${name}`)
    },
    useFactorySlot<P extends object>(_name: string, component: ComponentType<P>) {
      // The five native ReactFlow nodes use a stable wrapper so drags retain their local state.
      return useMemo(() => (owner: Record<string, unknown>) => element(component, { ...bindings, ...owner }), [component])
    },
  }
  let account = runtime.accountKey()
  const stop = auth.store.subscribe(() => {
    const next = runtime.accountKey()
    if (next !== account) { account = next; entry.clearAccount(); view.actions.chooseCanvas(undefined) }
  })
  return { callbacks: entry.callbacks, bindings,
    dispose() { stop(); releaseActions(); entry.dispose(); renderers.dispose() } }
}
export function createCanvasBridge(runtime: ProductRuntime) {
  let bridge = bridges.get(runtime)
  if (!bridge) { bridge = assembleCanvas(runtime); bridges.set(runtime, bridge) }
  return bridge.callbacks
}
export function disposeCanvasBridge(runtime: ProductRuntime): void { bridges.get(runtime)?.dispose(); bridges.delete(runtime) }
export function CanvasPage({ runtime }: { runtime: ProductRuntime }) {
  createCanvasBridge(runtime)
  useEffect(() => { void runtime.requireCanvas().catch(runtime.report) }, [runtime])
  return <>{element(CanvasSurface, bridges.get(runtime)!.bindings)}</>
}
export function CanvasDialogs({ runtime }: { runtime: ProductRuntime }) {
  const bridge = bridges.get(runtime)
  return bridge ? <>{element(CanvasOverlay, bridge.bindings)}</> : null
}
export function addSceneToCanvas(runtime: ProductRuntime, ref: PhysicsSceneRef): void { createCanvasBridge(runtime).requestSceneInCanvas(ref) }
