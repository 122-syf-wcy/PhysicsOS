/**
 * PhysicsOS conversation-surface overlay.
 *
 * This file is only a DISPATCHER. It picks a {@link WorkspaceRuntime} for the
 * scene's domain and hands it to the single {@link PhysicsWorkspace} shell; the
 * shell and the canvas are shared by every domain. Registering a new domain means
 * adding a runtime adapter and a renderer — never another workspace page.
 */

import { lazy, Suspense, useEffect, useMemo } from 'react'
import type { AddCanvasExperiment } from './canvas/types.ts'
import type { InjectFace, PropsLocale, PropsRuntime } from '../view-props.ts'
import type { SnapshotStore } from './runtime-compat.ts'
import { opticalBenchOf, type PhysicsScene } from '@physicsos/physics-scene'
import { LoadingState } from './LoadingState.tsx'
import pageCss from './experiments/ExperimentPage.module.css'

import type { AdminApi } from './auth-api.ts'
import type { NoticeApi } from './notice-api.ts'
import type { ModelPoolApi } from './model-pool-api.ts'
import type { GenerationChannelApi } from './generation-channel-api.ts'
import type { VisualMaterialApi } from './visual-material-api.ts'
import type { PhysicsosAdminNotice } from './PhysicsosAdminToast.tsx'
import type { AuthState } from './auth-store.ts'
import type { UsageApi } from './usage-api.ts'
import type { ActivityApi } from './activity-api.ts'
import type { PaperApi } from './paper-api.ts'
import type { ObservabilityApi } from './observability-api.ts'
import type { QuestionCodeOwnerStore } from './experiments/question-code-context.ts'
import { questionCodeVisualizationOf } from './experiments/question-code-api.ts'
import type { LearningRecordState, SelfCheckAttemptInput } from './learning-record-store.ts'
import { domainOfScene, type SupportedSceneDomain } from './physics/domain-of-scene.ts'
import { FREE_BUILD_SCENE_ID, draftToScene, starterDraft } from './physics/circuit-builder.ts'
import { experimentMetaOf } from './physics/experiment-summaries.ts'
import { artTemplateIdOfSceneId } from './physics/experiment-artwork.tsx'
import type { WorkspaceRuntime } from './physics/workspace-runtime.ts'
import type {
  PhysicsSceneRef,
  PhysicsSurfaceState,
  PhysicsSurfaceId,
  RecentExperimentsState,
} from './surface-store.ts'
import { buildWorkspaceRuntime } from './physics/build-workspace-runtime.ts'
export { buildWorkspaceRuntime } from './physics/build-workspace-runtime.ts'
import { useExperimentEdition } from './experiments/experiment-edition.ts'
import { loadGemini3DModule } from './optional-modules.ts'
import css from './LabWorkspace.module.css'

const AdminWorkspace = lazy(async () => ({ default: (await import('./AdminWorkspace.tsx')).AdminWorkspace }))
const PaperWorkspace = lazy(async () => ({ default: (await import('./PaperWorkspace.tsx')).PaperWorkspace }))
const UsageWorkspace = lazy(async () => ({ default: (await import('./UsageWorkspace.tsx')).UsageWorkspace }))
const NoticeBoard = lazy(async () => ({ default: (await import('./NoticeBoard.tsx')).NoticeBoard }))
const ContributeWorkspace = lazy(async () => ({ default: (await import('./ContributeWorkspace.tsx')).ContributeWorkspace }))
const LabEmptyState = lazy(async () => ({ default: (await import('./LabEmptyState.tsx')).LabEmptyState }))
const PhysicsWorkspace = lazy(async () => ({ default: (await import('./PhysicsWorkspace.tsx')).PhysicsWorkspace }))
const ConvexLensPage = lazy(async () => ({ default: (await import('./experiments/ConvexLensPage.tsx')).ConvexLensPage }))
const GeminiStudioWorkspace = lazy(async () => ({ default: (await loadGemini3DModule()).GeminiStudioWorkspace }))

