/**
 * The one physics workspace.
 *
 * There is deliberately no `MechanicsLabWorkspace` / `ElectricLabWorkspace`: a
 * domain is a {@link WorkspaceRuntime} plus a renderer in the registry, never a
 * new page. This shell owns layout, playback and panel state; the runtime owns
 * every physical fact. Adding `circuit` or `induction` later means one runtime
 * adapter and one renderer, with no change here.
 *
 * Geometry contract: the cover fills the Harness conversation column and never
 * scrolls the page — Scene / Canvas / Inspector are fixed-flex tracks and each
 * panel scrolls internally.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import clsx from 'clsx'
import {
  IconChevronDownOutlineMedium,
  IconChevronLeftOutlineMedium,
  IconChevronRightOutlineMedium,
  IconDownloadOutlineMedium,
  Menu,
  IconListPenOutlineMedium,
  IconPauseOutlineMedium,
  IconPlayOutlineMedium,
  IconRefreshOutlineMedium,
  IconSparkleMedium,
  isBehindModal,
  modalSelector,
} from '@deepseek-ai/dsh-client-ui-primitives'

import { PLAYBACK_RATES, STEP_FRACTION } from './animation-clock.ts'
import { formatTimeIn, timeScaleOf } from './physics/time-format.ts'
import {
  ResponsiveInspector,
  ResponsiveInspectorToggle,
  useResponsiveInspector,
} from './ResponsiveInspector.tsx'
import { TimelineScrubber } from './TimelineScrubber.tsx'
import { AgentDrawer } from './AgentDrawer.tsx'
import { ExperimentGuidePanel } from './ExperimentGuidePanel.tsx'
import { ExperimentReportPanel } from './ExperimentReportPanel.tsx'
import { WorkspaceScenePanel } from './WorkspaceScenePanel.tsx'
import { WorkbenchFloatPanel, useWorkbenchSafeRect } from './WorkbenchFloatPanel.tsx'
import { layoutWorkbenchPanels, type WorkbenchPanelRequest } from './workbench-geometry.ts'
import sceneCss from './WorkbenchScene.module.css'
import { IconChatBubble, IconScene, IconVariable, IconVerified } from './icons/physics-icons.tsx'
import { Mascot } from './Mascot.tsx'
import { WorkbenchAction } from './WorkbenchAction.tsx'
import { useEventEffects } from './physics/event-effects.ts'
import { useFrameSource } from './physics/frame-source-react-compat.ts'
import type { FrameSource } from './physics/frame-source.ts'
import { PhysicsCanvas } from './physics/PhysicsCanvas.tsx'
import type { ComponentControlChannel, ComponentDragChannel } from './physics/renderer-registry.tsx'
import type { ObservableKey } from './physics/scene-visual-model.ts'
import type { ExperimentMeta } from './physics/experiment-summaries.ts'
import { exportTableCsv } from './physics/export-csv.ts'
import { workspaceCapabilities } from './physics/experiment-capabilities.ts'
import type { WorkspaceRuntime, WorkspaceSnapshot } from './physics/workspace-runtime.ts'
import type { SelfCheckAttemptInput } from './learning-record-store.ts'
import {
  DataPanelBody,
  InspectorTabs,
  QuantityField,
  SceneTreePanel,
  TimelineMarkers,
  type DataTab,
} from './workspace-parts.tsx'
import type { PhysicsosKey } from './locales.ts'
import { CircuitBuilderPanel, type BuilderEditing } from './physics/CircuitBuilderPanel.tsx'
import type { ComponentWiringChannel } from './physics/renderer-registry.tsx'
import {
  beginHistory,
  canRedo,
  canUndo,
  commit as commitHistory,
  redo as redoHistory,
  undo as undoHistory,
  type CircuitDraft,
  type DraftHistory,
  type TerminalRef,
} from './physics/circuit-builder.ts'
import { GlassSelect } from './GlassSelect.tsx'
import css from './LabWorkspace.module.css'
import type { CodeVisualizationState } from '@deepseek-ai/dsh-tool-physicsos/types'
import type { PhysicsScene } from '@physicsos/physics-scene'
import type { QuestionCodeOwnerStore } from './experiments/question-code-context.ts'
import { QuestionCodeCanvas } from './experiments/QuestionCodeCanvas.tsx'
import { QuestionCodeControls } from './experiments/QuestionCodeControls.tsx'
import codeCss from './SceneChatCard.module.css'
import { useExperimentSession } from './experiments/use-experiment-session.ts'
import { CommunityWorkspaceCanvas } from './experiments/CommunityWorkspaceCanvas.tsx'
import type { ExperimentSession } from './experiments/experiment-session.ts'
import { useExperimentRunPresentation, useExperimentRunTracking } from './experiments/experiment-run-tracking.ts'

type Translate = (key: PhysicsosKey) => string

/**
 * Engine preconditions the shell can name in the product language. Anything
 * outside this set falls back to the engine's own wording, so a new engine
 * condition degrades to a less polished message rather than to no message.
 */
const FAILURE_CONDITION_KEYS = [
  'single_voltage_source',
  'dc_components_only',
  'dc_solvable',
  'single_circuit',
  'scene_valid',
] as const

const failureMessage = (
  t: Translate,
  error: { condition?: string; message: string } | undefined,
): string => {
  if (error === undefined) return t('lab.dataStub')
  for (const key of FAILURE_CONDITION_KEYS) {
    if (error.condition === key) return t(`lab.condition.${key}`)
  }
  return error.message
}

export interface PhysicsWorkspaceProps {
  /** Exact template identity; approved packages replace only this experiment's canvas. */
  readonly experimentId?: string
  readonly questionCodeVisualization?: CodeVisualizationState
  readonly questionCodeScene?: PhysicsScene
  readonly questionCodeHasVerifiedSolution?: boolean
  readonly questionCodeOwner?: QuestionCodeOwnerStore
  readonly onSceneChange?: (scene: import('@physicsos/physics-scene').PhysicsScene) => void
  readonly runtime: WorkspaceRuntime
  readonly t: Translate
  /** Rendered in the toolbar's overflow area; the Lab passes its template menu. */
  readonly toolbarExtra?: React.ReactNode
  /**
   * Open the experiment chooser from the toolbar. When set, the scene title
   * becomes the switch control, so changing experiments never requires the
   * sidebar; the chooser keeps this scene resumable.
   */
  readonly onSwitchExperiment?: () => void
  /**
   * Dismiss the lab cover back to the conversation transcript. Optional because
   * the shell also mounts standalone (tests, embeds) outside a surface.
   */
  readonly onReturnToChat?: () => void
  /** Add the current scene to a workbench from the header without covering data. */
  readonly onAddToCanvas?: () => void
  /**
   * Write an AI 助教 自测 answer into the learning record. Optional because the
   * shell is also mounted standalone (tests, embeds) without a record store.
   */
  readonly recordAttempt?: (attempt: SelfCheckAttemptInput) => void
  /**
   * Free-build mode: the student is assembling the circuit, so the shell keeps
   * the drawing on screen while a circuit is still unsolvable and reports the
   * engine's reason inline. Replacing the canvas with an alert here would hide
   * the schematic being built at the moment it is most needed.
   */
  readonly buildMode?: boolean
  /**
   * Teaching metadata of the template that created this scene (要点 cards,
   * 实验指南 steps). Absent for free builds and problem scenes handed over
   * from Question Space — the summary tab then shows the empty stub.
   */
  readonly experimentMeta?: ExperimentMeta | undefined
}

