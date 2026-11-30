import { useEffect, useMemo, useRef, useState, type ComponentProps, type FormEvent } from 'react'
import {
  IconArchiveOutlineMedium,
  IconClockOutlineMedium,
  IconCloseOutlineRegular,
  IconEditOutlineMedium,
  IconFolderOpenOutlineMedium,
  IconListPenOutlineMedium,
  IconNewChatOutlineMedium,
  IconPanelLeftOutlineMedium,
  IconSearchOutlineMedium,
  IconPlusOutlineMedium,
  IconSettingsOutlineMedium,
  IconShieldOutlineMedium,
  IconSlidersTwoOutlineMedium,
  IconUnarchiveOutlineMedium,
} from '@physicsos/ui-kit'
import { AvatarImage } from '@product/AvatarPicker.tsx'
import { SidebarFooter } from '@product/SidebarFooter.tsx'
import { PhysicsOSMark } from '@product/PhysicsOSMark.tsx'
import { IconAnnouncement, IconCourseware, IconPhysicsLab, IconQuestionSheet } from '@product/icons/physics-icons.tsx'
import type { PhysicsSurfaceId } from '@product/surface-store.ts'
import { sessionHasPendingWork, type ChatSessionSummary } from '../agent/python-model.ts'
import { agentOsApi, type AgentOverview } from '../api/agent-os.ts'
import { useSource } from '../kernel/observable.ts'
import type { ProductRuntime } from '../product-runtime.ts'
import { SessionRenameDialog } from './SessionRenameDialog.tsx'
import css from './AgentSidebar.module.css'

