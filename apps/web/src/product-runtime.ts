import { createAuthApi, createAdminApi } from '@product/auth-api.ts'
import { anySignal, timeoutSignal } from '@product/utils/abort-signal.ts'
import { createAuthController, namespacedStorage, readStoredAuthUser } from '@product/auth-store.ts'
import { createLearningApi } from '@product/learning-api.ts'
import { createLearningRecordController } from '@product/learning-record-store.ts'
import { createUsageApi } from '@product/usage-api.ts'
import { createActivityApi } from '@product/activity-api.ts'
import { createNoticeApi } from '@product/notice-api.ts'
import { createPaperApi } from '@product/paper-api.ts'
import { createModelPoolApi } from '@product/model-pool-api.ts'
import { createObservabilityApi } from '@product/observability-api.ts'
import { createGenerationChannelApi } from '@product/generation-channel-api.ts'
import { createVisualMaterialApi } from '@product/visual-material-api.ts'
import { createPhysicsSurfaceController } from '@product/surface-store.ts'
import { createCanvasApi } from '@product/canvas/api.ts'
import { createCanvasPersistence } from '@product/canvas/persistence.ts'
import { createCanvasController } from '@product/canvas/controller.ts'
import { createQuestionCodeOwnerStore } from '@product/experiments/question-code-context.ts'
import { requestDirectRegeneration } from '@product/question-code-regenerate.ts'
import { createWhiteboardController } from '@product/whiteboard/controller.ts'
import { createWhiteboardHttpApi, createIndexedDbWhiteboardCache } from '@product/whiteboard/persistence.ts'
import { createCoursewareController } from '@product/courseware/controller.ts'
import { createCoursewareHttpApi } from '@product/courseware/api.ts'
import { createIndexedDbCoursewareCache } from '@product/courseware/persistence.ts'
import { installExperimentRunTracking } from '@product/experiments/experiment-run-tracking.ts'
import { startUsageTelemetry } from '@product/usage-telemetry.ts'
import { startActivityTelemetry } from '@product/activity-telemetry.ts'
import { mountPhysicsOSChrome } from '@product/chrome.ts'
import { readStoredProfile, persistProfile, type PhysicsProfileState } from '@product/profile-store.ts'
import type { PhysicsProfileId } from '@product/profiles.ts'
import type { ProductAttachment } from '@physicsos/product-contracts'
import type { PhysicsSurfaceId, PhysicsSceneRef } from '@product/surface-store.ts'
import type { SelfCheckAttemptInput } from '@product/learning-record-store.ts'
import type { SessionSummary, SessionId } from '@product/runtime-compat.ts'
import type { ProjectStateBridge } from '@product/StudyProjects.tsx'
import { createPythonLearningApi, createProjectsApi, type ContextItemInput, type ContextScope, type MemoryMode, type Project } from './api/python-learning.ts'
import { PythonSessionModel } from './agent/python-model.ts'
import { Cell } from './kernel/observable.ts'
import { installNavigation } from './navigation.ts'
import { request } from './api/http.ts'
import { parsePhysicsScene } from '@physicsos/physics-scene'
import { withQuestionCodeVisualization } from '@product/experiments/question-code-api.ts'
import { zh, en, type PhysicsosKey } from '@product/locales.ts'

export interface ProductNotice { readonly id: number; readonly message: string; readonly danger?: boolean }
export interface ProductCapability { readonly enabled: boolean; readonly readable: boolean; readonly ready: boolean; readonly error?: string }