/**
 * The one physics workspace.
 *
 * Rendering is decoupled per #123: the animation clock publishes every frame to
 * a {@link FrameSource} that only the canvas subscribes to, so per-frame updates
 * re-render the canvas alone. The React shell (toolbar, tree, inspector, data
 * panel, status) refreshes from a throttled summary, so a 60 fps playback never
 * re-renders the whole tree.
 */
export function PhysicsWorkspace({
  experimentId,
  questionCodeVisualization,
  questionCodeScene,
  questionCodeHasVerifiedSolution,
  questionCodeOwner,
  runtime,
  onSceneChange,
  t,
  toolbarExtra,
  onSwitchExperiment,
  onReturnToChat,
  onAddToCanvas,
  recordAttempt,
  buildMode,
  experimentMeta,
}: PhysicsWorkspaceProps) {
  const { session, snapshot, commit, frameSource } = useExperimentSession(runtime, onSceneChange)
  // Only catalog Lab workspaces, not question/candidate/Canvas renderers, attach the independent run source.
  useExperimentRunTracking(session, questionCodeVisualization === undefined && !buildMode ? experimentId : undefined)
  const coverRef = useRef<HTMLDivElement | null>(null)
  const [selected, setSelected] = useState('scene')
  /* Time-varying experiments show their graph beside the apparatus from the
     first frame. Static scenes keep the optional analysis panel folded. */
  const [dataOpen, setDataOpen] = useState(() => snapshot.charts.length > 0 && window.innerWidth >= 1000)
  const [dataTab, setDataTab] = useState<DataTab>(() =>
    snapshot.charts.length > 0 ? 'charts' : 'data',
  )
  /* Focus mode drops the side panels so the canvas owns the bench; every tool
     (playback, report, agent) stays in the toolbar. */
  const [focused, setFocused] = useState(false)
  const [agentOpen, setAgentOpen] = useState(false)
  /* The dock button unmounts while the drawer is open, so closing hands
     focus to the re-mounted button — same pattern as the inspector's. */
  const agentTriggerRef = useRef<HTMLButtonElement>(null)
  const closeAgent = useCallback(() => {
    setAgentOpen(false)
    queueMicrotask(() => { agentTriggerRef.current?.focus() })
  }, [])
  const [reportOpen, setReportOpen] = useState(false)
  const [guideOpen, setGuideOpen] = useState(false)
  const inspector = useResponsiveInspector()
  const sceneDrawer = useResponsiveInspector()
  /* Wide-layout panel folds: at track widths each side panel carries a
     chevron that drops its grid column; the toolbar toggle restores it. At
     drawer widths the flags stay inert — the drawer open state owns
     visibility there, and the same toggle clears a stale flag first. */
  const [sceneCollapsed, setSceneCollapsed] = useState(true)
  const [inspectorCollapsed, setInspectorCollapsed] = useState(false)
  const [inspectorDetailed, setInspectorDetailed] = useState(false)
  const allParameters = snapshot.inspector.flatMap(section => section.parameters ?? [])
  const forceMagnitudeParameters = allParameters.filter(parameter => parameter.id.startsWith('force-magnitude:'))
  const forceParameterGroups = forceMagnitudeParameters.flatMap(magnitude => {
    const forceId = magnitude.id.slice('force-magnitude:'.length)
    const angle = allParameters.find(parameter => parameter.id === `force-angle:${forceId}`)
    return angle === undefined ? [] : [[magnitude, angle] as const]
  })
  const forceQuickParameters = (experimentId === 'force-composition' || experimentId === 'concurrent-equilibrium')
    && forceParameterGroups.length >= 2 && forceParameterGroups.length === forceMagnitudeParameters.length
  const quickParameters = forceQuickParameters ? forceParameterGroups.flat() : [...allParameters].sort((left, right) => {
    const priority = (unit: string) => unit === 'T' ? 0 : unit === 'm/s' ? 1 : 2
    return priority(left.unit) - priority(right.unit)
  }).slice(0, 2)
  const [activePanel, setActivePanel] = useState(() => forceQuickParameters ? 'inspector' : 'data')
  useEffect(() => {
    if (!forceQuickParameters) return
    setActivePanel('inspector')
    setInspectorCollapsed(false)
    inspector.reveal()
  }, [forceQuickParameters, inspector.reveal])
  const [moreOpen, setMoreOpen] = useState(false)
  const safeRect = useWorkbenchSafeRect(coverRef, `${snapshot.domain}:${snapshot.title}:${snapshot.status}:${questionCodeVisualization !== undefined}:${snapshot.clock.total > 0}`)
  const inspectorHeight = inspectorDetailed || quickParameters.length === 0 ? 380
    : forceQuickParameters ? 280 + (forceParameterGroups.length - 2) * 56 : 210
  const panelRequests: WorkbenchPanelRequest[] = []
  if (!focused && dataOpen) panelRequests.push({ id: 'data', placement: 'top-right', width: 400, height: 310 })
  if (!focused && !sceneCollapsed) panelRequests.push({ id: 'scene', placement: 'top-left', width: 230, height: 300 })
  if (agentOpen) panelRequests.push({ id: 'agent', placement: 'bottom-right', width: 350, height: 430 })
  else if (!focused && !inspectorCollapsed) panelRequests.push({ id: 'inspector', placement: 'bottom-right', width: 310, height: inspectorHeight })
  const panelLayout = layoutWorkbenchPanels(safeRect, panelRequests, activePanel)
  const showPanel = (id: string) => panelLayout.panels[id]?.visible === true
  const panelKey = `${experimentId ?? snapshot.domain}:${snapshot.title}`
  const toggleInspector = () => {
    if (showPanel('inspector')) { setInspectorCollapsed(true); inspector.close(); return }
    setInspectorCollapsed(false)
    setAgentOpen(false)
    setActivePanel('inspector')
    inspector.reveal()
  }
  const toggleScene = () => {
    if (showPanel('scene')) { setSceneCollapsed(true); sceneDrawer.close(); return }
    setSceneCollapsed(false)
    setActivePanel('scene')
    sceneDrawer.reveal()
  }
  /* Hover highlight is transient chrome, so it is kept out of the runtime until
     it actually needs to reach the canvas. */
  const highlightRef = useRef<string | undefined>(undefined)

  const clock = snapshot.clock
  const running = clock.running
  /* What this frame can actually back, read off the frame rather than the
     template: a scene handed over from Question Space gets the same honest
     toolbar as its Lab twin. A frame with no run window (clock.total <= 0) has
     no timeline, no seek and no replay, so the transport is HIDDEN below rather
     than rendered dead — the whole point of the capability manifest. */
  const capabilities = workspaceCapabilities(snapshot)
  /* A finished run offers "replay", not a dead play button: the runtime
     rewinds to t = 0 on the next run press, and the shell says so. */
  const ended = clock.total > 0 && !running && clock.time >= clock.total
  /* One unit for the whole timeline, chosen from the run window, so the moving
     clock and its total stay comparable — `3.75 µs / 10.00 µs`, never `1e-5s`. */
  const clockScale = timeScaleOf(clock.total)

  const highlight = useCallback(
    (id: string | undefined) => {
      if (highlightRef.current === id) return
      highlightRef.current = id
      commit(runtime.setHighlight(id === undefined ? [] : [id]))
    },
    [runtime, commit],
  )

  const seek = useCallback(
    (time: number) => {
      commit(runtime.seek(time))
    },
    [runtime, commit],
  )

  /* A focused workspace owns playback keys, including inside its own modal.
     The single-workspace document/body fallback preserves standalone use. */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.altKey || event.metaKey) return
      const cover = coverRef.current
      if (cover === null || isBehindModal(cover)) return
      const target = event.target
      const foreground = [...document.querySelectorAll(modalSelector)].at(-1)
      if (foreground !== undefined && (!foreground.contains(cover) || !(target instanceof Node) || !cover.contains(target))) return
      if (target instanceof Node && !cover.contains(target)) {
        if (target !== document && target !== document.body && target !== document.documentElement) return
        if (document.querySelectorAll('[data-physicsos-surface="lab"], [data-private-question-code-workspace]').length !== 1) return
      }
      if (target instanceof Element) {
        if (target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="menu"]') !== null) return
        // Activation stays with its control; the playback button may still own directional stepping.
        if (target.closest('button, a, [role="button"]') !== null && (event.key === ' ' || event.key === 'Enter')) return
      }
      const failedRun = snapshot.status === 'failed'
      if (event.key === ' ') {
        event.preventDefault()
        if (!failedRun && clock.total > 0) session.setRunning(!running)
      } else if (event.key === 'ArrowRight') {
        event.preventDefault()
        if (!failedRun) commit(runtime.step(clock.total * STEP_FRACTION))
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault()
        if (!failedRun) commit(runtime.step(-clock.total * STEP_FRACTION))
      } else if (event.key === 'Home') {
        event.preventDefault()
        if (!failedRun) commit(runtime.seek(0))
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [runtime, session, commit, running, snapshot.status, clock.total])

  /* Schematic drag (circuit domain): the channel exists only when the runtime
     implements it. Preview frames ride the canvas channel only — a pointermove
     storm must not re-render the React shell; the drop commits through React
     like every other discrete edit. */
  const componentDrag = useMemo(
    () =>
      runtime.previewComponentPlacement === undefined ||
      runtime.commitComponentPlacement === undefined ||
      runtime.cancelComponentPlacement === undefined
        ? undefined
        : {
          preview: (componentId: string, at: { x: number; y: number }) => {
            frameSource.set(
              runtime.previewComponentPlacement?.(componentId, at) ?? runtime.getSnapshot(),
            )
          },
          commit: (componentId: string, at: { x: number; y: number }) => {
            const next = runtime.commitComponentPlacement?.(componentId, at)
            if (next !== undefined) commit(next)
          },
          cancel: () => {
            frameSource.set(runtime.cancelComponentPlacement?.() ?? runtime.getSnapshot())
          },
        },
    [runtime, frameSource, commit],
  )

  /* Bench controls (switch flip, rheostat knob): previews ride the canvas
     channel like the drag preview — a pointermove storm never re-renders the
     React shell; the release commits through React like any other edit. */
  const componentControl = useMemo<ComponentControlChannel | undefined>(
    () =>
      runtime.setSwitchState === undefined ||
      runtime.previewSliderPosition === undefined ||
      runtime.commitSliderPosition === undefined ||
      runtime.cancelSliderPosition === undefined
        ? undefined
        : {
          setSwitch: (componentId, state) => {
            const next = runtime.setSwitchState?.(componentId, state)
            if (next !== undefined) commit(next)
          },
          previewSlider: (componentId, position) => {
            frameSource.set(
              runtime.previewSliderPosition?.(componentId, position) ?? runtime.getSnapshot(),
            )
          },
          commitSlider: (componentId, position) => {
            const next = runtime.commitSliderPosition?.(componentId, position)
            if (next !== undefined) commit(next)
          },
          cancelSlider: () => {
            frameSource.set(runtime.cancelSliderPosition?.() ?? runtime.getSnapshot())
          },
        },
    [runtime, frameSource, commit],
  )

  /* The badge is lit from evidence, not from the status string: a runtime that
     says "verified" while reporting no passing check has verified nothing. The
     precise re-derivation of the level lives in the runtime gate
     (`runtimeStatusOf`); the shell only makes the coarse "at least one check
     passed" judgement its data supports. */
  const verifiedByEvidence =
    snapshot.status === 'verified' &&
    snapshot.verification.some(check => check.status === 'passed')
  const displayedStatus = verifiedByEvidence ? 'verified' : snapshot.status === 'failed' ? 'failed' : 'warning'
  const statusLabel = verifiedByEvidence
    ? t('lab.mechanics.verified')
    : snapshot.status === 'failed'
      ? t('lab.status.failed')
      : t('lab.status.warning')

  const failed = snapshot.status === 'failed'
  /* While building, an unsolvable circuit is a state on the way to a circuit,
     not a dead end: keep the canvas and say what the engine is missing. */
  const showSchematic = !failed || buildMode === true

  /* ------------------------------------------------ free-build bench state */
  /* Entering the bench reads the circuit back out of the live scene, so the
     panel shows what is actually on the canvas rather than an empty grid. */
  /* Entering the bench reads the circuit back out of the live scene, so the
     panel shows what is actually on the canvas rather than an empty grid. */
  useEffect(() => {
    if (buildMode !== true) {
      /* Leaving the bench keeps the assembled circuit; the frame only changes
         if a build was actually in progress, so a plain template mount does
         not spend a render on it. */
      if (runtime.circuitDraft?.() === undefined) return
      const left = runtime.leaveBuilder?.()
      if (left !== undefined) commit(left)
      setDraft(undefined)
      setHistory(undefined)
      return
    }
    /* The bench lives in the scene panel. On a narrow window that panel is a
       drawer, so a student who chose 自由搭建 would otherwise land on a canvas
       with no parts to place — open it for them. On a wide window the panel is
       a permanent track and this costs nothing (the backdrop only exists under
       the drawer breakpoint). */
    setSceneCollapsed(false)
    sceneDrawer.reveal()
    const frame = runtime.enterBuilder?.()
    if (frame === undefined) return
    commit(frame)
    const initial = runtime.circuitDraft?.()
    setDraft(initial)
    setHistory(initial === undefined ? undefined : beginHistory(initial))
  }, [buildMode, runtime, commit, sceneDrawer.reveal])

  const [draft, setDraft] = useState<CircuitDraft | undefined>(() => runtime.circuitDraft?.())
  /* Terminal awaiting its partner in the wiring gesture: a click-to-connect
     gesture is the accessible, touch-friendly twin of the drag. */
  const [pendingTerminal, setPendingTerminal] = useState<TerminalRef | undefined>(undefined)
  const [history, setHistory] = useState<DraftHistory | undefined>(() => {
    const initial = runtime.circuitDraft?.()
    return initial === undefined ? undefined : beginHistory(initial)
  })

  /** Adopt a frame the runtime produced, keeping the shell and panel in step. */
  const adoptFrame = useCallback(
    (next: WorkspaceSnapshot | undefined) => {
      if (next === undefined) return
      commit(next)
      setDraft(runtime.circuitDraft?.())
    },
    [commit, runtime],
  )

  /**
   * Wiring (build mode): a press on one terminal opens a wire, the next press
   * closes it. Only offered while assembling — reading a template keeps the
   * plain bench, where terminals are not interactive.
   */
  const componentWiring = useMemo<ComponentWiringChannel | undefined>(() => {
    if (buildMode !== true || runtime.applyDraftEdit === undefined) return undefined
    const complete = (ref: TerminalRef): void => {
      const next = runtime.completeWire?.(ref)
      setPendingTerminal(undefined)
      setDraft(runtime.circuitDraft?.())
      if (next !== undefined) {
        commit(next)
        const produced = runtime.circuitDraft?.()
        setHistory(current => current === undefined || produced === undefined ? current : commitHistory(current, produced))
      }
    }
    return {
      start: (ref) => {
        if (pendingTerminal === undefined) {
          runtime.beginWire?.(ref)
          setPendingTerminal(ref)
          return
        }
        if (
          pendingTerminal.componentId === ref.componentId &&
          pendingTerminal.terminalKey === ref.terminalKey
        ) {
          runtime.cancelWire?.()
          setPendingTerminal(undefined)
          return
        }
        complete(ref)
      },
      pending: pendingTerminal,
      cancel: () => { runtime.cancelWire?.(); setPendingTerminal(undefined) },
      complete,
    }
  }, [buildMode, runtime, pendingTerminal, commit])

  const builderEditing = useMemo<BuilderEditing>(
    () => ({
      apply: (edit) => {
        const next = runtime.applyDraftEdit?.(edit)
        if (next === undefined) return
        const produced = runtime.circuitDraft?.()
        setHistory((current) => {
          if (current === undefined || produced === undefined) return current
          return commitHistory(current, produced)
        })
        adoptFrame(next)
      },
      undo: () => {
        setHistory((current) => {
          if (current === undefined) return current
          const back = undoHistory(current)
          adoptFrame(runtime.applyDraftEdit?.(() => back.present))
          return back
        })
      },
      redo: () => {
        setHistory((current) => {
          if (current === undefined) return current
          const forward = redoHistory(current)
          adoptFrame(runtime.applyDraftEdit?.(() => forward.present))
          return forward
        })
      },
      canUndo: history !== undefined && canUndo(history),
      canRedo: history !== undefined && canRedo(history),
    }),
    [runtime, adoptFrame, history],
  )

  const observables = useMemo(() => collectObservables(snapshot), [snapshot])
  /* Scene descriptions double as engine notes ("真实电场 Runtime", English
     factory defaults); only a sentence written for the reader goes under the
     title. */
  const readerSubtitle = /[\u4e00-\u9fff]/.test(snapshot.subtitle) && !/\bRuntime\b/i.test(snapshot.subtitle)
    ? snapshot.subtitle
    : undefined

  /* The cover is absolutely positioned inside the host's scroll body, whose
     content (the home hero and recent list) is taller than the viewport. Any
     scroll of that body — a card click's scrollIntoView is enough — drags the
     whole lab up and clips the toolbar. While a lab is mounted the body has
     nothing visible to scroll to, so lock it and pin it to the top. */
  useEffect(() => {
    const cover = coverRef.current
    if (cover === null) return
    let node: HTMLElement | null = cover.parentElement
    /* The marker, not overflow state: a short conversation never overflows,
       so scrollHeight > clientHeight misses the body and the cover would
       stay shrink-to-fit instead of covering the column. */
    while (node !== null && !node.hasAttribute('data-conversation-scroll')) {
      node = node.parentElement
    }
    if (node === null) return
    const scroller = node
    const previousOverflow = scroller.style.overflowY
    scroller.scrollTop = 0
    scroller.style.overflowY = 'hidden'
    return () => {
      scroller.style.overflowY = previousOverflow
    }
  }, [])

  if (questionCodeVisualization !== undefined && questionCodeScene !== undefined) {
    const independent = questionCodeVisualization.status === 'ready' && questionCodeVisualization.rendererKind === 'independent'
    const title = independent ? questionCodeVisualization.title : questionCodeScene.metadata.title ?? snapshot.title
    return <div ref={coverRef}
      className={clsx(css.cover, codeCss.labCover, sceneCss.questionWorkspace)} data-private-question-code-workspace
      data-physicsos-surface="lab" data-physicsos-domain={snapshot.domain} data-physicsos-running={running ? 'true' : 'false'}
      data-scene-revision={snapshot.sceneRevision} data-verification-status={displayedStatus}>
      <div className={clsx(codeCss.labContent, sceneCss.questionContent)}>
        <header className={clsx(codeCss.labHeader, sceneCss.questionHeader)} data-workbench-chrome="top">
          <div className={codeCss.heading}>
            {onSwitchExperiment === undefined
              ? <span className={codeCss.badge}><IconScene size={14} />{t('lab.questionCode.trail')}</span>
              : <button type="button" className={codeCss.crumb} onClick={onSwitchExperiment}>
                <IconChevronLeftOutlineMedium size={13} />{t('lab.backToCenter')}
                <span className={codeCss.crumbTrail}>/ {t('lab.questionCode.trail')}</span>
              </button>}
            <h1 className={codeCss.title}>{title}</h1>
          </div>
          <div className={codeCss.labHeaderActions}>
            <button type="button" className={codeCss.open} aria-pressed={!inspectorCollapsed} onClick={() => {
              if (inspectorCollapsed) { setInspectorCollapsed(false); inspector.reveal(); return }
              if (inspector.open || (coverRef.current?.clientWidth ?? 0) >= 1080) { setInspectorCollapsed(true); inspector.close() }
              else inspector.reveal()
            }}>{t('lab.inspectorPanel')}</button>
          {onAddToCanvas === undefined ? null : <WorkbenchAction label={t('canvas.addToCanvas')} onClick={onAddToCanvas} />}
          {onReturnToChat === undefined ? null : <button type="button" className={codeCss.open} onClick={onReturnToChat}>
            <IconChatBubble size={14} />{t('lab.backToChat')}
          </button>}
          </div>
        </header>
        <div className={sceneCss.questionViewport} data-workbench-viewport><QuestionCodeCanvas presentation="workbench" visualization={questionCodeVisualization} scene={questionCodeScene} session={session}
          hasVerifiedSolution={questionCodeHasVerifiedSolution === true}
          {...(questionCodeOwner === undefined ? {} : { questionCodeOwner })} /></div>
        <div className={sceneCss.transportBand} data-workbench-chrome="bottom"><div className={clsx(codeCss.transport, sceneCss.questionTransport)} aria-label={t('lab.timeline')} data-running={running}>
          <button type="button" className={clsx(codeCss.control, codeCss.controlPrimary)} disabled={failed || clock.total <= 0}
            aria-label={ended ? t('lab.replay') : t('lab.playPause')} aria-pressed={running}
            onClick={() => { session.setRunning(!running) }}>
            {running ? <IconPauseOutlineMedium size={14} /> : <IconPlayOutlineMedium size={14} />}
          </button>
          <button type="button" className={codeCss.control} disabled={failed} aria-label={t('lab.stepBack')}
            onClick={() => { commit(runtime.step(-clock.total * STEP_FRACTION)) }}><IconChevronLeftOutlineMedium size={14} /></button>
          <button type="button" className={codeCss.control} disabled={failed} aria-label={t('lab.step')}
            onClick={() => { commit(runtime.step(clock.total * STEP_FRACTION)) }}><IconChevronRightOutlineMedium size={14} /></button>
          <button type="button" className={codeCss.control} disabled={failed} aria-label={t('lab.reset')}
            onClick={() => { commit(runtime.seek(0)) }}><IconRefreshOutlineMedium size={14} /></button>
          <LiveClock source={frameSource} scale={clockScale} {...(codeCss.clock === undefined ? {} : { className: codeCss.clock })} />
          <div className={codeCss.trackWrap}><TimelineScrubber label={t('lab.timeline')} min={0} max={clock.total} value={clock.time}
            valueText={`${formatTimeIn(clock.time, clockScale)} / ${formatTimeIn(clock.total, clockScale)}`} onChange={seek} /></div>
          <span className={codeCss.clockEnd}>{formatTimeIn(clock.total, clockScale)}</span>
          <GlassSelect className={codeCss.rate} ariaLabel={t('lab.rate')} value={String(clock.rate)} disabled={failed || clock.total <= 0}
            options={PLAYBACK_RATES.map(rate => ({ value: String(rate), label: `${rate}×` }))}
            onChange={(value) => { commit(runtime.setRate(Number(value))) }} />
        </div></div>
        {inspectorCollapsed ? null : <WorkbenchFloatPanel id={inspector.id} title={t('lab.inspectorPanel')} closeLabel={t('lab.closeInspector')} onClose={() => { setInspectorCollapsed(true); inspector.close() }} placement="bottom-right" width={320} height={350} expanded={inspector.open}>
          <QuestionCodeControls session={session} snapshot={snapshot} />
        </WorkbenchFloatPanel>}
        {questionCodeVisualization.status === 'ready' && !independent ? <p className={clsx(codeCss.labHint, sceneCss.questionHint)}>
          返回原学习对话，点击“升级为独立实验”，即可为这道题生成完整的新画面。
        </p> : null}
      </div>
    </div>
  }

  return (
    <div
      ref={coverRef}
      className={clsx(css.cover, sceneCss.workspace)}
      data-physicsos-surface="lab"
      data-physicsos-domain={snapshot.domain}
      data-physicsos-running={running ? 'true' : 'false'}
      data-scene-revision={snapshot.sceneRevision}
      data-verification-status={displayedStatus}
      data-physicsos-timeline={capabilities.timeline ? 'true' : 'false'}
      data-scene-collapsed={sceneCollapsed ? 'true' : undefined}
      data-inspector-collapsed={inspectorCollapsed ? 'true' : undefined}
      data-agent-open={agentOpen ? 'true' : undefined}
      data-scene-drawer-open={sceneDrawer.open ? 'true' : undefined}
      data-inspector-drawer-open={inspector.open ? 'true' : undefined}
    >
      <header className={clsx(css.toolbar, sceneCss.toolbar)} data-workbench-chrome="top">
        <div className={clsx(css.sceneIdentity, sceneCss.sceneIdentity)}>
          {onSwitchExperiment === undefined ? null : (
            <button type="button" className={clsx(css.crumb, sceneCss.crumb)} onClick={onSwitchExperiment}>
              <IconChevronLeftOutlineMedium size={13} />
              {t('lab.backToCenter')}
              <span className={css.crumbTrail}>/ {t(`lab.template.group.${snapshot.domain}`)}</span>
            </button>
          )}
          {/* The scene name is the switch affordance; the chevron button carries
              the keyboard/AT path because a heading may not live inside a button. */}
          <h1
            className={clsx(css.title, sceneCss.title, onSwitchExperiment !== undefined && css.titleClickable)}
            onClick={onSwitchExperiment}
          >
            {snapshot.title}
          </h1>
          {onSwitchExperiment === undefined ? null : (
            <button
              type="button"
              className={css.titleSwitch}
              title={t('lab.toolbar.switch')}
              aria-label={t('lab.toolbar.switch')}
              onClick={onSwitchExperiment}
            >
              <IconChevronDownOutlineMedium size={13} />
            </button>
          )}
          {readerSubtitle === undefined ? null : (
            <span className={clsx(css.saveState, sceneCss.subtitle)} title={readerSubtitle}>{readerSubtitle}</span>
          )}
        </div>
        <div className={clsx(css.toolGroup, sceneCss.toolGroup)}>
          <button type="button" className={clsx(css.tool, sceneCss.tool)} aria-pressed={showPanel('data')} onClick={() => {
            if (showPanel('data')) { setDataOpen(false); return }
            setDataTab('charts'); setDataOpen(true); setActivePanel('data')
          }}>
            <IconListPenOutlineMedium size={14} />{t('lab.tab.charts')}
          </button>
          {snapshot.branch === undefined ? null : (
            <span className={css.branchBadge} data-physicsos-branch="experimental">
              <IconVariable size={12} />
              {t('lab.branch.experimental')}
              {snapshot.branch.originQuestionTitle === undefined ? null : (
                <span className={css.branchOrigin}>
                  {t('lab.branch.from')}
                  {snapshot.branch.originQuestionTitle}
                </span>
              )}
              {snapshot.branch.canRestore && runtime.restoreOrigin !== undefined ? (
                <button
                  type="button"
                  className={css.branchRestore}
                  onClick={() => {
                    const next = runtime.restoreOrigin?.()
                    if (next !== undefined) commit(next)
                  }}
                >
                  {t('lab.branch.restore')}
                </button>
              ) : null}
            </span>
          )}
          <span
            className={clsx(css.verifiedState, failed && css.verifiedStateFailed)}
            data-status={displayedStatus}
          >
            <IconVerified size={13} />
            {statusLabel}
          </span>
          {/* Playback lives once, on the timeline under the bench; a second
              run/pause group up here only competed with it. */}
          {toolbarExtra}
          <Menu open={moreOpen} portal autoFocus side="bottom" align="end" onClose={() => { setMoreOpen(false) }}
            anchor={<button type="button" className={clsx(css.tool, sceneCss.tool)} aria-label={t('lab.more')}
              aria-expanded={moreOpen} onClick={() => { setMoreOpen(value => !value) }}>{t('lab.more')}<IconChevronDownOutlineMedium size={13} /></button>}
            items={[
              ...(onAddToCanvas === undefined ? [] : [{ id: 'add', label: t('canvas.addToCanvas') }]),
              ...(experimentMeta === undefined ? [] : [{ id: 'guide', label: t('lab.guide') }]),
              { id: 'report', label: t('lab.report.open'), disabled: failed },
              { id: 'focus', label: t(focused ? 'lab.focus.exit' : 'lab.focus.enter') },
              ...(onReturnToChat === undefined ? [] : [{ id: 'chat', label: t('lab.backToChat') }]),
            ]}
            onSelect={id => {
              setMoreOpen(false)
              if (id === 'add') onAddToCanvas?.()
              if (id === 'guide') setGuideOpen(true)
              if (id === 'report') setReportOpen(true)
              if (id === 'focus') setFocused(value => !value)
              if (id === 'chat') onReturnToChat?.()
            }} />
          {focused ? null : (
            <>
              <button
                ref={sceneDrawer.triggerRef}
                data-workbench-scene-toggle
                type="button"
                className={clsx(css.tool, css.sceneToggle, showPanel('scene') && css.toolActive)}
                aria-controls={sceneDrawer.id}
                aria-expanded={showPanel('scene')}
                onClick={toggleScene}
              >
                <IconScene size={14} />
                {t('lab.scene.toggle')}
              </button>
              <ResponsiveInspectorToggle
                controller={{
                  ...inspector,
                  open: showPanel('inspector'),
                  toggle: toggleInspector,
                }}
                label={t('lab.inspectorPanel')}
              />
            </>
          )}
          <button
              ref={agentTriggerRef}
              type="button"
              className={css.agentDock}
              aria-pressed={showPanel('agent')}
              onClick={() => {
                if (showPanel('agent')) { closeAgent(); return }
                setActivePanel('agent')
                setAgentOpen(true)
              }}
            >
              <Mascot pose="think" variant="avatar" size={26} className={css.agentDockMascot} />
              <IconSparkleMedium size={12} className={css.agentDockSpark} />
              {t('lab.agent')}
            </button>
        </div>
      </header>

      {reportOpen ? (
        <ExperimentReportPanel
          snapshot={snapshot}
          t={t}
          onClose={() => {
            setReportOpen(false)
          }}
        />
      ) : null}

      {guideOpen && experimentMeta !== undefined ? (
        <ExperimentGuidePanel
          meta={experimentMeta}
          title={snapshot.title}
          t={t}
          onClose={() => {
            setGuideOpen(false)
          }}
        />
      ) : null}

      {failed && !showSchematic ? (
        <div className={css.emptyRuntime} role="alert">
          <strong>
            {snapshot.error?.code === 'UNSUPPORTED_MODEL'
              ? t('lab.status.unsupported')
              : t('lab.mechanics.runtimeFailed')}
          </strong>
          <span>{snapshot.error?.message ?? t('lab.dataStub')}</span>
          {snapshot.error?.recognized === undefined ||
          snapshot.error.recognized.length === 0 ? null : (
              <dl className={css.recognizedList}>
                {snapshot.error.recognized.map(row => (
                  <div key={row.label}>
                    <dt>{row.label}</dt>
                    <dd>{row.value}</dd>
                  </div>
                ))}
              </dl>
            )}
        </div>
      ) : (
        <div className={clsx(css.body, sceneCss.body, focused && css.bodyFocused)}>
          {focused || sceneCollapsed ? null : (
            <WorkspaceScenePanel
              controller={sceneDrawer}
              label={t('lab.scene')}
              closeLabel={t('lab.scene.close')}
              collapseLabel={t('lab.scene.collapse')}
              onCollapse={() => { setSceneCollapsed(true) }}
              layout={panelLayout.panels.scene} storageKey={`${panelKey}:scene`} onActivate={() => { setActivePanel('scene') }}
            >
              {buildMode === true && draft !== undefined && runtime.applyDraftEdit !== undefined ? (
                <CircuitBuilderPanel
                  t={t}
                  draft={draft}
                  editing={builderEditing}
                  pendingTerminal={pendingTerminal}
                  solvable={snapshot.status !== 'failed'}
                />
              ) : (
                <SceneTreePanel
                  nodes={snapshot.tree}
                  visible={observables}
                  selected={selected}
                  onSelect={setSelected}
                  onToggle={(observable: ObservableKey, next: boolean) => {
                    commit(runtime.setObservable(observable, next))
                  }}
                  onHover={(id) => {
                    highlight(id ?? undefined)
                  }}
                />
              )}
            </WorkspaceScenePanel>
          )}

          <div className={clsx(css.stage, sceneCss.stage)}>
            {failed && buildMode === true ? (
              <p className={clsx(css.buildDiagnostic, sceneCss.buildDiagnostic)} role="status" data-build-diagnostic="true">
                {failureMessage(t, snapshot.error)}
              </p>
            ) : null}
            <section
              /* Remount on an experiment switch so the canvas fade runs once
                 per scene — parameter edits keep the same scene and do not
                 re-trigger it. */
              key={`${snapshot.domain}:${snapshot.title}`}
              className={clsx(css.canvas, sceneCss.canvas)}
              data-workbench-viewport
              aria-label={t('lab.canvas')}
            >
              {/* The canvas is the renderer: it subscribes to the frame source
                  directly, so animation frames re-render only this subtree (#123). */}
              {experimentId === undefined ? <CanvasFrame
                session={session}
                source={frameSource}
                ariaLabel={snapshot.ariaLabel}
                onSeekTime={seek}
                {...(componentDrag === undefined ? {} : { componentDrag })}
                {...(componentControl === undefined ? {} : { componentControl })}
                {...(componentWiring === undefined ? {} : { componentWiring })}
              /> : <CommunityWorkspaceCanvas experimentId={experimentId} session={session}
                fallback={<CanvasFrame session={session} source={frameSource} ariaLabel={snapshot.ariaLabel} onSeekTime={seek}
                  {...(componentDrag === undefined ? {} : { componentDrag })}
                  {...(componentControl === undefined ? {} : { componentControl })}
                  {...(componentWiring === undefined ? {} : { componentWiring })} />} />}
            </section>

            {/* The timeline row is only real where a run window exists. Hiding
                it (rather than disabling its buttons) is the honest default for
                an experiment whose model has no time dimension. */}
            {capabilities.timeline ? (
              <div className={sceneCss.transportBand} data-workbench-chrome="bottom"><div className={clsx(css.timeline, sceneCss.timeline)} aria-label={t('lab.timeline')}>
                <button
                  type="button"
                  className={clsx(css.transport, css.transportPrimary)}
                  aria-label={ended ? t('lab.replay') : t('lab.playPause')}
                  aria-pressed={running}
                  disabled={failed}
                  onClick={() => {
                    session.setRunning(!running)
                  }}
                >
                  {running ? (
                    <IconPauseOutlineMedium size={14} />
                  ) : ended ? (
                    <IconRefreshOutlineMedium size={14} />
                  ) : (
                    <IconPlayOutlineMedium size={14} />
                  )}
                </button>
                <button
                  type="button"
                  className={css.transport}
                  aria-label={t('lab.stepBack')}
                  onClick={() => {
                    commit(runtime.step(-clock.total * STEP_FRACTION))
                  }}
                >
                  <IconChevronLeftOutlineMedium size={13} />
                </button>
                <button
                  type="button"
                  className={css.transport}
                  aria-label={t('lab.step')}
                  onClick={() => {
                    commit(runtime.step(clock.total * STEP_FRACTION))
                  }}
                >
                  <IconChevronRightOutlineMedium size={13} />
                </button>
                <button
                  type="button"
                  className={css.transport}
                  aria-label={t('lab.reset')}
                  disabled={failed}
                  onClick={() => {
                    commit(runtime.seek(0))
                  }}
                >
                  <IconRefreshOutlineMedium size={13} />
                </button>
                <LiveClock source={frameSource} scale={clockScale} />
                <div className={css.trackWrap}>
                  <TimelineScrubber
                    label={t('lab.timeline')}
                    min={0}
                    max={clock.total}
                    value={clock.time}
                    valueText={`${formatTimeIn(clock.time, clockScale)} / ${formatTimeIn(clock.total, clockScale)}`}
                    onChange={seek}
                  />
                  <TimelineMarkers events={snapshot.events} total={clock.total} onSeek={seek} />
                </div>
                <span className={clsx(css.clock, css.clockEnd, sceneCss.clockEnd)}>
                  {formatTimeIn(clock.total, clockScale)}
                </span>
                <GlassSelect
                  className={css.rate}
                  ariaLabel={t('lab.rate')}
                  testId="playback-rate"
                  value={String(clock.rate)}
                  options={PLAYBACK_RATES.map(rate => ({ value: String(rate), label: `${rate}x` }))}
                  onChange={(next) => {
                    commit(runtime.setRate(Number(next)))
                  }}
                />
              </div></div>
            ) : null}

            {dataOpen && !focused ? <WorkbenchFloatPanel title={t('lab.tab.charts')} closeLabel={t('lab.collapse')}
              collapseLabel={t('lab.collapse')} onClose={() => { setDataOpen(false) }} placement="top-right" width={400} height={310}
              expanded={dataOpen} desktopDefault={false} layout={panelLayout.panels.data} storageKey={`${panelKey}:data`} onActivate={() => { setActivePanel('data') }}>
              <section className={sceneCss.floatData}>
                <div className={clsx(css.dataHead, sceneCss.dataHead)}>
                  {(
                    [
                      ['summary', t('lab.tab.summary')],
                      ['data', t('lab.tab.data')],
                      ['charts', t('lab.tab.charts')],
                      ['derivation', t('lab.tab.derivation')],
                      ['events', t('lab.tab.events')],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      className={clsx(
                        css.tab, sceneCss.tab,
                        dataTab === id && css.tabActive,
                        dataTab === id && sceneCss.tabActive,
                      )}
                      onClick={() => {
                        setDataTab(id)
                        setDataOpen(true)
                      }}
                    >
                      {label}
                    </button>
                  ))}
                  <span className={css.dataSpacer} />
                  {dataTab === 'data' && snapshot.table.rows.length > 0 ? (
                    <button
                      type="button"
                      className={css.tab}
                      onClick={() => {
                        exportTableCsv(snapshot.title, snapshot.table)
                      }}
                    >
                      <IconDownloadOutlineMedium size={12} />
                      {t('lab.exportCsv')}
                    </button>
                  ) : null}

                </div>
                <div className={clsx(css.dataBody, sceneCss.dataBody)}>
                  <DataPanelBody
                    tab={dataTab}
                    table={snapshot.table}
                    charts={snapshot.charts}
                    derivation={snapshot.derivation}
                    events={snapshot.events}
                    clock={clock}
                    emptyLabel={t('lab.dataStub')}
                    {...(experimentMeta === undefined ? {} : { experimentMeta })}
                    summaryLabels={{
                      coreModel: t('lab.summary.coreModel'),
                      parameters: t('lab.summary.parameters'),
                      feedback: t('lab.summary.feedback'),
                      errors: t('lab.summary.errors'),
                      textbook: t('lab.summary.textbook'),
                    }}
                    onSeek={seek}
                  />
                </div>
              </section>
            </WorkbenchFloatPanel> : null}
          </div>

          {agentOpen ? (
            <WorkbenchFloatPanel role="complementary" title={t('lab.agent')} closeLabel={t('lab.collapse')} onClose={closeAgent}
              placement="bottom-right" width={350} height={430} expanded desktopDefault={false}
              layout={panelLayout.panels.agent} storageKey={`${panelKey}:agent`} onActivate={() => { setActivePanel('agent') }}>
              <AgentDrawer embedded
                snapshot={snapshot}
                runtime={runtime}
                onSnapshot={commit}
                t={t}
                {...(recordAttempt === undefined ? {} : { recordAttempt })}
              /></WorkbenchFloatPanel>
          ) : focused || inspectorCollapsed ? null : (
            <ResponsiveInspector
              controller={inspector}
              label={t(inspectorDetailed || quickParameters.length === 0 ? 'lab.inspectorPanel' : 'lab.quickParameters')}
              height={inspectorHeight}
              layout={panelLayout.panels.inspector} storageKey={`${panelKey}:inspector`} onActivate={() => { setActivePanel('inspector') }}
              closeLabel={t('lab.closeInspector')}
              collapseLabel={t('lab.inspector.collapse')}
              onCollapse={() => { setInspectorCollapsed(true) }}
            >
              {inspectorDetailed || quickParameters.length === 0 ? <InspectorTabs
                sections={snapshot.inspector}
                checks={snapshot.verification}
                note={t('lab.derivedNote')}
                emptyLabel={t('lab.dataStub')}
                label={t('lab.inspectorPanel')}
                labels={{
                  properties: t('lab.inspectorTab.properties'),
                  readings: t('lab.inspectorTab.readings'),
                  checks: t('lab.inspectorTab.checks'),
                }}
                onEdit={(id, value) => {
                  commit(runtime.editParameter(id, value))
                }}
                onChoice={(id, value) => {
                  commit(runtime.setChoice(id, value))
                }}
                onHighlight={highlight}
              /> : forceQuickParameters ? <div className={sceneCss.forceQuickParameters} data-force-quick-parameters>
                {forceParameterGroups.map(([magnitude, angle], index) => <div className={sceneCss.forceQuickParameterPair} key={magnitude.id} data-force-pair={index + 1}>
                  {[magnitude, angle].map(parameter => <QuantityField key={parameter.id} parameter={parameter}
                    onCommit={value => { commit(runtime.editParameter(parameter.id, value)) }} onFocusChange={highlight} />)}
                </div>)}
              </div> : <div className={sceneCss.quickParameters}>{quickParameters.map(parameter => <QuantityField key={parameter.id}
                parameter={parameter}
                onCommit={(value) => { commit(runtime.editParameter(parameter.id, value)) }}
                onFocusChange={highlight} />)}</div>}
              {quickParameters.length > 0 ? <button type="button" className={sceneCss.moreParameters} onClick={() => { setActivePanel('inspector'); setInspectorDetailed(value => !value) }}>
                {t(inspectorDetailed ? 'lab.fewerParameters' : 'lab.moreParameters')}
              </button> : null}
            </ResponsiveInspector>
          )}
        </div>
      )}

    </div>
  )
}

