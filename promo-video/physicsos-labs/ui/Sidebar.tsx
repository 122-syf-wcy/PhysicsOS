/**
 * The app's left column. The frame is the harness sidebar shell (its markup restated here with its own stylesheet, since the
 * real shell is assembled by the plugin loader); what sits in it are the product's own components: brand, navigation,
 * recent experiments and conversations, account seat.
 */
import shell from '@harness/ui-sidebar/src/client/SidebarRoot.module.css'     // first: the shell's sheet loads before the product's, as in the app
import clsx from 'clsx'
import { IconNewChatOutlineMedium, IconPanelLeftOutlineRegular, IconSettingsOutlineMedium } from '@deepseek-ai/dsh-client-ui-primitives'
import { SidebarBrandMark, SidebarBrandName } from '@client/SidebarBrand.tsx'
import { SidebarNav } from '@client/SidebarNav.tsx'
import { RecentSpaces } from '@client/RecentSpaces.tsx'
import { SidebarFooter } from '@client/SidebarFooter.tsx'
import type { PhysicsosKey } from '@client/locales.ts'

const noop = () => {}

export interface SidebarProps {
  readonly t: (key: PhysicsosKey) => string
  readonly surface: string
  readonly user: { displayName: string; username: string; schoolName: string; role: string }
  readonly recent: readonly { sceneId: string; title: string; domain: string; kind: 'experiment' | 'question'; updatedAt: number }[]
  readonly sessions: readonly { id: string; displayTitle: string; updatedAt: number }[]
  readonly width: number
}

export function Sidebar({ t, surface, user, recent, sessions, width }: SidebarProps) {
  const useAuth = (selector: (state: any) => any) => selector({ user })
  const usePhysicsSurface = (selector: (state: any) => any) => selector({ surface })
  const useRecentExperiments = (selector: (state: any) => any) => selector({ items: recent })
  const sessionState = { ids: sessions.map(s => s.id), byId: Object.fromEntries(sessions.map(s => [s.id, { ...s, blank: false, origin: 'user', retainedBy: { mainView: 0 } }])) }
  const useSessions = (selector: (state: any) => any) => selector(sessionState)
  const useWorkspaces = (selector: (state: any) => any) => selector({ archivedSessionIds: [] })
  return (
    <div className={shell.root} style={{ width }} data-film="sidebar">
      <div className={shell.logoRow}>
        <button type="button" className={clsx(shell.brand, shell.wide)}>
          <span className={shell.brandIdentity} aria-hidden="true">
            <span className={shell.brandMark}><SidebarBrandMark size={24} /></span>
            <span className={shell.brandName}><SidebarBrandName useAuth={useAuth as any} t={t as any} /></span>
          </span>
        </button>
        <button type="button" className={clsx(shell.iconButton, shell.toggle)}>
          <IconPanelLeftOutlineRegular className={shell.panelIcon} size={16} />
        </button>
      </div>
      <button type="button" className={shell.newSession}>
        <span className={shell.newSessionLabelMask}><span className={shell.newSessionContent}>
          <IconNewChatOutlineMedium size={14} />
          <span className={clsx(shell.newSessionLabel, shell.wide)}>新会话</span>
        </span></span>
      </button>
      <SidebarNav {...({ wide: true, openSurface: noop, usePhysicsSurface, useAuth, t } as any)} />
      <div className={shell.regionArea}>
        <RecentSpaces {...({ wide: true, useRecentExperiments, useSessions, useWorkspaces, openSurface: noop, removeRecent: noop, requestSceneInCanvas: noop, openSession: noop, archiveSession: noop, t } as any)} />
      </div>
      <div className={shell.footArea}>
        <div className={shell.footerActions}>
          <SidebarFooter {...({ wide: true, logout: async () => {}, useAuth, t } as any)} />
        </div>
        <div className={shell.settingsArea}>
          <button type="button" data-film="settings-row"><IconSettingsOutlineMedium size={16} /><span>设置</span></button>
        </div>
      </div>
    </div>
  )
}

export const sidebarClasses = shell
