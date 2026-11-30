/** What the film page uses of the product's interface code (compiled to js/ui.js by tools/compile-ui.mjs). */
import { createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { zh } from '@client/locales.ts'
import { experimentMetaOf } from '@client/physics/experiment-summaries.ts'
import { EXPERIMENT_TEMPLATES, EXPERIMENT_TEMPLATE_GROUPS, SELECTABLE_TEMPLATE_COUNT } from '@client/physics/experiment-templates.ts'
import { mountPhysicsOSChrome } from '@client/chrome.ts'
import { Workspace, workspaceClasses } from './Workspace.tsx'
import { Picker, pickerClasses } from './Picker.tsx'
import { Sidebar, sidebarClasses } from './Sidebar.tsx'
import { PhysicsOSMark } from './shims/PhysicsOSMark.tsx'

export const t = (key: string): string => (zh as Record<string, string>)[key] ?? key
export const h = createElement
export const mount = (element: Element): Root => createRoot(element)
/** Render synchronously: when this returns, the DOM shows `node`. */
export const show = (root: Root, node: ReactNode): void => { flushSync(() => { root.render(node) }) }
export const act = (work: () => void): void => { flushSync(work) }
export { Workspace, Picker, Sidebar, PhysicsOSMark, experimentMetaOf, mountPhysicsOSChrome }
export const classes = { lab: workspaceClasses, picker: pickerClasses, sidebar: sidebarClasses }
export const catalog = {
  count: SELECTABLE_TEMPLATE_COUNT,
  groups: EXPERIMENT_TEMPLATE_GROUPS.map(group => ({ id: group.id, label: t(group.label), templates: group.templates.filter(x => x.comingSoon !== true).map(x => x.id) })),
  templates: EXPERIMENT_TEMPLATES.filter(x => x.comingSoon !== true).map(x => ({ id: x.id, domain: x.domain, stage: x.stage, label: t(x.label), hint: t(x.hint) })),
}