/** Registration-side face for {@link PhysicsSurface}. */
export interface PhysicsSurfaceInjected {
  questionCodeOwner?: QuestionCodeOwnerStore
  hooks: {
    physicsSurface: SnapshotStore<PhysicsSurfaceState>
    learningRecord: SnapshotStore<LearningRecordState>
    /** Persisted recent scenes; the picker's 继续上次实验 card reads them. */
    recentExperiments: SnapshotStore<RecentExperimentsState>
    /** Session principal — the admin surface reads the role from it. */
    auth: SnapshotStore<AuthState>
  }
  /** 出卷专区 REST client — absent only in stripped test compositions. */
  paperApi?: PaperApi
  /** `/physicsos/admin` client — absent in stripped test compositions. */
  adminApi?: AdminApi
  /** SUPER_ADMIN-only runtime and retrieval diagnostics. */
  observabilityApi?: ObservabilityApi
  usageApi?: UsageApi
  activityApi?: ActivityApi
  /** `/physicsos/notice` client — absent in stripped test compositions. */
  noticeApi?: NoticeApi
  /** `/physicsos/model-pool` client — absent in stripped test compositions. */
  modelPoolApi?: ModelPoolApi
  generationChannelApi?: GenerationChannelApi
  visualMaterialApi?: VisualMaterialApi
  adminLanguage?: Pick<SnapshotStore<'zh' | 'en'>, 'getSnapshot' | 'subscribe'>
  onAdminNotify?: (notice: PhysicsosAdminNotice) => void
  openSurface?: (id: PhysicsSurfaceId, sceneRef?: PhysicsSceneRef) => void
  newCanvas?: (title: string) => Promise<string>
  requestSceneInCanvas?: (sceneRef: PhysicsSceneRef) => void
  requestCanvasSource?: (input: AddCanvasExperiment) => void
  /** Open the Lab assembling a circuit from scratch (实验中心 → 自由搭建). */
  updateScene?: (scene: PhysicsScene) => void
  openBuilder?: (sceneRef: PhysicsSceneRef) => void
  /** Open the experiment chooser while keeping the active scene resumable. */
  openExperimentPicker?: () => void
  /** Write a self-check answer (Lab 自测 tab or a golden question's card) into
      the learning record. */
  recordAttempt?: (attempt: SelfCheckAttemptInput) => void
  /**
   * Send a golden question's stem to the current session's tutor as one queued
   * prompt, then return to the conversation so the solve card streams in.
   * Powers the experiment chooser's inline question practice.
   */
  practiceQuestion?: (
    questionId: string,
  ) => Promise<{ ok: true } | { ok: false; error: string }>
}

/** Slot props for the conversation surface overlay. */
export type PhysicsSurfaceProps =
  Pick<PropsRuntime<'main'>, 'useSessions' | 'useWorkspaces'> &
  PropsLocale<'physicsos'> &
  InjectFace<PhysicsSurfaceInjected>

export function PhysicsSurface(props: PhysicsSurfaceProps) {
  return <Suspense fallback={<LoadingState compact />}><PhysicsSurfaceBody {...props} /></Suspense>
}

