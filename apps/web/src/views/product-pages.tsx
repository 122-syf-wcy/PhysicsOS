import { lazy, useMemo } from 'react'
import type { ProjectBoard } from '@product/StudyProjects.tsx'
import { collectLearningPages } from '@product/learning-api.ts'
import { useProductHooks } from '../kernel/product-props.ts'
import { useSource } from '../kernel/observable.ts'
import type { ProductRuntime } from '../product-runtime.ts'

const PhysicsSurface = lazy(async () => ({ default: (await import('@product/LabWorkspace.tsx')).PhysicsSurface }))
const StudyProjects = lazy(async () => ({ default: (await import('@product/StudyProjects.tsx')).StudyProjects }))
const PaperWorkspace = lazy(async () => ({ default: (await import('@product/PaperWorkspace.tsx')).PaperWorkspace }))
const UsageWorkspace = lazy(async () => ({ default: (await import('@product/UsageWorkspace.tsx')).UsageWorkspace }))
const AdminWorkspace = lazy(async () => ({ default: (await import('@product/AdminWorkspace.tsx')).AdminWorkspace }))
const NoticeBoard = lazy(async () => ({ default: (await import('@product/NoticeBoard.tsx')).NoticeBoard }))
const ContributeWorkspace = lazy(async () => ({ default: (await import('@product/ContributeWorkspace.tsx')).ContributeWorkspace }))

/** Retained pages load their original presentation independently, under the shell's Suspense. */
export default function ProductPages({ runtime }: { runtime: ProductRuntime }) {
  const hooks = useProductHooks(runtime)
  const state = useSource(runtime.surface.store)
  useSource(runtime.language)
  const owner = runtime.accountKey()
  const projectProps = useMemo(() => ({
    ...hooks, t: runtime.t, projectState: runtime.projectState,
    createProject: runtime.createProject, renameProject: runtime.renameProject,
    openConversation: (id: string) => { void runtime.openSession(id).catch(runtime.report) },
    newConversation: async (id: string) => { await runtime.createConversation(id) },
    renameConversation: (id: string, title: string) => runtime.agent.update(id, { title }),
    addConversation: (project: string, id: string) => runtime.agent.update(id, { workspaceId: project }),
    async listBoards(): Promise<readonly ProjectBoard[]> {
      const account = runtime.account(), key = runtime.accountKey()
      if (!account) throw new Error('请先登录。')
      const requireAccount = (): void => { if (runtime.accountKey() !== key) throw new Error('ACCOUNT_CHANGED') }
      const api = runtime.canvasApi.forOwner(account), result = new Map<string, ProjectBoard>()
      if (navigator.onLine) {
        const heads = await collectLearningPages(async cursor => {
          const page = await api.list({ limit: 100, deleted: 'live', ...(cursor ? { cursor } : {}) }); requireAccount()
          return { items: [...page.items], ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}) }
        })
        for (let at = 0; at < heads.length; at += 4) {
          const values = await Promise.all(heads.slice(at, at + 4).map(head => api.open(head.id))); requireAccount()
          for (const value of values) result.set(value.head.id, { id: value.head.id, title: value.head.title,
            ...(typeof value.manifest.metadata?.studyProjectId === 'string' ? { projectId: value.manifest.metadata.studyProjectId } : {}) })
        }
      }
      requireAccount()
      for (const value of runtime.canvas.getSnapshot().documents) if (!value.deleted && runtime.canvas.documentSource(value.id).getSnapshot().manifest) {
        result.set(value.id, { id: value.id, title: value.title, ...(value.projectId ? { projectId: value.projectId } : {}) })
      }
      return [...result.values()]
    },
    async assignBoard(id: string, projectId: string | undefined) {
      if (projectId && !runtime.projects.getSnapshot().some(project => project.id === projectId)) throw new Error('项目不存在。')
      await runtime.canvas.assignProject(id, projectId)
    },
    async newBoard(projectId: string, title: string) {
      if (!runtime.projects.getSnapshot().some(project => project.id === projectId)) throw new Error('项目不存在。')
      const id = await runtime.canvas.create(title); await runtime.canvas.assignProject(id, projectId); runtime.surface.openCanvas(id)
    },
    openBoard: (id: string) => runtime.surface.openCanvas(id),
  }), [runtime, hooks, owner])
  if (state.surface === 'projects') return <StudyProjects {...projectProps} />
  if (state.surface === 'paper') return <PaperWorkspace {...hooks} api={runtime.paperApi} t={runtime.t} openSurface={runtime.openSurface} />
  if (state.surface === 'record') return <UsageWorkspace key={owner} api={runtime.usageApi} t={runtime.t} />
  if (state.surface === 'contribute') return <ContributeWorkspace t={runtime.t} />
  if (state.surface === 'notice') return <NoticeBoard api={runtime.noticeApi} context="/notice" t={runtime.t} />
  if (state.surface === 'admin') return <AdminWorkspace api={runtime.adminApi} {...hooks} t={runtime.t}
    paperApi={runtime.paperApi} usageApi={runtime.usageApi} activityApi={runtime.activityApi} noticeApi={runtime.noticeApi}
    modelPoolApi={runtime.modelPoolApi} observabilityApi={runtime.observabilityApi}
    generationChannelApi={runtime.generationChannelApi} visualMaterialApi={runtime.visualMaterialApi}
    onModelCatalogChanged={() => { if (runtime.accountKey() === owner) void runtime.agent.refreshModels() }}
    languageStore={runtime.language} onNotify={notice => { if (runtime.accountKey() === owner) runtime.notify(notice.message, notice.tone === 'error') }} />
  return <PhysicsSurface {...hooks} t={runtime.t} questionCodeOwner={runtime.questionOwner}
    paperApi={runtime.paperApi} adminApi={runtime.adminApi} usageApi={runtime.usageApi} activityApi={runtime.activityApi}
    noticeApi={runtime.noticeApi} modelPoolApi={runtime.modelPoolApi} observabilityApi={runtime.observabilityApi}
    generationChannelApi={runtime.generationChannelApi} visualMaterialApi={runtime.visualMaterialApi}
    adminLanguage={runtime.language} onAdminNotify={notice => { if (runtime.accountKey() === owner) runtime.notify(notice.message, notice.tone === 'error') }}
    openSurface={runtime.openSurface} newCanvas={runtime.newCanvas} requestSceneInCanvas={runtime.requestSceneInCanvas} requestCanvasSource={runtime.requestCanvasSource}
    updateScene={runtime.surface.updateScene} openBuilder={runtime.surface.openBuilder} openExperimentPicker={runtime.surface.openExperimentPicker}
    recordAttempt={runtime.recordAttempt} practiceQuestion={runtime.practiceQuestion} />
}
