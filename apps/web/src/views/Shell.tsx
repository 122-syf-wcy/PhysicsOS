import { lazy, Suspense, useEffect, useMemo, useState } from 'react'
import { Toast } from '@physicsos/ui-kit'
import { AuthGate } from '@product/AuthGate.tsx'
import { PlatformNoticeDialog } from '@product/PlatformNoticeDialog.tsx'
import { SidebarFooter } from '@product/SidebarFooter.tsx'
import { bindSource, useSource } from '../kernel/observable.ts'
import { useProductHooks } from '../kernel/product-props.ts'
import type { ProductRuntime } from '../product-runtime.ts'
import { StartupReady, useStartupFinished } from '../startup.tsx'
import { AgentSidebar } from './AgentSidebar.tsx'
import SettingsDialog, { type ThemePreference } from './SettingsDialog.tsx'
import { WorkspaceWaterBackdrop } from './WorkspaceWaterBackdrop.tsx'
import css from './shell.module.css'

const ChatPage = lazy(() => import('./ChatPage.tsx'))
const PrivateWork = lazy(async () => ({ default: (await import('./VisualizationWorkView.tsx')).VisualizationWorkView }))
const AutomationsPage = lazy(() => import('./AutomationsPage.tsx'))
const CustomizationsPage = lazy(() => import('./CustomizationsPage.tsx'))
const ProductPages = lazy(() => import('./product-pages.tsx'))
const CanvasPage = lazy(async () => ({ default: (await import('./canvas-bridge.tsx')).CanvasPage }))
const CanvasDialogs = lazy(async () => ({ default: (await import('./canvas-bridge.tsx')).CanvasDialogs }))
const WhiteboardPage = lazy(async () => ({ default: (await import('./teaching-pages.tsx')).WhiteboardPage }))
const CoursewarePage = lazy(async () => ({ default: (await import('./teaching-pages.tsx')).CoursewarePage }))

const Loading = () => <div className={css.boot} role="status">正在加载…</div>
const WATER_BACKGROUND_PREFERENCE = 'physicsos.dynamicBackground'
const parseFontSize = (raw: string | null): number => {
  const n = Number.parseInt(raw ?? '14', 10)
  return Number.isFinite(n) ? Math.min(20, Math.max(12, n)) : 14
}