function PhysicsSurfaceBody({
  usePhysicsSurface,
  useLearningRecord,
  useRecentExperiments,
  t,
  openSurface,
  openBuilder,
  updateScene,
  openExperimentPicker,
  newCanvas,
  requestSceneInCanvas,
  requestCanvasSource,
  recordAttempt,
  practiceQuestion,
  useSessions,
  useWorkspaces,
  paperApi,
  adminApi,
  observabilityApi,
  usageApi,
  activityApi,
  noticeApi,
  modelPoolApi,
  generationChannelApi,
  visualMaterialApi,
  adminLanguage,
  onAdminNotify,
  useAuth,
  questionCodeOwner,
}: PhysicsSurfaceProps) {
  const principal = useAuth(state => state.user)
  const [experimentEdition] = useExperimentEdition()
  const paperReads = useMemo(() => paperApi === undefined ? undefined : {
    listSources: paperApi.listSources,
    listAnnotations: paperApi.listAnnotations,
  }, [paperApi])
  const surfaceState = usePhysicsSurface(snapshot => snapshot)
  const surface = surfaceState.surface
  const scene = surfaceState.sceneRef?.scene

  /* The chooser replaces the workspace when there is no scene yet — reaching
     the Lab with no scene lands on the experiment picker rather than
     auto-loading the magnetic demo — and when the student explicitly asked to
     pick/switch (the `experimentPicker` flag), in which case the active scene
     stays resumable from inside the chooser. */
  const choosing =
    surface === 'lab' &&
    (surfaceState.sceneRef === undefined || surfaceState.experimentPicker === true)

  /* A domain is decided from the scene itself, so a scene handed over from a
     solved question opens in the matching runtime without the caller saying so. */
  const domain: SupportedSceneDomain | 'unsupported' =
    scene === undefined ? 'magnetic' : domainOfScene(scene)

  /* Only an explicit scene handover replaces the runtime. Discrete write-backs
     update the saved revision while the same runtime and its clock stay alive. */
  const runtimeKey =
    surface !== 'lab' || scene === undefined ? 'lab-empty' : String(surfaceState.sceneGeneration ?? `${domain}:${String(scene.id)}:${scene.revision}`)
  const runtime = useMemo<WorkspaceRuntime | null>(
    () => surface !== 'lab' || scene === undefined ? null : buildWorkspaceRuntime(domain, scene, surfaceState.sceneRef?.originScene),
    /* Persisting an edit and opening the picker must not recreate this runtime. */
    [runtimeKey],
  )
  useEffect(() => () => { runtime?.dispose?.() }, [runtime])

  if (surface === 'home' || surface === 'canvas' || surface === 'whiteboard' || surface === 'courseware') return null
  /* 出卷专区 is a teacher workflow over the host REST surface, not a lab
     scene: it renders without the physics runtime and covers the composer. */
  if (surface === 'paper') {
    /* `useAuth` goes in so the surface can refuse itself to a student rather
       than mounting a studio whose every button would 403. The host refuses
       them anyway — this is about not offering a room they cannot use. */
    return paperApi === undefined
      ? null
      : (
        <PaperWorkspace
          api={paperApi}
          t={t}
          useAuth={useAuth}
          useSessions={useSessions}
          useWorkspaces={useWorkspaces}
          {...(openSurface === undefined ? {} : { openSurface })}
        />
      )
  }
  if (surface === 'contribute') return <ContributeWorkspace t={t} />
  /* 管理后台 is role-gated twice: the sidebar only offers the entry to
     SCHOOL_ADMIN/SUPER_ADMIN and the host re-checks every admin call, so a
     missing role or api simply renders nothing actionable. */
  if (surface === 'notice') {
    if (noticeApi === undefined) return null
    return (
      <NoticeBoard
        api={noticeApi}
        context="/notice"
        t={t}
      />
    )
  }
  if (surface === 'admin') {
    if (adminApi === undefined) return null
    /* `useAuth` is a required prop — the old `useAuth === undefined` branch
       was unreachable, which the compiler flagged as a dead condition. */
    return (
      <AdminWorkspace
        api={adminApi}
        {...(observabilityApi === undefined ? {} : { observabilityApi })}
        {...(usageApi === undefined ? {} : { usageApi })}
        {...(activityApi === undefined ? {} : { activityApi })}
        {...(paperApi === undefined ? {} : { paperApi })}
        {...(noticeApi === undefined ? {} : { noticeApi })}
        {...(modelPoolApi === undefined ? {} : { modelPoolApi })}
        {...(generationChannelApi === undefined ? {} : { generationChannelApi })}
        {...(visualMaterialApi === undefined ? {} : { visualMaterialApi })}
        {...(adminLanguage === undefined ? {} : { languageStore: adminLanguage })}
        {...(onAdminNotify === undefined ? {} : { onNotify: onAdminNotify })}
        useAuth={useAuth}
        t={t}
      />
    )
  }
  if (surface === 'record') {
    return usageApi === undefined ? null : <UsageWorkspace key={`${principal?.schoolId}:${principal?.id}`} api={usageApi} t={t} />
  }
  if (choosing) {
    /* A resumable scene means the chooser was opened OVER a running experiment
       (toolbar 切换实验 / sidebar 新建), so it offers a way back. */
    const resumable = surfaceState.sceneRef
    return (
      <LabEmptyState
        {...(surfaceState.routeNotice === undefined ? {} : { routeNotice: surfaceState.routeNotice })}
        t={t}
        openSurface={openSurface ?? (() => {})}
        useRecentExperiments={useRecentExperiments}
        useLearningRecord={useLearningRecord}
        {...(practiceQuestion === undefined ? {} : { practiceQuestion })}
        {...(paperReads === undefined ? {} : { paperApi: paperReads })}
        {...(newCanvas === undefined ? {} : { onNewCanvas: () => { void newCanvas(t('canvas.untitled')).catch(() => undefined) } })}
        {...(requestSceneInCanvas === undefined ? {} : { onAddScene: requestSceneInCanvas })}
        {...(requestCanvasSource === undefined ? {} : { onAddTemplate: (template, ref) => {
          requestCanvasSource({ scene: ref.scene, ...(ref.originScene === undefined ? {} : { originScene: ref.originScene }), templateId: template.id,
            title: t(template.label), source: { kind: 'template', id: template.id, title: t(template.label) } })
        } })}
        {...(resumable === undefined
          ? {}
          : {
            resume: {
              title: resumable.scene.metadata.title ?? resumable.sceneId,
              /* Subject colour + template artwork for the continue card. */
              domain: domainOfScene(resumable.scene),
              sceneId: resumable.sceneId,
              onResume: () => {
                openSurface?.('lab')
              },
            },
          })}
        {...(openBuilder === undefined
          ? {}
          : {
            onFreeBuild: () => {
              openBuilder(freeBuildRef())
            },
          })}
      />
    )
  }

  if (runtime === null) {
    return (
      <div className={css.cover} data-physicsos-surface="lab" data-physicsos-domain="unsupported">
        <div className={css.emptyRuntime} role="alert">
          <strong>这个复合场景尚未接入实验室</strong>
          <span>当前实验室支持独立的力学、匀强电场与匀强磁场模型。</span>
        </div>
      </div>
    )
  }

  /* Teaching metadata (要点 cards, 实验指南) resolves through the stamped
     scene id — free builds and question hand-overs match no template and
     simply get no summary. */
  const sceneId = surfaceState.sceneRef?.sceneId
  const templateId = surfaceState.sceneRef?.canvasTemplateId ?? (sceneId === undefined ? undefined : artTemplateIdOfSceneId(sceneId))
  const experimentMeta = templateId === undefined ? undefined : experimentMetaOf(templateId)

  const bench = scene === undefined ? undefined : opticalBenchOf(scene)
  const element = bench?.elements[0]
  const questionCodeVisualization = questionCodeVisualizationOf(scene)
  const questionCodeScene = surfaceState.sceneRef?.originScene ?? scene
  const useGeminiEdition =
    experimentEdition === 'gemini-v2' &&
    questionCodeVisualization === undefined &&
    surfaceState.buildMode !== true
  const Workspace = useGeminiEdition
    ? GeminiStudioWorkspace
    : questionCodeVisualization === undefined && domain === 'optics' && bench?.elements.length === 1 && element?.type === 'thin_lens' && element.focalLength.value > 0
      ? ConvexLensPage
      : PhysicsWorkspace
  const addToCanvas = requestSceneInCanvas === undefined || surfaceState.sceneRef === undefined ? undefined : () => {
    const current = runtime.getScene?.() ?? surfaceState.sceneRef!.scene
    const ref: PhysicsSceneRef = { ...surfaceState.sceneRef!, scene: current,
      ...(surfaceState.buildMode === true ? { buildMode: true } : {}) }
    if (requestCanvasSource !== undefined && templateId !== undefined && questionCodeVisualization === undefined) {
      requestCanvasSource({ scene: current, ...(ref.originScene === undefined ? {} : { originScene: ref.originScene }), templateId,
        title: current.metadata.title ?? ref.sceneId, source: ref.canvasSource ?? { kind: 'template', id: templateId, title: current.metadata.title ?? ref.sceneId },
        ...(ref.canvasTemplateRelease === undefined ? {} : { templateRelease: ref.canvasTemplateRelease }),
        ...(current.metadata.experimentRelease === undefined ? {} : { rendererRelease: current.metadata.experimentRelease }),
        buildMode: surfaceState.buildMode === true ? 'construct' : 'inspect' })
    } else requestSceneInCanvas(ref)
  }
  return (<>
    {surfaceState.routeNotice ?
      <div role="status" className={pageCss.routeNotice}>{surfaceState.routeNotice}</div> : null}
    <Workspace
      key={runtimeKey}
      runtime={runtime}
      {...(addToCanvas === undefined ? {} : { onAddToCanvas: addToCanvas })}
      {...(questionCodeOwner === undefined ? {} : { questionCodeOwner })}
      {...(questionCodeVisualization === undefined || questionCodeScene === undefined
        ? {} : { questionCodeVisualization, questionCodeScene, questionCodeHasVerifiedSolution: surfaceState.sceneRef?.hasVerifiedSolution === true })}
      {...(templateId === undefined ? {} : { experimentId: templateId })}
      {...(updateScene === undefined ? {} : { onSceneChange: updateScene })}
      t={t}
      {...(surfaceState.buildMode === true ? { buildMode: true } : {})}
      {...(openExperimentPicker === undefined ? {} : { onSwitchExperiment: openExperimentPicker })}
      {...(openSurface === undefined
        ? {}
        : {
          /* The cover slot returns null on 'home', so the transcript shows
             through — the lab scene stays resumable from 最近空间. */
          onReturnToChat: () => {
            openSurface('home')
          },
        })}
      {...(recordAttempt === undefined ? {} : { recordAttempt })}
      {...(experimentMeta === undefined ? {} : { experimentMeta })}
    />
  </>)
}

/**
 * The Lab handover for a free build: a real, solvable starter circuit.
 *
 * Opening on an empty grid would greet a student with a circuit that has no
 * solution before they have done anything, so the bench starts as the smallest
 * loop that reads — one they can immediately change, take apart and rebuild.
 */
const freeBuildRef = (): PhysicsSceneRef => ({
  sceneId: FREE_BUILD_SCENE_ID,
  scene: draftToScene(starterDraft(), { sceneId: FREE_BUILD_SCENE_ID }),
})