/** Observable visibility, read off the frame the runtime already reported. */
const collectObservables = (
  snapshot: WorkspaceSnapshot,
): Readonly<Partial<Record<ObservableKey, boolean>>> => snapshot.view.visible

/**
 * The renderer's independent update loop (#123).
 *
 * Subscribes to the frame source, so every animation frame re-renders ONLY this
 * canvas subtree: the surrounding React shell (toolbar, tree, inspector, panels)
 * stays on the throttled summary. Event bursts are derived here from the live
 * frame, so a collision is still seen the exact frame it happens.
 */
/* The timeline's current-time label reads the same per-frame source the
   canvas HUD does, so the two clocks can never disagree — the summary clock
   the rest of the shell uses is throttled to 250 ms and would lag the
   canvas by up to a quarter second while running. Only this tiny span
   subscribes; the scrubber keeps the summary clock so a drag is never
   fighting per-frame writes. */
function LiveClock({
  source,
  scale,
  className = css.clock,
}: {
  source: FrameSource<WorkspaceSnapshot>
  scale: ReturnType<typeof timeScaleOf>
  className?: string
}) {
  const frame = useFrameSource(source)
  return <span className={className}>{formatTimeIn(frame.clock.time, scale)}</span>
}

function CanvasFrame({
  session,
  source,
  ariaLabel,
  onSeekTime,
  componentDrag,
  componentControl,
  componentWiring,
}: {
  session: ExperimentSession
  source: FrameSource<WorkspaceSnapshot>
  ariaLabel: string
  onSeekTime: (time: number) => void
  componentDrag?: ComponentDragChannel
  componentControl?: ComponentControlChannel
  componentWiring?: ComponentWiringChannel
}) {
  useExperimentRunPresentation(session)
  const frame = useFrameSource(source)
  const effects = useEventEffects(frame.clock, frame.events, frame.view)
  return (
    <PhysicsCanvas
      view={frame.view}
      ariaLabel={ariaLabel}
      trajectoryTimes={frame.trajectoryTimes}
      {...(frame.sampleReadout === undefined ? {} : { sampleReadout: frame.sampleReadout })}
      onSeekTime={onSeekTime}
      {...(componentDrag === undefined ? {} : { componentDrag })}
      {...(componentControl === undefined ? {} : { componentControl })}
      {...(componentWiring === undefined ? {} : { componentWiring })}
      effects={effects}
      clockTime={frame.clock.time}
    />
  )
}