/** Bright white / warm ivory floating glass PhysicsOS Agent Workspace Shell. */
export default function Shell({ runtime, started }: { runtime: ProductRuntime; started: boolean }) {
  const hooks = useProductHooks(runtime), auth = useSource(runtime.auth.store)
  const startupFinished = useStartupFinished()
  const surface = useSource(runtime.surface.store), language = useSource(runtime.language), notice = useSource(runtime.notices), capability = useSource(runtime.capability), canvasReady = useSource(runtime.canvasReady)
  const [settings, setSettings] = useState(false)
  const [noticeRequest, setNoticeRequest] = useState(0)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try { return localStorage.getItem('physicsos.sidebarCollapsed') === 'true' } catch { return false }
  })
  const [theme] = useState<ThemePreference>('light')
  const [dynamicBackground, setDynamicBackground] = useState(() => {
    try { return localStorage.getItem(WATER_BACKGROUND_PREFERENCE) !== 'false' } catch { return true }
  })
  const [chatFontSize, setChatFontSize] = useState<number>(() => parseFontSize(localStorage.getItem('physicsos.chatFontSize')))
  const profileHook = useMemo(() => bindSource(runtime.profile), [runtime])
  const owner = runtime.accountKey()
  const workRoute = useSource(runtime.visualization)

  useEffect(() => {
    document.body.removeAttribute('data-ds-dark-theme')
    document.documentElement.style.colorScheme = 'light'
    try { localStorage.setItem('physicsos.theme', 'light') } catch { /* ignore */ }
  }, [])

  useEffect(() => {
    document.documentElement.style.setProperty('--physics-chat-font-size', `${chatFontSize}px`)
  }, [chatFontSize])

  // Keyboard shortcut Cmd/Ctrl + B to toggle Image 2 <-> Image 3 Zen sidebar state
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'b')) return
      const target = e.target
      const typing = target instanceof HTMLElement && (
        target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)
      )
      const modalOpen = document.querySelector('[role="dialog"][aria-modal="true"], [role="menu"]') !== null
      if (typing || modalOpen || window.matchMedia('(max-width: 780px)').matches) return
      e.preventDefault()
      setSidebarCollapsed(prev => {
        const next = !prev
        try { localStorage.setItem('physicsos.sidebarCollapsed', String(next)) } catch { /* ignore */ }
        return next
      })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => { setSettings(false) }, [owner])

  const toggleSidebar = (): void => {
    setSidebarCollapsed(prev => {
      const next = !prev
      try { localStorage.setItem('physicsos.sidebarCollapsed', String(next)) } catch { /* ignore */ }
      return next
    })
  }

  if (auth.status === 'loading') return <Loading />
  if (auth.status !== 'authed') {
    return (
      <StartupReady ready={started}>
        <AuthGate
          t={runtime.t}
          language={language}
          decoration={startupFinished && dynamicBackground ? (
            <div className={css.guestDecoration} data-auth-water-backdrop="" aria-hidden="true">
              <WorkspaceWaterBackdrop />
            </div>
          ) : undefined}
          useAuth={hooks.useAuth}
          login={runtime.auth.login}
          register={runtime.auth.register}
          searchSchools={runtime.authApi.searchSchools}
          forgotPassword={runtime.authApi.forgotPassword}
          resetPassword={runtime.authApi.resetPassword}
        />
      </StartupReady>
    )
  }

  const accountMenu = { useAuth: hooks.useAuth, t: runtime.t, logout: runtime.auth.logout, setAvatar: runtime.auth.setAvatar,
    openRecord: () => runtime.openSurface('record'), openAdmin: () => runtime.openSurface('admin') }

  const workspace = workRoute?.kind === 'projection' ? (
    <main className={css.projection}>
      <Suspense fallback={<Loading />}><StartupReady ready={started}>
        <PrivateWork key={`${owner}:${auth.user?.role}`} api={runtime.agent.api} versionId={workRoute.versionId} projection onClose={runtime.closeVisualization} />
      </StartupReady></Suspense>
    </main>
  ) : (
    <>
      <AgentSidebar
        runtime={runtime}
        collapsed={sidebarCollapsed}
        accountMenu={accountMenu}
        onToggleCollapsed={toggleSidebar}
        onOpenSettings={() => setSettings(true)}
        onOpenAnnouncement={startupFinished ? () => setNoticeRequest(value => value + 1) : undefined}
      />
      <div className={css.floatingAccountBar} data-floating-account>
        <SidebarFooter wide={false} {...accountMenu} />
      </div>
      <main className={css.main}>
        {capability.error && (
          <div className={css.routeNotice} role="alert">
            {capability.error}
            <button type="button" onClick={() => { void runtime.refreshCapabilities() }}>重试资料同步</button>
          </div>
        )}
        <Suspense fallback={<Loading />}>
          <StartupReady ready={started}>
            {surface.surface === 'home' ? <ChatPage key={owner} runtime={runtime} />
              : surface.surface === 'automations' ? <AutomationsPage runtime={runtime} />
                : surface.surface === 'customizations' ? <CustomizationsPage key={owner} runtime={runtime} onOpenSettings={() => setSettings(true)} />
                  : surface.surface === 'canvas' ? <CanvasPage runtime={runtime} />
                    : surface.surface === 'whiteboard' ? <WhiteboardPage runtime={runtime} />
                      : surface.surface === 'courseware' ? <CoursewarePage runtime={runtime} />
                        : <ProductPages runtime={runtime} />}
          </StartupReady>
        </Suspense>
        {surface.routeNotice && <p className={css.routeNotice} role="status">{runtime.t(surface.routeNotice as never)}</p>}
      </main>
      {canvasReady && <Suspense fallback={<Loading />}><CanvasDialogs runtime={runtime} /></Suspense>}
      <AuthGate
        t={runtime.t}
        language={language}
        useAuth={hooks.useAuth}
        login={runtime.auth.login}
        register={runtime.auth.register}
        searchSchools={runtime.authApi.searchSchools}
        forgotPassword={runtime.authApi.forgotPassword}
        resetPassword={runtime.authApi.resetPassword}
      />
      {settings && (
        <SettingsDialog
          key={owner}
          open={settings}
          onClose={() => setSettings(false)}
          language={language}
          onLanguageChange={next => runtime.setLanguage(next)}
          theme={theme}
          onThemeChange={() => {
            document.body.removeAttribute('data-ds-dark-theme')
            document.documentElement.style.colorScheme = 'light'
            try { localStorage.setItem('physicsos.theme', 'light') } catch { /* ignore */ }
          }}
          dynamicBackground={dynamicBackground}
          onDynamicBackgroundChange={enabled => {
            setDynamicBackground(enabled)
            try { localStorage.setItem(WATER_BACKGROUND_PREFERENCE, String(enabled)) } catch { /* ignore */ }
          }}
          chatFontSize={chatFontSize}
          onChatFontSizeChange={next => { setChatFontSize(next); localStorage.setItem('physicsos.chatFontSize', String(next)) }}
          usePhysicsProfile={profileHook}
          selectPhysicsProfile={runtime.selectPhysicsProfile}
          t={runtime.t}
        />
      )}
      {notice && (
        <Toast
          key={notice.id}
          text={notice.message}
          {...(notice.danger ? {} : { tone: 'success' as const })}
          onDone={() => { if (runtime.notices.getSnapshot()?.id === notice.id) runtime.notices.set(undefined) }}
        />
      )}
    </>
  )

  return (
    <>
      <div className={css.shell} data-physicsos-product-root data-workspace-shell data-work-split={workRoute?.kind === 'chat' || undefined} data-sidebar-collapsed={sidebarCollapsed ? 'true' : 'false'}>
        {startupFinished && dynamicBackground && <WorkspaceWaterBackdrop />}
        {workspace}
      </div>
      {startupFinished && <PlatformNoticeDialog api={runtime.noticeApi} useAuth={hooks.useAuth} t={runtime.t} openRequest={noticeRequest} />}
    </>
  )
}
