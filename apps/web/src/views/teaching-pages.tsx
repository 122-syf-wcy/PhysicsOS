import { createElement, lazy, useMemo, type ComponentProps, type ReactNode } from 'react'
import { bindSource, useSource } from '../kernel/observable.ts'
import { useProductHooks } from '../kernel/product-props.ts'
import type { ProductRuntime } from '../product-runtime.ts'

const WhiteboardSurface = lazy(async () => ({ default: (await import('@product/whiteboard/WhiteboardSurface.tsx')).WhiteboardSurface }))
const WhiteboardWorkspace = lazy(async () => ({ default: (await import('@product/whiteboard/WhiteboardWorkspace.tsx')).WhiteboardWorkspace }))
const CoursewareSurface = lazy(async () => ({ default: (await import('@product/courseware/CoursewareSurface.tsx')).CoursewareSurface }))

export function WhiteboardPage({ runtime }: { runtime: ProductRuntime }) {
  const hooks = useProductHooks(runtime), surface = useSource(runtime.surface.store)
  const language = useSource(runtime.language)
  const bindings = useMemo(() => {
    const base = { ...hooks, t: runtime.t, whiteboardController: runtime.whiteboard, useWhiteboardState: bindSource(runtime.whiteboard),
      openWhiteboardView: (id?: string) => { if (!id) runtime.whiteboard.close(); runtime.surface.openWhiteboard(id) },
      returnToExperiments: () => runtime.surface.openExperimentPicker(), whiteboardTheme: document.body.hasAttribute('data-ds-dark-theme') ? 'dark' as const : 'light' as const,
      whiteboardLanguage: language === 'zh' ? 'zh-CN' : 'en',
      renderFactorySlot(name: string, _owner: object): ReactNode { throw new Error(`未连接的白板子组件：${name}`) } }
    return { ...base,
      renderFactorySlot(name: string, owner: { whiteboardId: string }): ReactNode {
        if (name !== 'physicsos.whiteboard.workspace') throw new Error(`未连接的白板组件：${name}`)
        return createElement(WhiteboardWorkspace, { ...base, ...owner })
      },
    }
  }, [runtime, hooks, language])
  return createElement(WhiteboardSurface, { ...bindings, ...(surface.whiteboardId ? { whiteboardId: surface.whiteboardId } : {}) } as ComponentProps<typeof WhiteboardSurface>)
}
export function CoursewarePage({ runtime }: { runtime: ProductRuntime }) {
  const state = useSource(runtime.surface.store)
  return <CoursewareSurface controller={runtime.courseware} deckId={state.coursewareId} onOpenDeck={id => runtime.surface.openCourseware(id)} onClose={() => runtime.surface.openExperimentPicker()} />
}