function formatRelativeTime(iso: string): string {
  const ms = Date.now() - Date.parse(iso)
  if (!Number.isFinite(ms) || ms < 60_000) return '刚刚'
  const mins = Math.floor(ms / 60_000)
  if (mins < 60) return `${mins}m`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h`
  const days = Math.floor(hrs / 24)
  if (days < 30) return `${days}d`
  return `${Math.floor(days / 30)}mo`
}

function SvgSidebarToggle() { return <IconPanelLeftOutlineMedium size={16} /> }

function SvgClock() { return <IconClockOutlineMedium size={16} /> }

function SvgSliders() { return <IconSlidersTwoOutlineMedium size={16} /> }

function SvgCanvas() { return <span aria-hidden="true" className={`${css.generatedIcon} ${css.canvasIcon}`} /> }
function SvgRecord() { return <IconListPenOutlineMedium size={16} /> }

function SvgWhiteboard() { return <span aria-hidden="true" className={`${css.generatedIcon} ${css.whiteboardIcon}`} /> }

function SvgAdmin() { return <IconShieldOutlineMedium size={16} /> }

function SvgFolder() { return <IconFolderOpenOutlineMedium size={15} /> }

function SvgPlus() { return <IconPlusOutlineMedium size={16} /> }

function SvgSearch() { return <IconSearchOutlineMedium size={15} /> }

function SvgSettings() { return <IconSettingsOutlineMedium size={16} /> }

type AccountMenuProps = Pick<ComponentProps<typeof SidebarFooter>, 'useAuth' | 't' | 'logout' | 'setAvatar' | 'openRecord' | 'openAdmin'>

export interface AgentSidebarProps {
  readonly runtime: ProductRuntime
  readonly collapsed: boolean
  readonly onToggleCollapsed: () => void
  readonly onOpenSettings: () => void
  readonly onOpenAnnouncement?: () => void
  readonly accountMenu: AccountMenuProps
}

export function AgentSidebar({
  runtime,
  collapsed,
  onToggleCollapsed,
  onOpenSettings,
  onOpenAnnouncement,
  accountMenu,
}: AgentSidebarProps) {
  const agent = useSource(runtime.agent)
  const projects = useSource(runtime.projects)
  const selectedProject = useSource(runtime.selectedProject)
  const surface = useSource(runtime.surface.store)
  const auth = useSource(runtime.auth.store)

  const [searchOpen, setSearchOpen] = useState(false)
  const [searchText, setSearchText] = useState('')
  const [mobileNavigationOpen, setMobileNavigationOpen] = useState(false)
  const [isMobile, setIsMobile] = useState(false)
  const mobileNavigationTrigger = useRef<HTMLButtonElement>(null)
  const mobileNavigationPanel = useRef<HTMLElement>(null)
  const mobileHandoff = useRef<(() => void) | undefined>()
  const collapsedNavigationTrigger = useRef<HTMLButtonElement>(null)
  const expandedNavigationTrigger = useRef<HTMLButtonElement>(null)
  const previousCollapsed = useRef(collapsed)
  const [creatingProject, setCreatingProject] = useState(false)
  const [newProjectTitle, setNewProjectTitle] = useState('')
  const [collapsedProjects, setCollapsedProjects] = useState<Record<string, boolean>>({})
  const [showArchived, setShowArchived] = useState(false)
  const activeMode = useRef<HTMLButtonElement>(null)
  const archivedMode = useRef<HTMLButtonElement>(null)
  const [overview, setOverview] = useState<AgentOverview | null>(null)
  const owner = runtime.accountKey()
  const account = JSON.stringify([owner, auth.user?.role])
  const [rename, setRename] = useState<{ session: ChatSessionSummary; account: string; trigger: HTMLButtonElement }>()

  useEffect(() => {
    setShowArchived(false)
    setRename(undefined)
    mobileHandoff.current = undefined
  }, [account])

  useEffect(() => {
    const query = window.matchMedia('(max-width: 780px)')
    const wasMobile = { current: query.matches }
    const update = (): void => {
      const nextMobile = query.matches
      const crossedBreakpoint = wasMobile.current !== nextMobile
      const focusWasInSidebar = mobileNavigationPanel.current?.contains(document.activeElement) ?? false
      wasMobile.current = nextMobile
      setIsMobile(nextMobile)
      if (!nextMobile) setMobileNavigationOpen(false)
      if (crossedBreakpoint && focusWasInSidebar) requestAnimationFrame(() => {
        if (nextMobile) mobileNavigationTrigger.current?.focus({ preventScroll: true })
        else (collapsed ? collapsedNavigationTrigger.current : expandedNavigationTrigger.current)?.focus({ preventScroll: true })
      })
    }
    update()
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [collapsed])

  useEffect(() => {
    if (previousCollapsed.current === collapsed) return
    previousCollapsed.current = collapsed
    if (isMobile) return
    requestAnimationFrame(() => {
      (collapsed ? collapsedNavigationTrigger.current : expandedNavigationTrigger.current)?.focus({ preventScroll: true })
    })
  }, [collapsed, isMobile])

  useEffect(() => {
    const panel = mobileNavigationPanel.current
    if (!panel) return
    panel.inert = isMobile && !mobileNavigationOpen
  }, [isMobile, mobileNavigationOpen, collapsed])

  useEffect(() => {
    const panel = mobileNavigationPanel.current
    if (!isMobile || !mobileNavigationOpen || !panel) return
    const previous = document.activeElement
    const focusables = (): HTMLElement[] => [...panel.querySelectorAll<HTMLElement>(
      'button:not(:disabled), input:not(:disabled), a[href], [tabindex="0"]',
    )].filter(element => element.getClientRects().length > 0)
    const focusFrame = requestAnimationFrame(() => (panel.querySelector<HTMLElement>('[data-mobile-nav-close]') ?? focusables()[0])?.focus())
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setMobileNavigationOpen(false)
        return
      }
      if (event.key !== 'Tab') return
      const items = focusables()
      const first = items[0]
      const last = items.at(-1)
      if (!first || !last) return
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      cancelAnimationFrame(focusFrame)
      if (
        !mobileHandoff.current
        && previous instanceof HTMLElement
        && previous.isConnected
        && window.matchMedia('(max-width: 780px)').matches
      ) {
        mobileNavigationTrigger.current?.focus({ preventScroll: true })
      }
    }
  }, [isMobile, mobileNavigationOpen])

  useEffect(() => {
    if (mobileNavigationOpen) return
    const action = mobileHandoff.current
    mobileHandoff.current = undefined
    action?.()
  }, [mobileNavigationOpen])

  const closeMobileNavigation = (): void => setMobileNavigationOpen(false)
  const openSettings = (): void => {
    if (isMobile) mobileNavigationTrigger.current?.focus({ preventScroll: true })
    closeMobileNavigation()
    onOpenSettings()
  }

  const afterDrawer = (action: () => void): void => {
    if (isMobile && mobileNavigationOpen) {
      mobileHandoff.current = action
      mobileNavigationTrigger.current?.focus({ preventScroll: true })
      closeMobileNavigation()
      return
    }
    action()
  }
  const openAnnouncement = (): void => { afterDrawer(() => onOpenAnnouncement?.()) }
  const announcementLabel = runtime.t('platformNotice.open')

  const isAdmin = auth.user?.role === 'SCHOOL_ADMIN' || auth.user?.role === 'SUPER_ADMIN'
  const displayName = auth.user?.displayName || auth.user?.username || '物理探索者'
  const teachingRole = auth.user?.role === 'TEACHER' || auth.user?.role === 'SCHOOL_ADMIN' || auth.user?.role === 'SUPER_ADMIN'

  useEffect(() => {
    let active = true
    void agentOsApi.overview().then(data => {
      if (active) setOverview(data)
    }).catch(() => {})
    return () => { active = false }
  }, [surface.surface, agent.sessions.length])

  const { filteredSessions, archiveCount } = useMemo(() => {
    const q = searchText.trim().toLowerCase()
    const archived = agent.sessions.filter(s => s.archived || s.isLegacyArchive)
    const visible = showArchived ? archived : agent.sessions.filter(s => !s.archived && !s.isLegacyArchive)
    return { filteredSessions: q ? visible.filter(s => s.title.toLowerCase().includes(q)) : visible, archiveCount: archived.length }
  }, [agent.sessions, searchText, showArchived])

  const projectBuckets = useMemo(() => {
    const byProject = new Map<string, typeof filteredSessions>()
    const unassigned: typeof filteredSessions = []
    const projectIds = new Set(projects.map(p => p.id))
    for (const sess of filteredSessions) {
      if (sess.workspaceId && projectIds.has(sess.workspaceId)) {
        const list = byProject.get(sess.workspaceId) ?? []
        list.push(sess)
        byProject.set(sess.workspaceId, list)
      } else {
        unassigned.push(sess)
      }
    }
    return [
      { id: '__default__', title: 'PhysicsOS', isVirtual: true, sessions: unassigned },
      ...projects.map(p => ({ id: p.id, title: p.title, isVirtual: false, sessions: byProject.get(p.id) ?? [] })),
    ]
  }, [projects, filteredSessions])

  const changeArchive = async (session: ChatSessionSummary, button: HTMLButtonElement): Promise<void> => {
    const row = button.closest('[data-agent-session-row]')
    const preserveFocus = row?.contains(document.activeElement)
    const archived = !session.archived
    const isSameAccount = (): boolean => runtime.accountKey() === owner && runtime.auth.store.getSnapshot().user?.role === auth.user?.role
    try {
      await runtime.agent.update(session.id, { archived })
      const current = runtime.agent.getSnapshot().sessions.find(item => item.id === session.id)
      if (preserveFocus && current?.archived === archived && isSameAccount()) {
        requestAnimationFrame(() => {
          const panel = mobileNavigationPanel.current
          if (!row?.isConnected && document.activeElement === document.body && panel && !panel.inert && panel.dataset.collapsed !== 'true' && isSameAccount()) {
            (archived ? activeMode : archivedMode).current?.focus()
          }
        })
      }
    } catch (error) {
      runtime.report(error)
    }
  }

  const openSurface = (id: PhysicsSurfaceId): void => {
    closeMobileNavigation()
    if (id === 'home') runtime.startConversation()
    else runtime.openSurface(id)
  }

  const handleCreateProject = async (e: FormEvent): Promise<void> => {
    e.preventDefault()
    const title = newProjectTitle.trim()
    if (!title) return
    try {
      const created = await runtime.createProject(title)
      await runtime.selectWorkspace(created.id)
      closeMobileNavigation()
      setNewProjectTitle('')
      setCreatingProject(false)
    } catch (err) {
      runtime.report(err)
    }
  }

  const mobileHeader = (
    <header className={css.mobileHeader} data-agent-mobile-header>
      <button
        ref={mobileNavigationTrigger}
        type="button"
        className={css.mobileMenuButton}
        aria-label="打开工作区导航"
        aria-expanded={mobileNavigationOpen}
        aria-controls="physicsos-mobile-navigation"
        onClick={() => setMobileNavigationOpen(true)}
      >
        <IconPanelLeftOutlineMedium size={20} />
      </button>
      <button
        type="button"
        className={css.mobileBrandButton}
        aria-label="PhysicsOS 首页"
        onClick={() => runtime.startConversation()}
      >
        <PhysicsOSMark size={25} />
        <span>PhysicsOS</span>
      </button>
      <button
        type="button"
        className={css.mobileNewChatButton}
        aria-label="新建对话"
        title="新建对话"
        onClick={() => runtime.startConversation()}
      >
        <IconNewChatOutlineMedium size={20} />
      </button>
      <div className={css.mobileAccount}><SidebarFooter wide={false} {...accountMenu} /></div>
    </header>
  )

  // Keep the same expanded navigation tree mounted while the desktop rail resizes.

  return (
    <>
      <div
        className={css.desktopTrack}
        data-sidebar-track
        data-collapsed={isMobile ? true : collapsed}
        data-mobile-open={mobileNavigationOpen}
      >
        <aside
          ref={mobileNavigationPanel}
          id={isMobile ? 'physicsos-mobile-navigation' : undefined}
          className={css.sidebar}
          data-agent-sidebar
          data-collapsed={isMobile ? false : collapsed}
          data-mobile-open={mobileNavigationOpen}
          aria-label={isMobile && mobileNavigationOpen ? 'PhysicsOS 工作区导航' : undefined}
          aria-modal={isMobile && mobileNavigationOpen ? true : undefined}
          aria-hidden={isMobile ? !mobileNavigationOpen : undefined}
          role={isMobile && mobileNavigationOpen ? 'dialog' : undefined}
          tabIndex={isMobile && mobileNavigationOpen ? -1 : undefined}
        >
          <div className={css.brandBar}>
        <button
          type="button"
          className={css.brandBtn}
          onClick={() => { closeMobileNavigation(); runtime.startConversation() }}
          title="PhysicsOS · 新建对话"
        >
          <PhysicsOSMark size={22} />
          <span className={css.brandText}>PhysicsOS</span>
        </button>
        <div className={css.topGroup}>
          <button
            type="button"
            className={`${css.iconBtn} ${css.mobileCloseButton}`}
            aria-label="关闭工作区导航"
            data-mobile-nav-close
            onClick={closeMobileNavigation}
          >
            <IconCloseOutlineRegular size={17} />
          </button>
          <button
            type="button"
            className={css.iconBtn}
            aria-label="搜索对话"
            title="搜索对话"
            onClick={() => {
              setSearchOpen(prev => !prev)
              if (searchOpen) setSearchText('')
            }}
          >
            <SvgSearch />
          </button>
          <button
            ref={expandedNavigationTrigger}
            type="button"
            className={`${css.iconBtn} ${css.desktopCollapseButton}`}
            aria-label="收起侧边栏"
            title="切换图标栏（禅模式）"
            onClick={onToggleCollapsed}
          >
            <SvgSidebarToggle />
          </button>
        </div>
      </div>

      <div className={css.newChatWrap}>
        <button
          type="button"
          className={css.newChatBtn}
          onClick={() => { closeMobileNavigation(); runtime.startConversation() }}
          data-new-conversation
        >
          <SvgPlus />
          <span>新建对话</span>
        </button>
      </div>

      {searchOpen && (
        <div className={css.searchBox}>
          <SvgSearch />
          <input
            className={css.searchInput}
            value={searchText}
            onChange={e => setSearchText(e.target.value)}
            placeholder="筛选对话标题…"
            autoFocus
          />
        </div>
      )}

      <nav className={css.navSection} aria-label="Agent OS 导航">
        <button
          type="button"
          className={`${css.navItem} ${surface.surface === 'automations' ? css.navItemActive : ''}`}
          onClick={() => openSurface('automations')}
          data-nav-automations
        >
          <SvgClock />
          <span>Automations · 自动化</span>
          {overview && overview.automationsEnabled > 0 && (
            <span className={css.navBadge}>{overview.automationsEnabled}</span>
          )}
        </button>
        <button
          type="button"
          className={`${css.navItem} ${surface.surface === 'customizations' ? css.navItemActive : ''}`}
          onClick={() => openSurface('customizations')}
          data-nav-customizations
        >
          <SvgSliders />
          <span>Customizations · 自定义</span>
          {overview && (
            <span className={css.navBadge}>{overview.skillsEnabled + overview.rulesEnabled}</span>
          )}
        </button>
      </nav>

      <div className={css.studioGroup}>
        <div className={css.sectionHeader}>
          <span>物理工作空间</span>
        </div>
        <div className={css.studioGrid}>
          <button
            type="button"
            className={`${css.studioPill} ${surface.surface === 'lab' ? css.studioPillActive : ''}`}
            onClick={() => openSurface('lab')}
          >
            <IconPhysicsLab size={15} />
            <span>3D 实验室</span>
          </button>
          <button
            type="button"
            className={`${css.studioPill} ${surface.surface === 'canvas' ? css.studioPillActive : ''}`}
            onClick={() => openSurface('canvas')}
          >
            <SvgCanvas />
            <span>画布</span>
          </button>
          <button
            type="button"
            className={`${css.studioPill} ${surface.surface === 'record' ? css.studioPillActive : ''}`}
            onClick={() => openSurface('record')}
          >
            <SvgRecord />
            <span>记录</span>
          </button>
          <button
            type="button"
            className={`${css.studioPill} ${surface.surface === 'whiteboard' ? css.studioPillActive : ''}`}
            onClick={() => openSurface('whiteboard')}
          >
            <SvgWhiteboard />
            <span>板书</span>
          </button>
          <button
            type="button"
            className={`${css.studioPill} ${surface.surface === 'courseware' ? css.studioPillActive : ''}`}
            onClick={() => openSurface('courseware')}
          >
            <IconCourseware size={15} />
            <span>课件</span>
          </button>
          <button
            type="button"
            className={`${css.studioPill} ${surface.surface === 'paper' ? css.studioPillActive : ''}`}
            onClick={() => openSurface('paper')}
          >
            <IconQuestionSheet size={15} />
            <span>组卷</span>
          </button>
          {isAdmin && (
            <button
              type="button"
              className={`${css.studioPill} ${surface.surface === 'admin' ? css.studioPillActive : ''}`}
              onClick={() => openSurface('admin')}
            >
              <SvgAdmin />
              <span>管理后台</span>
            </button>
          )}
        </div>
      </div>

      <div className={css.projectsArea}>
        <div className={css.sectionHeader}>
          <span>Projects</span>
          <div className={css.sectionActions}>
            <button
              type="button"
              className={css.smallIconBtn}
              title="新建项目工作区"
              aria-label="新建项目"
              onClick={() => setCreatingProject(prev => !prev)}
            >
              <SvgPlus />
            </button>
          </div>
        </div>

        {creatingProject && (
          <form className={css.newProjectRow} onSubmit={e => { void handleCreateProject(e) }}>
            <input
              className={css.newProjectInput}
              value={newProjectTitle}
              onChange={e => setNewProjectTitle(e.target.value)}
              placeholder="如：高一动态平衡专题"
              autoFocus
            />
            <button type="submit" className={css.newProjectSave}>创建</button>
          </form>
        )}

        <div className={css.projectModes} role="group" aria-label="对话分类">
          <button ref={activeMode} type="button" aria-pressed={!showArchived} data-session-group="active" onClick={() => setShowArchived(false)}>
            对话
          </button>
          <button ref={archivedMode} type="button" aria-pressed={showArchived} data-session-group="archived" onClick={() => setShowArchived(true)}>
            <IconArchiveOutlineMedium size={14} />
            <span>已归档</span>
            <span className={css.sessionTime} data-archived-count>{archiveCount}</span>
          </button>
        </div>

        <div data-project-session-list={showArchived ? 'archived' : 'active'}>
          {projectBuckets.map(group => {
            if (showArchived && !group.sessions.length) return null
            const isCollapsed = !showArchived && Boolean(collapsedProjects[group.id])
            const isSelectedProj = !group.isVirtual && selectedProject === group.id
            return (
              <section key={group.id} className={css.projectGroup} aria-label={group.title} data-agent-project={group.id}>
                {showArchived ? (
                  <div className={css.archiveProject}>
                    <SvgFolder />
                    <span className={css.projectTitle}>{group.title}</span>
                    <span className={css.sessionTime}>{group.sessions.length}</span>
                  </div>
                ) : (
                  <button
                    type="button"
                    className={`${css.projectRow} ${isSelectedProj ? css.projectRowSelected : ''}`}
                    aria-expanded={!isCollapsed}
                    onClick={() => {
                      setCollapsedProjects(prev => ({ ...prev, [group.id]: !prev[group.id] }))
                      if (!group.isVirtual) {
                        closeMobileNavigation()
                        void runtime.selectWorkspace(group.id).catch(() => {})
                      }
                    }}
                  >
                    <SvgFolder />
                    <span className={css.projectTitle}>{group.title}</span>
                    {group.sessions.length > 0 && (
                      <span className={css.sessionTime}>{group.sessions.length}</span>
                    )}
                  </button>
                )}

                {!isCollapsed && group.sessions.length > 0 && (
                  <div className={css.sessionList}>
                    {(showArchived ? group.sessions : group.sessions.slice(0, 12)).map(sess => {
                      const active = surface.surface === 'home' && agent.selected === sess.id
                      const title = sess.title || '新对话'
                      const busy = sessionHasPendingWork(agent, sess)
                      const pending = agent.archivePending.has(sess.id)
                      const renaming = agent.renamePending.has(sess.id)
                      const canRename = !sess.archived && !sess.isLegacyArchive && agent.unresolvedSession !== sess.id
                      const canChangeArchive = !sess.isLegacyArchive && agent.unresolvedSession !== sess.id && (sess.archived || !busy)
                      const action = sess.archived ? '恢复对话' : '归档对话'
                      return (
                        <div key={sess.id} className={css.sessionRow} data-agent-session-row={sess.id}>
                          <button
                            type="button"
                            className={`${css.sessionItem} ${active ? css.sessionItemActive : ''}`}
                            aria-current={active ? 'page' : undefined}
                            onClick={() => { closeMobileNavigation(); void runtime.openSession(sess.id).catch(runtime.report) }}
                            title={title}
                          >
                            {busy && <span className={css.runningDot} />}
                            <span className={css.sessionTitle}>{title}</span>
                            <span className={css.sessionTime} aria-hidden="true">{formatRelativeTime(sess.updatedAt)}</span>
                          </button>
                          {(canRename || canChangeArchive) && (
                            <div className={css.sessionActions}>
                              {canRename && (
                                <button type="button" className={css.sessionAction} aria-label={`重命名会话 · ${title}`} title="重命名会话"
                                  aria-haspopup="dialog" aria-disabled={pending || renaming || undefined} aria-busy={renaming || undefined}
                                  data-session-rename-action onClick={event => {
                                    if (pending || renaming) return
                                    const trigger = event.currentTarget
                                    trigger.focus({ preventScroll: true })
                                    afterDrawer(() => setRename({ session: sess, account, trigger }))
                                  }}>
                                  <IconEditOutlineMedium size={15} />
                                </button>
                              )}
                              {canChangeArchive && (
                                <button type="button" className={css.sessionAction} aria-label={`${action} · ${title}`} title={action}
                                  aria-disabled={pending || renaming || undefined} aria-busy={pending || undefined}
                                  data-session-archive-action={sess.archived ? 'restore' : 'archive'}
                                  onClick={event => { if (!pending && !renaming) void changeArchive(sess, event.currentTarget) }}>
                                  {sess.archived ? <IconUnarchiveOutlineMedium size={16} /> : <IconArchiveOutlineMedium size={16} />}
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}
              </section>
            )
          })}

          {filteredSessions.length === 0 && (
            <div className={css.emptyHint}>{showArchived
              ? (searchText.trim() ? '暂无匹配的归档对话。' : '暂无归档对话。')
              : '暂无匹配对话，点击上方新建开始。'}</div>
          )}
        </div>
      </div>

      <div className={css.footer}>
        <button
          type="button"
          className={css.userCard}
          style={{ border: 0, background: 'transparent', padding: 0, cursor: 'pointer', color: 'inherit', textAlign: 'left' }}
          onClick={() => openSurface('record')}
          title={`${displayName} · 查看学习记录`}
        >
          <AvatarImage src={auth.user?.avatarUrl} name={displayName} size={28} eager />
          <span className={css.userName}>{displayName}</span>
        </button>
        <div className={css.footerRight}>
          {onOpenAnnouncement && (
            <button type="button" className={css.iconBtn} aria-label={announcementLabel} title={announcementLabel} aria-haspopup="dialog" data-open-announcement onClick={openAnnouncement}>
              <IconAnnouncement size={16} />
            </button>
          )}
          <button
            type="button"
            className={css.iconBtn}
            aria-label="偏好设置"
            title="设置"
            onClick={openSettings}
          >
            <SvgSettings />
          </button>
        </div>
      </div>
        <nav className={css.collapsedNav} aria-label="快捷导航" aria-hidden={!collapsed || isMobile}>
          <button ref={collapsedNavigationTrigger} type="button" className={css.dockIconBtn} aria-label="PhysicsOS 首页" title="PhysicsOS 首页" onClick={() => runtime.startConversation()}><PhysicsOSMark size={23} /></button>
          <button type="button" className={css.dockIconBtn} aria-label="展开项目与对话" title="展开项目与对话" onClick={onToggleCollapsed}><span aria-hidden="true" className={`${css.generatedIcon} ${css.projectsIcon}`} /></button>
          <div className={css.dockDivider} />
          <button type="button" className={`${css.dockIconBtn} ${surface.surface === 'lab' ? css.dockIconBtnActive : ''}`} aria-label="3D 实验室" title="3D 实验室" onClick={() => openSurface('lab')}><IconPhysicsLab size={19} /></button>
          <button type="button" className={`${css.dockIconBtn} ${surface.surface === 'canvas' ? css.dockIconBtnActive : ''}`} aria-label="画布" title="画布" onClick={() => openSurface('canvas')}><SvgCanvas /></button>
          <button type="button" className={`${css.dockIconBtn} ${surface.surface === 'whiteboard' ? css.dockIconBtnActive : ''}`} aria-label="板书" title="板书" onClick={() => openSurface('whiteboard')}><SvgWhiteboard /></button>
          <button type="button" className={`${css.dockIconBtn} ${surface.surface === 'record' ? css.dockIconBtnActive : ''}`} aria-label="记录" title="学习记录" onClick={() => openSurface('record')}><SvgRecord /></button>
          <button type="button" className={`${css.dockIconBtn} ${surface.surface === 'courseware' ? css.dockIconBtnActive : ''}`} aria-label="课件" title="课件" onClick={() => openSurface('courseware')}><IconCourseware size={18} /></button>
          {teachingRole && <button type="button" className={`${css.dockIconBtn} ${surface.surface === 'paper' ? css.dockIconBtnActive : ''}`} aria-label="组卷" title="组卷" onClick={() => openSurface('paper')}><IconQuestionSheet size={18} /></button>}
          <button type="button" className={`${css.dockIconBtn} ${surface.surface === 'automations' ? css.dockIconBtnActive : ''}`} aria-label="自动化" title="自动化" onClick={() => openSurface('automations')}><SvgClock /></button>
          <button type="button" className={`${css.dockIconBtn} ${surface.surface === 'customizations' ? css.dockIconBtnActive : ''}`} aria-label="技能与自定义" title="技能与自定义" onClick={() => openSurface('customizations')}><SvgSliders /></button>
          {isAdmin && <button type="button" className={`${css.dockIconBtn} ${surface.surface === 'admin' ? css.dockIconBtnActive : ''}`} aria-label="管理后台" title="管理后台" onClick={() => openSurface('admin')}><SvgAdmin /></button>}
          <div className={css.dockDivider} />
          {onOpenAnnouncement && <button type="button" className={css.dockIconBtn} aria-label={announcementLabel} title={announcementLabel} aria-haspopup="dialog" data-open-announcement onClick={openAnnouncement}><IconAnnouncement size={18} /></button>}
          <button type="button" className={css.dockIconBtn} aria-label="偏好设置" title="偏好设置" onClick={openSettings}><SvgSettings /></button>
        </nav>
        </aside>
      </div>
      {isMobile && mobileNavigationOpen && (
        <button
          type="button"
          className={css.mobileScrim}
          aria-label="关闭工作区导航"
          onClick={closeMobileNavigation}
        />
      )}
      {mobileHeader}
      {rename?.account === account && (
        <SessionRenameDialog key={rename.session.id} agent={runtime.agent} session={rename.session} onClose={() => {
          setRename(current => current === rename ? undefined : current)
          if (!isMobile) requestAnimationFrame(() => {
            if (!rename.trigger.isConnected && document.activeElement === document.body && runtime.accountKey() === owner) {
              activeMode.current?.focus({ preventScroll: true })
            }
          })
        }} />
      )}
    </>
  )
}