/** Explicit product assembly. No plugin registry, generic service locator or generated Remote graph. */
export function createProductRuntime() {
  const disposers: (() => void | Promise<void>)[] = []
  const authApi = createAuthApi(), auth = createAuthController(authApi, localStorage)
  const account = () => { const state = auth.store.getSnapshot(); return state.status === 'authed' ? state.user : undefined }
  const owner = () => { const user = account(); return user ? { schoolId: user.schoolId, username: user.username } : undefined }
  const accountKey = () => { const user = account(); return user ? JSON.stringify([user.schoolId, user.id]) : undefined }
  const namespace = () => { const user = account(); return user ? `${encodeURIComponent(user.schoolId)}|${encodeURIComponent(user.id)}` : undefined }
  const notices = new Cell<ProductNotice | undefined>(undefined)
  let noticeId = 0
  const notify = (message: string, danger = false): void => { notices.set({ id: ++noticeId, message, danger }) }
  const report = (reason: unknown): void => { notify(reason instanceof Error ? reason.message : String(reason), true) }
  const language = new Cell<'zh' | 'en'>(localStorage.getItem('physicsos.language') === 'en' ? 'en' : 'zh')
  document.title = 'PhysicsOS'
  const t = (key: PhysicsosKey, params?: Record<string, unknown>): string => {
    let text: string = (language.getSnapshot() === 'en' ? en : zh)[key] ?? zh[key] ?? key
    if (params) for (const [name, value] of Object.entries(params)) text = text.replaceAll(`{${name}}`, String(value))
    return text
  }
  const learningApi = createLearningApi({ owner }), usageApi = createUsageApi({ owner }), activityApi = createActivityApi({ owner })
  const capability = new Cell<ProductCapability>({ enabled: false, readable: false, ready: false })
  const projectChanges = new Cell(0)
  const mutate = learningApi.mutateProjectState
  learningApi.mutateProjectState = async (...args) => { const result = await mutate(...args); projectChanges.set(projectChanges.getSnapshot() + 1); return result }
  const surface = createPhysicsSurfaceController(auth.userStorage, learningApi, undefined, {
    account: () => {
      const user = account(), hint = readStoredAuthUser(localStorage)
      return user && hint?.id === user.id && hint.schoolId === user.schoolId ? { key: accountKey()!, storage: namespacedStorage(localStorage, user.id) } : undefined
    },
    recentLifecycleEnabled: () => capability.getSnapshot().enabled,
    recentLifecycleReadable: () => capability.getSnapshot().readable,
    recentLifecycleReady: () => capability.getSnapshot().ready,
  })
  const learning = createLearningRecordController(auth.userStorage, learningApi)
  const canvasApi = createCanvasApi(), canvas = createCanvasController({ api: canvasApi, persistence: createCanvasPersistence(), getAccount: account,
    createRuntime: async options => (await import('@physicsos/product-ui/experiments')).createWorkbenchInstanceRuntime(options), window, document })
  const whiteboard = createWhiteboardController({ api: createWhiteboardHttpApi({ owner }), cache: createIndexedDbWhiteboardCache(), getNamespace: namespace })
  let tab: string
  try { tab = sessionStorage.getItem('physicsos-courseware-tab') ?? crypto.randomUUID(); sessionStorage.setItem('physicsos-courseware-tab', tab) } catch { tab = crypto.randomUUID() }
  const courseware = createCoursewareController({ api: createCoursewareHttpApi({ owner }), cache: createIndexedDbCoursewareCache(tab), getNamespace: namespace,
    getAccountKey: () => { const user = account(); return user ? `${user.schoolId}:${user.username}` : undefined } })
  const canAuthorVisualizations = () => ['TEACHER', 'SCHOOL_ADMIN', 'SUPER_ADMIN'].includes(account()?.role ?? '')
  const agent = new PythonSessionModel(createPythonLearningApi(), undefined, canAuthorVisualizations)
  const profile = new Cell<PhysicsProfileState>({ current: readStoredProfile(auth.userStorage), busy: false, error: null })
  const selectedProject = new Cell<string | undefined>(undefined)
  const draftModel = new Cell<string | undefined>(undefined)
  const projectsApi = createProjectsApi()
  const projects = new Cell<readonly Project[]>([])
  const projectStatus = new Cell<{ loading: boolean; error?: string }>({ loading: false })
  const questionOwner = createQuestionCodeOwnerStore()
  const projectState: ProjectStateBridge = {
    api: learningApi, enabled: () => capability.getSnapshot().enabled, readable: () => capability.getSnapshot().readable,
    ready: () => capability.getSnapshot().ready, accountKey,
    subscribe(listener) { const a = auth.store.subscribe(listener), b = capability.subscribe(listener), c = projectChanges.subscribe(listener); return () => { a(); b(); c() } },
  }
  const sessions = new Cell<{ ids: SessionId[]; byId: Record<string, SessionSummary>; phase: string; projectionsBySession: Record<string, unknown> }>({ ids: [], byId: {}, phase: 'loading', projectionsBySession: {} })
  const workspaces = new Cell({ items: [] as { workspaceId: string; title: string; path: string; sessionIds: string[] }[], archivedSessionIds: [] as string[], pinnedSessionIds: [] as string[], state: 'idle' as 'idle' | 'loading' | 'error', phase: 'ready', error: null as null | { code: string; message: string; details: Record<string, unknown> } })
  const observedScenes = new Map<string, { seq: number; running: boolean; timeline: number }>()
  const projectCatalog = (): void => {
    const state = agent.getSnapshot()
    const byId: Record<string, SessionSummary> = {}
    for (const item of state.sessions) byId[item.id] = { id: item.id as SessionId, displayTitle: item.title, title: item.title,
      running: item.status === 'running', retainedBy: item.id === state.selected ? { mainView: 1 } : {},
      blank: state.views[item.id] ? state.views[item.id]!.session.messages.length === 0 : false, updatedAt: Date.parse(item.updatedAt),
      projectionValues: item.mode ? { agentPreset: item.mode } : {} }
    sessions.set({ ids: state.sessions.map(item => item.id as SessionId), byId, phase: state.loading ? 'loading' : state.error ? 'error' : 'ready', projectionsBySession: {} })
    const status = projectStatus.getSnapshot()
    workspaces.set({ items: projects.getSnapshot().map(project => ({ workspaceId: project.id, title: project.title, path: `physicsos-project://${encodeURIComponent(project.id)}`,
      sessionIds: state.sessions.filter(item => item.workspaceId === project.id).map(item => item.id) })), archivedSessionIds: state.sessions.filter(item => item.archived).map(item => item.id), pinnedSessionIds: [],
      state: status.loading ? 'loading' : status.error ? 'error' : 'idle', phase: status.loading ? 'loading' : status.error ? 'error' : 'ready', error: status.error ? { code: 'PROJECTS_UNAVAILABLE', message: status.error, details: {} } : null })
    questionOwner.set(account() ? state.selected as SessionId | undefined : undefined)
    const selected = state.selected, view = selected ? state.views[selected] : undefined
    if (selected && view && account()) {
      const previous = observedScenes.get(selected), card = view.cards.at(-1)
      const timeline = view.session.timelineRevision
      const newProjection = timeline > 0 && previous?.timeline !== timeline
      if (card && !view.timelineSyncing && !newProjection) {
        const parsed = parsePhysicsScene(card.data.scene)
        if (parsed.ok) {
          const scene = card.data.visualization ? withQuestionCodeVisualization(parsed.value, card.data.visualization) : parsed.value
          const ref: PhysicsSceneRef = { sceneId: card.data.sceneId, scene, hasVerifiedSolution: card.data.solve?.verification?.status === 'passed' }
          if (!previous || previous.seq !== card.seq) surface.openTransient(surface.store.getSnapshot().surface, ref)
          if (previous?.running && view.session.status !== 'running') surface.remember(ref)
        }
      }
      if (!view.timelineSyncing) observedScenes.set(selected, { seq: card?.seq ?? 0, running: view.session.status === 'running', timeline })
    }
  }
  disposers.push(agent.subscribe(projectCatalog), projects.subscribe(projectCatalog), projectStatus.subscribe(projectCatalog))
  let generation = 0, disposed = false
  let started: Promise<void> | undefined
  let closing: Promise<void> | undefined
  let capabilityRequest: AbortController | undefined
  const refreshProjects = async (): Promise<void> => {
    const key = accountKey(), current = generation
    if (!key) return
    projectStatus.set({ loading: true })
    try { const values = await projectsApi.list(); if (current === generation && key === accountKey()) projects.set(values) }
    catch (reason) { if (current === generation) projectStatus.set({ loading: false, error: reason instanceof Error ? reason.message : String(reason) }) }
    finally { if (current === generation && !projectStatus.getSnapshot().error) projectStatus.set({ loading: false }) }
  }
  const refreshCapabilities = async (): Promise<void> => {
    const key = accountKey(), user = account(), current = generation
    capabilityRequest?.abort()
    if (!key || !user) { capability.set({ ready: false, enabled: false, readable: false }); return }
    const activeRequest = new AbortController()
    capabilityRequest = activeRequest
    try {
      const value = await request<{ schemaVersion: number; lifecycleBridge: boolean; teachingToolsMode: string; productStateEnabled?: boolean }>('/physicsos/learning/capabilities', {
        signal: anySignal([activeRequest.signal, timeoutSignal(15_000)]), headers: { 'x-physicsos-canvas-owner': encodeURIComponent(JSON.stringify({ schoolId: user.schoolId, username: user.username })) },
      })
      if (current !== generation || key !== accountKey()) return
      if (value.schemaVersion !== 1 || value.lifecycleBridge !== true) throw new Error('个人资料状态接口不兼容，请联系管理员。')
      capability.set({ ready: true, readable: ['bridge', 'enabled'].includes(value.teachingToolsMode), enabled: value.teachingToolsMode === 'enabled' && value.productStateEnabled === true })
      surface.refreshAccount(); await surface.sync()
    } catch (reason) {
      if (current === generation && capabilityRequest === activeRequest && !activeRequest.signal.aborted) capability.set({ ready: false, enabled: false, readable: false, error: reason instanceof Error ? reason.message : String(reason) })
    }
  }
  const navigation = installNavigation(surface, window, id => agent.open(id), message => notify(message, true), () => agent.getSnapshot().selected, () => { agent.select(undefined) })
  disposers.push(() => navigation.dispose())
  const openSession = async (id: string): Promise<void> => { navigation.session(id); await agent.open(id) }
  const openSurface = (id: PhysicsSurfaceId, scene?: PhysicsSceneRef): void => {
    if (id === 'lab' && scene === undefined) surface.openExperimentPicker()
    else surface.open(id, scene)
  }
  const showBlankConversation = (project: string | undefined): void => {
    selectedProject.set(project)
    agent.select(undefined)
    surface.open('home')
  }
  const startConversation = (): void => {
    const state = agent.getSnapshot(), current = state.sessions.find(item => item.id === state.selected)
    showBlankConversation(current ? current.workspaceId ?? undefined : selectedProject.getSnapshot())
  }
  const selectWorkspace = async (id: string): Promise<void> => {
    if (!account() || !projects.getSnapshot().some(project => project.id === id)) throw new Error('项目不存在。')
    showBlankConversation(id)
  }
  const createConversation = async (workspaceId?: string, canSelect?: () => boolean): Promise<string> => {
    const project = workspaceId ?? selectedProject.getSnapshot(), model = draftModel.getSnapshot()
    const principal = generation, hash = window.location.hash, source = surface.store.getSnapshot().surface
    const value = await agent.create({ mode: profile.getSnapshot().current, ...(project ? { workspaceId: project } : {}), ...(model ? { model } : {}) },
      () => !disposed && generation === principal && source === surface.store.getSnapshot().surface && hash === window.location.hash && (canSelect?.() ?? true))
    if (disposed || principal !== generation || agent.getSnapshot().selected !== value.id) throw new Error('账号或对话已经切换。')
    navigation.session(value.id)
    return value.id
  }
  const forkSession = async (sourceSessionId: string): Promise<void> => {
    const forked = await agent.fork(sourceSessionId)
    navigation.session(forked.id)
  }
  const regenerateQuestionCode = async (sceneId: string): Promise<{ ok: true } | { ok: false; error: string }> => {
    const selected = agent.getSnapshot().selected, key = accountKey()
    if (!selected || !key) return { ok: false, error: '请先登录并打开本题的学习会话。' }
    try {
      const card = agent.getSnapshot().views[selected]?.cards.find(item => item.data.sceneId === sceneId)
      if (card) {
        await agent.api.regenerateScene(selected, sceneId, card.data.revision)
        return { ok: true }
      }
      const result = await requestDirectRegeneration(selected, sceneId)
      if (result) return result
      if (accountKey() !== key || agent.getSnapshot().selected !== selected) return { ok: false, error: '账号或学习会话已切换，请回到本题后重试。' }
      await agent.send(`请为当前学习会话中已保存的物理场景 ${JSON.stringify(sceneId)} 生成或重新生成本题代码实验，保留场景修订、题目理解、解题步骤和物理验证。`)
      return { ok: true }
    } catch (reason) { return { ok: false, error: reason instanceof Error ? reason.message : String(reason) } }
  }
  const recordAttempt = (attempt: SelfCheckAttemptInput): void => {
    learning.record(attempt)
    for (const knowledgeId of attempt.knowledge) void authApi.reportLearning({ knowledgeId, correct: attempt.correct }).catch(() => {})
  }
  let lastAccount: string | undefined
  let activity: ReturnType<typeof startActivityTelemetry> | undefined
  const synchronize = (): void => {
    const key = accountKey()
    const principal = key ? JSON.stringify([key, account()?.role]) : undefined
    if (principal === lastAccount) return
    lastAccount = principal; ++generation; capabilityRequest?.abort(); capability.set({ enabled: false, readable: false, ready: false })
    projects.set([]); selectedProject.set(undefined); draftModel.set(undefined); notices.set(undefined); observedScenes.clear(); activity?.dispose(); activity = undefined
    whiteboard.resetNamespace(); courseware.resetNamespace(); surface.refreshAccount()
    void canvas.refreshAccount().catch(report)
    void agent.setAccount(principal)
    if (!key) return
    const current = generation
    void refreshProjects(); void refreshCapabilities()
    void activityApi.capabilities().then(value => {
      if (disposed || current !== generation || value.collectionEnabled !== true || value.mode !== 'enabled') return
      activity = startActivityTelemetry(auth, { enabled: true }); activity.appDisplayed()
    }).catch(() => {})
    void learning.sync().catch(report)
  }
  disposers.push(auth.store.subscribe(synchronize))
  const retry = (): void => { if (account()) { void refreshProjects(); void refreshCapabilities(); void learning.sync().catch(report); void canvas.refreshAccount().catch(report) } }
  const beforeUnload = (event: BeforeUnloadEvent): void => {
    const state = courseware.getSnapshot()
    if (state.pendingOperationCount || state.unsafeDraftCount) { event.preventDefault(); event.returnValue = '' }
  }
  const visibility = (): void => { if (document.visibilityState === 'hidden') void courseware.flush().catch(courseware.reportError) }
  window.addEventListener('online', retry); window.addEventListener('beforeunload', beforeUnload); document.addEventListener('visibilitychange', visibility)
  disposers.push(() => { window.removeEventListener('online', retry); window.removeEventListener('beforeunload', beforeUnload); document.removeEventListener('visibilitychange', visibility) })
  const stopSurface = surface.store.subscribe(() => { if (surface.store.getSnapshot().surface !== 'courseware') courseware.close() })
  disposers.push(stopSurface)
  const canvasReady = new Cell(false)
  let canvasEntry: import('@product/canvas/callbacks.ts').CanvasEntryCallbacks | undefined
  const requireCanvas = async (): Promise<import('@product/canvas/callbacks.ts').CanvasEntryCallbacks> => {
    if (!canvasEntry) { const module = await import('./views/canvas-bridge.tsx'); canvasEntry = module.createCanvasBridge(runtime); disposers.push(() => module.disposeCanvasBridge(runtime)); canvasReady.set(true) }
    return canvasEntry
  }
  const requestSceneInCanvas = (ref: PhysicsSceneRef): void => { void requireCanvas().then(entry => entry.requestSceneInCanvas(ref)).catch(report) }
  const requestCanvasSource = (input: import('@product/canvas/types.ts').AddCanvasExperiment): void => { void requireCanvas().then(entry => entry.requestCanvasSource(input)).catch(report) }
  const runtime = {
    auth, authApi, language, t, notices, notify, report, capability, learning, learningApi, usageApi, activityApi, surface, canvas, canvasApi, whiteboard, courseware,
    agent, sessions, workspaces, projects, projectStatus, projectState, questionOwner, canvasReady, profile, selectedProject, draftModel,
    adminApi: createAdminApi(), paperApi: createPaperApi(), noticeApi: createNoticeApi(), modelPoolApi: createModelPoolApi(),
    observabilityApi: createObservabilityApi(), generationChannelApi: createGenerationChannelApi(), visualMaterialApi: createVisualMaterialApi(),
    account, accountKey, openSurface, openSession, startConversation, createConversation, selectWorkspace, forkSession, recordAttempt, regenerateQuestionCode, requestSceneInCanvas, requestCanvasSource, requireCanvas,
    visualization: navigation.visualization, inspectVisualization: navigation.inspectVisualization, closeVisualization: navigation.closeVisualization,
    refreshProjects, refreshCapabilities,
    async sendMessage(
      content: string,
      attachments: readonly ProductAttachment[] = [],
      interrupt = false,
      contextOptions?: {
        readonly contextScope?: ContextScope
        readonly memoryMode?: MemoryMode
        readonly contextWindowTokens?: number
        readonly contextModelId?: string
        readonly contextItems?: readonly ContextItemInput[]
        readonly autonomyMode?: 'auto' | 'plan' | 'turbo' | 'fast'
        readonly reasoningEffort?: 'low' | 'medium' | 'high' | 'extra_high'
        readonly slashCommand?: string
        readonly activeSkillIds?: readonly string[]
        readonly projectId?: string
        readonly examSourceEventId?: string
      },
    ): Promise<void> {
      if (!accountKey()) throw new Error('请先登录。')
      const principal = generation
      const projectId = contextOptions?.examSourceEventId ? undefined : contextOptions?.projectId ?? selectedProject.getSnapshot()
      if (contextOptions?.examSourceEventId && !agent.getSnapshot().selected) throw new Error('题源已不在当前对话中。')
      const sessionId = agent.getSnapshot().selected ?? await createConversation(projectId)
      if (principal !== generation || agent.getSnapshot().selected !== sessionId) throw new Error('账号或对话已经切换。')
      await agent.send(content, attachments, interrupt, {
        ...contextOptions,
        ...(projectId ? { projectId } : {}),
      })
    },
    async openExperimentById(experimentId: string): Promise<void> {
      const { experimentCatalog } = await import('@product/optional-modules.ts').then(m => m.loadWorkspaceModule())
      const ref = experimentCatalog.create(experimentId)
      if (ref) surface.open('lab', ref)
      else surface.openExperimentPicker()
    },
    async selectPhysicsProfile(id: PhysicsProfileId): Promise<void> {
      const previous = profile.getSnapshot(), key = accountKey()
      profile.set({ ...previous, busy: true, error: null })
      try {
        const selected = agent.getSnapshot().selected
        if (selected) await agent.update(selected, { mode: id })
        if (key !== accountKey()) return
        const persistenceError = persistProfile(id, auth.userStorage)
        profile.set({ current: id, busy: false, error: persistenceError })
      } catch (reason) { if (key === accountKey()) profile.set({ ...previous, busy: false, error: reason instanceof Error ? reason.message : String(reason) }); throw reason }
    },
    async selectModel(id: string) {
      if (agent.getSnapshot().selected) await agent.selectModel(id)
      else draftModel.set(id)
    },
    async createProject(title: string) { const project = await projectsApi.create(title); await refreshProjects(); return { id: project.id, name: project.title } },
    async renameProject(id: string, title: string) { await projectsApi.rename(id, title); await refreshProjects() },
    async practiceQuestion(questionId: string): Promise<{ ok: true } | { ok: false; error: string }> {
      const key = accountKey()
      if (!key) return { ok: false, error: '请先登录。' }
      try {
        const { GOLDEN_QUESTIONS } = await import('@physicsos/question-core/golden-questions')
        if (key !== accountKey()) return { ok: false, error: '账号已经切换。' }
        const question = GOLDEN_QUESTIONS.find(item => item.id === questionId)
        if (!question) return { ok: false, error: '题库中找不到这道题。' }
        await runtime.sendMessage(`这是学生要练习的题目：\n\n${question.text}\n\n请用物理求解工具验证并展示场景、推导和验证结果，questionId 为 ${JSON.stringify(questionId)}。`)
        return { ok: true }
      } catch (reason) { return { ok: false, error: reason instanceof Error ? reason.message : String(reason) } }
    },
    async newCanvas(title = t('canvas.untitled')) { const id = await canvas.create(title); surface.openCanvas(id); return id },
    setLanguage(next: 'zh' | 'en') { language.set(next); localStorage.setItem('physicsos.language', next); document.documentElement.lang = next === 'zh' ? 'zh-CN' : 'en' },
    start(): Promise<void> {
      if (disposed) return Promise.reject(new Error('Product runtime is closed.'))
      started ??= (async () => {
        disposers.push(mountPhysicsOSChrome())
        await auth.boot(); if (disposed) return
        synchronize()
        disposers.push(installExperimentRunTracking(auth.store), startUsageTelemetry(auth, surface))
        if (account()) { await refreshCapabilities(); if (!disposed) await navigation.read() }
      })()
      return started
    },
    dispose(): Promise<void> {
      closing ??= (async () => {
        disposed = true; ++generation; capabilityRequest?.abort(); activity?.dispose(); agent.dispose()
        for (const dispose of disposers.splice(0).reverse()) { try { await dispose() } catch (reason) { console.error('Product cleanup failed', reason) } }
        whiteboard.dispose(); courseware.dispose(); await canvas.dispose()
      })()
      return closing
    },
  }
  return runtime
}
export type ProductRuntime = ReturnType<typeof createProductRuntime>
