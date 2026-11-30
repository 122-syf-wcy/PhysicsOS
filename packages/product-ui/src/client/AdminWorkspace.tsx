/**
 * AdminWorkspace — the 管理后台 surface. Visible only to SCHOOL_ADMIN /
 * SUPER_ADMIN principals; the host enforces the same boundary again, so this
 * component only decides what to show, never what is allowed. Tabs are
 * role-shaped: supers see 申请/学校/用户/审计, school admins see 用户/审计
 * scoped to their own tenant.
 */

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type {
  AdminApi, AdminUserRow, AuditEventRow, AuthUser, SchoolRequestRow,
} from './auth-api.ts'
import type { PaperApi } from './paper-api.ts'
import type { NoticeApi } from './notice-api.ts'
import { AdminContentTab } from './AdminContentTab.tsx'
import { AdminAccountsTab } from './AdminAccountsTab.tsx'
import { AdminOverviewTab } from './AdminOverviewTab.tsx'
import { AdminSectionTabs } from './AdminSectionTabs.tsx'
import { AdminExperimentTab } from './AdminExperimentTab.tsx'
import { AdminModelPoolTab } from './AdminModelPoolTab.tsx'
import { AdminGenerationChannelsTab } from './AdminGenerationChannelsTab.tsx'
import { VisualMaterialLibrary } from './VisualMaterialLibrary.tsx'
import type { GenerationChannelApi } from './generation-channel-api.ts'
import type { VisualMaterialApi } from './visual-material-api.ts'
import type { PhysicsosAdminNotice } from './PhysicsosAdminToast.tsx'
import type { SnapshotStore } from './runtime-compat.ts'
import { AdminNoticeTab } from './AdminNoticeTab.tsx'
import { AdminWebsiteTab } from './AdminWebsiteTab.tsx'
import { createWebsiteApi, type WebsiteApi } from './website-api.ts'
import { AdminPlatformNoticeTab } from './AdminPlatformNoticeTab.tsx'
import { AdminModerationTab } from './AdminModerationTab.tsx'
import { createModerationApi, type ModerationApi } from './moderation-api.ts'
import { isAdminRole, type AuthState } from './auth-store.ts'
import type { PhysicsosKey } from './locales.ts'
import type { ModelPoolApi } from './model-pool-api.ts'
import type { ObservabilityApi } from './observability-api.ts'
import { AdminObservabilityTab } from './AdminObservabilityTab.tsx'
import type { ActivityApi } from './activity-api.ts'
import { AdminUserActivity } from './AdminUserActivity.tsx'
import { AdminSchoolRanking } from './AdminSchoolRanking.tsx'
import { ActivityAvatar } from './AdminActivityPrimitives.tsx'
import type { UsageApi } from './usage-api.ts'
import { UsageWorkspace } from './UsageWorkspace.tsx'
import { GlassSelect } from './GlassSelect.tsx'
import { IconAnnouncement, IconArchive, IconChart, IconChatBubble, IconComputed, IconLibrary, IconScene, IconVerified } from './icons/physics-icons.tsx'
import {
  AdminCard,
  AdminCardActions,
  AdminCardHead,
  AdminCardMeta,
  AdminCardTitle,
  AdminEmpty,
  AdminPage,
  AdminTable,
  AdminToolbar,
} from './AdminPrimitives.tsx'
import css from './AdminWorkspace.module.css'

/** Sidebar groups; order here is the order they render in the rail. */
export type AdminTabGroup = 'overview' | 'people' | 'content' | 'system'

type Tab =
  | 'overview'
  | 'requests'
  | 'schools'
  | 'schoolRanking'
  | 'users'
  | 'experimentReview'
  | 'feedback'
  | 'website'
  | 'moderation'
  | 'modelPool'
  | 'observability'
  | 'visualMaterials'

export interface AdminWorkspaceProps {
  api: AdminApi
  /**
   * 内容管理 drives the 出卷专区's own API rather than a parallel admin one.
   *
   * The operations an operator needs on the bank — filter, verify in bulk,
   * reject, inspect anomalies — are exactly the ones that API already serves,
   * and the guard on those routes already admits SCHOOL_ADMIN and SUPER_ADMIN.
   * A second, admin-shaped copy of twelve endpoints would be a second thing to
   * keep in step for no gain.
   *
   * Optional because a stripped composition may not mount the paper host; the
   * tab is then simply not offered.
   */
  paperApi?: PaperApi
  /**
   * Feedback queue and platform-announcement client. Optional for the same
   * reason paperApi is: a stripped composition may not mount the notice host,
   * and the tabs are then not offered rather than offered and broken.
   */
  noticeApi?: NoticeApi
  /** `/physicsos/model-pool` client — absent in stripped test compositions. */
  modelPoolApi?: ModelPoolApi
  /** Cookie-authenticated platform-only Agent and retrieval diagnostics. */
  observabilityApi?: ObservabilityApi
  onModelCatalogChanged?: () => void
  generationChannelApi?: GenerationChannelApi
  visualMaterialApi?: VisualMaterialApi
  language?: 'zh' | 'en'
  languageStore?: Pick<SnapshotStore<'zh' | 'en'>, 'getSnapshot' | 'subscribe'>
  onNotify?: (notice: PhysicsosAdminNotice) => void
  /** Account and tenant scope are decided by the usage host, not this page. */
  usageApi?: UsageApi
  /** Independent v1 activity client; never reinterpret legacy UsageApi.use:view. */
  activityApi?: ActivityApi
  /** Conversation evidence and human decisions; live SUPER_ADMIN Cookie only. */
  moderationApi?: ModerationApi
  /** Platform-wide official website configuration and private feedback inbox. */
  websiteApi?: WebsiteApi
  /** Bound auth store — the role comes from the session, never the wire. */
  useAuth: <T>(selector: (state: AuthState) => T) => T
  t: (key: PhysicsosKey) => string
}

const fmtTime = (iso: string): string => {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString('zh-CN', { hour12: false })
}

const defaultModerationApi = createModerationApi()
const defaultWebsiteApi = createWebsiteApi()
const noLanguageSubscription = (): (() => void) => () => {}

export function AdminWorkspace({
  api, paperApi, noticeApi, modelPoolApi, observabilityApi, onModelCatalogChanged, generationChannelApi, visualMaterialApi, usageApi, activityApi,
  language = 'zh', languageStore, onNotify,
  moderationApi = defaultModerationApi, websiteApi = defaultWebsiteApi, useAuth, t,
}: AdminWorkspaceProps) {
  const principal = useAuth(state => state.user)
  const readLanguage = languageStore?.getSnapshot ?? (() => language)
  const currentLanguage = useSyncExternalStore(languageStore?.subscribe ?? noLanguageSubscription, readLanguage, readLanguage)
  const noticeOwner = principal === undefined ? undefined : JSON.stringify([principal.schoolId, principal.id])
  const notify = useCallback((notice: PhysicsosAdminNotice): void => {
    if (noticeOwner !== undefined) onNotify?.({ ...notice, ownerKey: noticeOwner })
  }, [onNotify, noticeOwner])
  const role = principal?.role
  /* The judging account, attributed on every review — the same identity the
     server files the ledger row under. */
  const username = principal?.username ?? 'admin'
  const [tab, setTab] = useState<Tab>('overview')
  const isSuper = role === 'SUPER_ADMIN'

  if (!isAdminRole(role)) {
    return <div className={css.root}><p className={css.empty}>{t('admin.forbidden')}</p></div>
  }

  /* Tabs are grouped rather than listed flat. A flat strip of a dozen entries
     scrolls sideways, so an operator cannot see what exists without hunting;
     four labelled groups fit in one column and name the mental model. */
  const tabs: { id: Tab; label: string; group: AdminTabGroup }[] = [
    { id: 'overview', label: t('admin.tab.overview'), group: 'overview' },
    ...(isSuper ? [
      { id: 'requests' as const, label: t('admin.tab.requests'), group: 'overview' as const },
      { id: 'schools' as const, label: t('admin.tab.schools'), group: 'overview' as const },
    ] : []),
    ...(activityApi === undefined ? [] : [{ id: 'schoolRanking' as const, label: '学校排行', group: 'overview' as const }]),
    { id: 'users' as const, label: t('admin.tab.users'), group: 'people' as const },
    ...(isSuper ? [{ id: 'moderation' as const, label: t('admin.tab.moderation'), group: 'people' as const }] : []),
    ...(isSuper || paperApi !== undefined
      ? [{ id: 'experimentReview' as const, label: t('admin.tab.experimentReview'), group: 'content' as const }]
      : []),
    ...(noticeApi === undefined ? [] : [{ id: 'feedback' as const, label: t('admin.tab.feedback'), group: 'content' as const }]),
    ...(visualMaterialApi === undefined ? [] : [{ id: 'visualMaterials' as const, label: currentLanguage === 'zh' ? '素材库' : 'Visual materials', group: 'content' as const }]),
    ...(isSuper
      ? [{ id: 'website' as const, label: t('admin.tab.website'), group: 'content' as const }]
      : []),
    ...(modelPoolApi === undefined || !isSuper
      ? []
      : [{ id: 'modelPool' as const, label: t('admin.tab.modelPool'), group: 'system' as const }]),
    ...(observabilityApi === undefined || !isSuper
      ? []
      : [{ id: 'observability' as const, label: '运行观测', group: 'system' as const }]),
  ]
  const fallback = tabs[0]
  if (fallback === undefined) throw new Error('AdminWorkspace: no tab is visible for this role')
  const active = tabs.some(item => item.id === tab) ? tab : fallback.id
  const navigationIcons: Record<Tab, ReactNode> = {
    overview: <IconChart size={18} />, requests: <IconLibrary size={18} />,
    schools: <IconLibrary size={18} />, schoolRanking: <IconChart size={18} />, users: <IconScene size={18} />,
    experimentReview: <IconVerified size={18} />, feedback: <IconAnnouncement size={18} />,
    website: <IconArchive size={18} />, moderation: <IconChatBubble size={18} />,
    modelPool: <IconComputed size={18} />, observability: <IconChart size={18} />, visualMaterials: <IconLibrary size={18} />,
  }
  const navigationTabs = tabs.map(item => ({ ...item, icon: navigationIcons[item.id] }))

  /* Empty groups drop out, so a school admin never sees a heading with
     nothing under it. */
  const groups = ([
    { key: 'overview', label: t('admin.group.overview') },
    { key: 'people', label: t('admin.group.people') },
    { key: 'content', label: t('admin.group.content') },
    { key: 'system', label: t('admin.group.system') },
  ] as const).map(spec => ({
    key: spec.key,
    label: spec.label,
    tabs: navigationTabs.filter(item => item.group === spec.key),
  }))

  return (
    <div className={css.root} data-physicsos-surface="admin">
      <AdminPage
        key={`${principal?.id}:${principal?.schoolId}:${role}`}
        title={t('admin.title')}
        tabs={navigationTabs}
        activeTab={active}
        onTabChange={setTab}
        groups={groups}
      >
        {active === 'requests' && isSuper && <RequestsTab api={api} t={t} />}
        {active === 'schools' && isSuper && <SchoolsTab api={api} t={t} />}
        {active === 'schoolRanking' && activityApi !== undefined && <AdminSchoolRanking api={activityApi} isSuper={isSuper} />}
        {active === 'overview' && <AdminOverviewTab api={api} isSuper={isSuper} t={t}
          summary={usageApi === undefined ? <AdminEmpty>{t('admin.overview.usageUnavailable')}</AdminEmpty>
            : <UsageWorkspace api={usageApi} admin t={t} />}
          audit={<AuditTab api={api} t={t} />} />}
        {active === 'users' && <AdminAccountsTab api={api} t={t} isSuper={isSuper}
          accounts={<UsersTab api={api} t={t} isSuper={isSuper} activityApi={activityApi} viewer={principal} />} />}
        {active === 'experimentReview' && <ReviewTab paperApi={paperApi} isSuper={isSuper} reviewer={username} t={t} />}
        {active === 'feedback' && noticeApi !== undefined && <FeedbackTab api={noticeApi} isSuper={isSuper} t={t} />}
        {active === 'modelPool' && modelPoolApi !== undefined && isSuper && (
          <ModelChannelsTab api={modelPoolApi} generationApi={generationChannelApi} language={currentLanguage}
            onModelCatalogChanged={onModelCatalogChanged} onNotify={notify} t={t} />
        )}
        {active === 'observability' && observabilityApi !== undefined && isSuper && (
          <AdminObservabilityTab api={observabilityApi} />
        )}
        {active === 'visualMaterials' && visualMaterialApi !== undefined && <VisualMaterialLibrary api={visualMaterialApi} language={currentLanguage} onNotify={notify} />}
        {active === 'website' && isSuper && <AdminWebsiteTab api={websiteApi} t={t} />}
        {active === 'moderation' && isSuper && <AdminModerationTab api={moderationApi} />}
      </AdminPage>
    </div>
  )
}

function ModelChannelsTab({ api, generationApi, language, onModelCatalogChanged, onNotify, t }: {
  readonly api: ModelPoolApi
  readonly generationApi: GenerationChannelApi | undefined
  readonly language: 'zh' | 'en'
  readonly onModelCatalogChanged: (() => void) | undefined
  readonly onNotify: (notice: PhysicsosAdminNotice) => void
  readonly t: (key: PhysicsosKey) => string
}) {
  const [section, setSection] = useState<'conversation' | 'visualization'>('conversation')
  if (generationApi === undefined) return <AdminModelPoolTab api={api} t={t} onModelCatalogChanged={onModelCatalogChanged} />
  return <AdminSectionTabs label={t('admin.tab.modelPool')} value={section} onChange={setSection} items={[
    { id: 'conversation', label: language === 'zh' ? '主对话通道' : 'Conversation channels' },
    { id: 'visualization', label: language === 'zh' ? '可视化与生图' : 'Visualization and images' },
  ]}>
    {section === 'conversation' ? <AdminModelPoolTab api={api} t={t} onModelCatalogChanged={onModelCatalogChanged} />
      : <AdminGenerationChannelsTab api={generationApi} language={language} onNotify={onNotify} />}
  </AdminSectionTabs>
}

function ReviewTab({ paperApi, isSuper, reviewer, t }: {
  readonly paperApi: PaperApi | undefined
  readonly isSuper: boolean
  readonly reviewer: string
  readonly t: (key: PhysicsosKey) => string
}) {
  const [section, setSection] = useState<'experiments' | 'content'>(isSuper ? 'experiments' : 'content')
  const items = [
    ...(isSuper ? [{ id: 'experiments' as const, label: t('admin.review.experiments') }] : []),
    ...(paperApi === undefined ? [] : [{ id: 'content' as const, label: t('admin.review.content') }]),
  ]
  const active = items.some(item => item.id === section) ? section : items[0]?.id
  if (active === undefined) return null
  return <AdminSectionTabs label={t('admin.review.tabs')} value={active} items={items} onChange={setSection}>
    {active === 'experiments' && isSuper ? <AdminExperimentTab t={t} />
      : paperApi === undefined ? null : <AdminContentTab api={paperApi} reviewer={reviewer} t={t} />}
  </AdminSectionTabs>
}

function FeedbackTab({ api, isSuper, t }: {
  readonly api: NoticeApi
  readonly isSuper: boolean
  readonly t: (key: PhysicsosKey) => string
}) {
  const [section, setSection] = useState<'feedback' | 'announcements'>('feedback')
  const active = section === 'announcements' && !isSuper ? 'feedback' : section
  return <AdminSectionTabs<'feedback' | 'announcements'> label={t('admin.feedback.tabs')} value={active} onChange={setSection} items={[
    { id: 'feedback', label: t('admin.tab.notice') },
    ...(isSuper ? [{ id: 'announcements' as const, label: t('admin.tab.platformNotice') }] : []),
  ]}>
    {active === 'feedback' ? <AdminNoticeTab api={api} t={t} /> : <AdminPlatformNoticeTab api={api} t={t} />}
  </AdminSectionTabs>
}

/* ---- shared bits ---- */

const useLoad = <T,>(load: () => Promise<T>, deps: readonly unknown[]) => {
  const [data, setData] = useState<T | undefined>()
  const [error, setError] = useState<string | undefined>()
  const generation = useRef(0)
  const reload = useCallback(() => {
    const request = ++generation.current
    setError(undefined); setData(undefined)
    load().then(value => { if (request === generation.current) setData(value) }).catch((reason: unknown) => {
      if (request === generation.current) setError(reason instanceof Error ? reason.message : String(reason))
    })
    /* The dep array is the caller's: `load` closes over the tab's query
       state and is expected to be recreated. */
  }, deps)
  useEffect(() => { reload(); return () => { generation.current += 1 } }, [reload])
  return { data, error, reload }
}

const Field = ({ label, children }: { label: string; children: ReactNode }) => (
  <label className={css.field}>
    <span className={css.fieldLabel}>{label}</span>
    {children}
  </label>
)

/* ---- 申请 tab (SUPER_ADMIN) ---- */

function RequestsTab({ api, t }: { api: AdminApi; t: (key: PhysicsosKey) => string }) {
  const { data, error, reload } = useLoad(
    () => api.listSchoolRequests('pending').then(r => r.requests), [api])
  const [selectedRequest, setSelectedRequest] = useState<string>()
  const [form, setForm] = useState<Record<string, string>>({})
  const [expanded, setExpanded] = useState<string | undefined>()
  const [busy, setBusy] = useState<string | undefined>()
  const [note, setNote] = useState<string | undefined>()

  const act = async (id: string, run: () => Promise<unknown>) => {
    setBusy(id); setNote(undefined)
    try { await run(); setExpanded(undefined); setForm({}); reload() }
    catch (reason) { setNote(reason instanceof Error ? reason.message : String(reason)) }
    finally { setBusy(undefined) }
  }

  /* One click is the whole happy path: an application opened by a registration
     already owns its (pending) tenant, so approval flips it active and mails
     the waiting students. The id/admin fields below are only for the legacy
     hand-entered case and for seeding a school administrator. */
  const approve = (request: SchoolRequestRow, advanced: boolean) => {
    const extra = advanced
      ? {
        ...(form.schoolId !== undefined && form.schoolId !== '' ? { schoolId: form.schoolId } : {}),
        ...(form.shortName !== undefined && form.shortName !== '' ? { shortName: form.shortName } : {}),
        ...(form.adminUsername !== undefined && form.adminUsername !== ''
          && form.adminDisplayName !== undefined && form.adminDisplayName !== ''
          && form.adminPassword !== undefined && form.adminPassword !== ''
          ? {
            adminUsername: form.adminUsername,
            adminDisplayName: form.adminDisplayName,
            adminPassword: form.adminPassword,
          }
          : {}),
      }
      : {}
    return act(request.id, async () => {
      const result = await api.approveSchoolRequest(request.id, extra)
      if (result.activated.length > 0) {
        const mailed = result.activated.filter(row => row.emailSent).length
        setNote(t('admin.requests.approvedActivated')
          .replace('{n}', String(result.activated.length))
          .replace('{m}', String(mailed)))
      }
    })
  }

  if (error !== undefined) return <p className={css.error}>{error}</p>
  if (data === undefined) return <AdminEmpty>{t('admin.loading')}</AdminEmpty>
  if (data.length === 0) return <AdminEmpty>{t('admin.empty')}</AdminEmpty>

  const selectedId = data.find(item => item.id === selectedRequest)?.id ?? data[0]?.id

  return (
    <>
      {note !== undefined && <p className={css.error}>{note}</p>}
      <h2 className={css.sectionTitle}>{t('admin.tab.requests')}</h2>
      <div className={css.detailLayout}>
        <section className={css.detailList}>
          <AdminTable minWidth={520}>
            <thead><tr><th>{t('admin.schools.field.name')}</th><th>{t('admin.contact')}</th><th>{t('admin.requestedBy')}</th><th>{t('admin.audit.time')}</th><th>{t('admin.users.actions')}</th></tr></thead>
            <tbody>{data.map(request => <tr key={request.id} data-selected={request.id === selectedId || undefined}>
              <td><button type="button" className={css.tableLink} onClick={() => { setSelectedRequest(request.id); setExpanded(undefined) }}>{request.schoolName}</button></td><td>{request.contact}</td><td>{request.requestedBy ?? t('admin.anonymous')}</td><td className={css.timeCell}>{fmtTime(request.createdAt)}</td>
              <td><button type="button" className={css.ghost} onClick={() => { setSelectedRequest(request.id); setExpanded(undefined) }}>{t('admin.users.select')}</button></td>
            </tr>)}</tbody>
          </AdminTable>
        </section>
        {data.filter(request => request.id === selectedId).map((request: SchoolRequestRow) => (
          <AdminCard key={request.id} className={css.detailPane}>
            <AdminCardHead>
              <div>
                <AdminCardTitle>{request.schoolName}</AdminCardTitle>
                <AdminCardMeta>
                  {t('admin.contact')}: {request.contact} · {fmtTime(request.createdAt)}
                  {' · '}{t('admin.requestedBy')}: {request.requestedBy === null
                    ? t('admin.anonymous') : request.requestedBy}
                </AdminCardMeta>
              </div>
              <AdminCardActions>
                <button
                  type="button" className={css.primary}
                  disabled={busy === request.id}
                  data-testid="approve-school-request"
                  onClick={() => { void approve(request, false) }}
                >
                  {t('admin.requests.approve')}
                </button>
                <button
                  type="button" className={css.ghost}
                  disabled={busy === request.id}
                  onClick={() => { setExpanded(expanded === request.id ? undefined : request.id) }}
                >
                  {t('admin.requests.advanced')}
                </button>
                <button
                  type="button" className={css.ghost}
                  disabled={busy === request.id}
                  onClick={() => { void act(request.id, () => api.rejectSchoolRequest(request.id, form[`reason:${request.id}`])) }}
                >
                  {t('admin.requests.reject')}
                </button>
              </AdminCardActions>
            </AdminCardHead>
            {request.applicants.length > 0 && (
              <AdminCardMeta data-testid="school-request-applicants">
                {t('admin.requests.waiting').replace('{n}', String(request.pendingCount))}
                {': '}
                {request.applicants.map(row => `${row.displayName}(${row.username})`).join('、')}
              </AdminCardMeta>
            )}
            {expanded === request.id && (
              <div className={css.form}>
                <Field label={t('admin.requests.field.schoolId')}>
                  <input className={css.input} value={form.schoolId ?? ''} placeholder="GUIZHOU-XX"
                    onChange={(e) => { setForm(f => ({ ...f, schoolId: e.target.value })) }} />
                </Field>
                <Field label={t('admin.requests.field.shortName')}>
                  <input className={css.input} value={form.shortName ?? ''}
                    onChange={(e) => { setForm(f => ({ ...f, shortName: e.target.value })) }} />
                </Field>
                <Field label={t('admin.requests.field.adminUsername')}>
                  <input className={css.input} value={form.adminUsername ?? ''}
                    onChange={(e) => { setForm(f => ({ ...f, adminUsername: e.target.value })) }} />
                </Field>
                <Field label={t('admin.requests.field.adminDisplayName')}>
                  <input className={css.input} value={form.adminDisplayName ?? ''}
                    onChange={(e) => { setForm(f => ({ ...f, adminDisplayName: e.target.value })) }} />
                </Field>
                <Field label={t('admin.requests.field.adminPassword')}>
                  <input className={css.input} type="password" value={form.adminPassword ?? ''}
                    onChange={(e) => { setForm(f => ({ ...f, adminPassword: e.target.value })) }} />
                </Field>
                <button
                  type="button" className={css.primary}
                  disabled={busy === request.id}
                  onClick={() => { void approve(request, true) }}
                >
                  {t('admin.confirm.submit')}
                </button>
              </div>
            )}
          </AdminCard>
        ))}
      </div>
    </>
  )
}

/* ---- 学校 tab (SUPER_ADMIN) ---- */

interface AdminSchoolRow {
  id: string
  name: string
  shortName?: string
  status: 'active' | 'disabled'
}

function SchoolsTab({ api, t }: { api: AdminApi; t: (key: PhysicsosKey) => string }) {
  const { data, error, reload } = useLoad(
    () => api.listSchools().then(r => r.schools as AdminSchoolRow[]), [api])
  const [form, setForm] = useState({ id: '', name: '', shortName: '' })
  const [note, setNote] = useState<string | undefined>()
  const [creating, setCreating] = useState(false)

  if (error !== undefined) return <p className={css.error}>{error}</p>
  if (data === undefined) return <AdminEmpty>{t('admin.loading')}</AdminEmpty>

  return (
    <>
      {note !== undefined && <p className={css.error}>{note}</p>}
      <h2 className={css.sectionTitle}>{t('admin.tab.schools')}</h2>
      <details className={css.createDisclosure}>
        <summary>{t('admin.schools.create')}</summary>
        <div className={css.formRow}>
          <input className={css.input} placeholder={t('admin.schools.field.id')}
            value={form.id} onChange={(e) => { setForm(f => ({ ...f, id: e.target.value })) }} />
          <input className={css.input} placeholder={t('admin.schools.field.name')}
            value={form.name} onChange={(e) => { setForm(f => ({ ...f, name: e.target.value })) }} />
          <input className={css.input} placeholder={t('admin.requests.field.shortName')}
            value={form.shortName} onChange={(e) => { setForm(f => ({ ...f, shortName: e.target.value })) }} />
          <button
            type="button" className={css.primary} disabled={creating}
            onClick={() => {
              setCreating(true); setNote(undefined)
              api.createSchool({ id: form.id, name: form.name, ...(form.shortName === '' ? {} : { shortName: form.shortName }) })
                .then(() => { setForm({ id: '', name: '', shortName: '' }); reload() })
                .catch((reason: unknown) => { setNote(reason instanceof Error ? reason.message : String(reason)) })
                .finally(() => { setCreating(false) })
            }}
          >
            {t('admin.confirm.submit')}
          </button>
        </div>
      </details>
      {data.length === 0 && <AdminEmpty>{t('admin.empty')}</AdminEmpty>}
      {data.length > 0 && <AdminTable minWidth={540}>
        <thead><tr><th>{t('admin.schools.field.name')}</th><th>{t('admin.schools.field.id')}</th><th>{t('admin.requests.field.shortName')}</th><th>{t('admin.users.status')}</th><th>{t('admin.users.actions')}</th></tr></thead>
        <tbody>{data.map(school => <tr key={school.id}>
          <td>{school.name}</td><td><code>{school.id}</code></td><td>{school.shortName ?? '—'}</td><td><span className={school.status === 'active' ? css.badgeActive : css.badgeRevoked}>{t(school.status === 'active' ? 'admin.schools.status.active' : 'admin.schools.status.disabled')}</span></td>
          <td><button type="button" className={school.status === 'active' ? css.danger : css.ghost} onClick={() => {
            setNote(undefined)
            api.setSchoolStatus(school.id, school.status === 'active' ? 'disabled' : 'active').then(reload).catch((reason: unknown) => { setNote(reason instanceof Error ? reason.message : String(reason)) })
          }}>{t(school.status === 'active' ? 'admin.schools.disable' : 'admin.schools.enable')}</button></td>
        </tr>)}</tbody>
      </AdminTable>}
    </>
  )
}

/* ---- 用户 tab ---- */

function UsersTab({ api, t, isSuper, activityApi, viewer }: { api: AdminApi; t: (key: PhysicsosKey) => string; isSuper: boolean; activityApi: ActivityApi | undefined; viewer: AuthUser | undefined }) {
  const [q, setQ] = useState('')
  const [roleFilter, setRoleFilter] = useState('')
  const { data, error, reload } = useLoad(
    () => api.listUsers({ ...(roleFilter === '' ? {} : { role: roleFilter }), ...(q === '' ? {} : { q }) }).then(r => r.users),
    [api, q, roleFilter])
  const [form, setForm] = useState({ schoolId: '', username: '', displayName: '', password: '', role: 'STUDENT' })
  const [selected, setSelected] = useState<string>()
  const [resetFor, setResetFor] = useState<string>()
  const [newPassword, setNewPassword] = useState('')
  const [note, setNote] = useState<string>()
  const [busy, setBusy] = useState(false)
  const run = (job: () => Promise<unknown>): void => {
    if (busy) return
    setBusy(true); setNote(undefined)
    job().then(reload).catch((reason: unknown) => {
      setNote(reason instanceof Error ? reason.message : String(reason))
    }).finally(() => { setBusy(false) })
  }
  const userKey = (user: AdminUserRow): string => `${user.schoolId}:${user.username}`
  const avatarFor = (user: AdminUserRow): string | undefined => viewer?.schoolId === user.schoolId && viewer.username === user.username ? viewer.avatarUrl : user.avatarUrl
  const current = data?.find(user => userKey(user) === selected) ?? data?.[0]
  if (error !== undefined) return <p className={css.error} role="alert">{error}</p>
  return <>
    <h2 className={css.sectionTitle}>{t('admin.tab.users')}</h2>
    {note !== undefined && <p className={css.error} role="alert">{note}</p>}
    <details className={css.createDisclosure}>
      <summary>{t('admin.users.create')}</summary>
      <div className={css.formRow}>
        {isSuper && <input className={css.input} aria-label={t('admin.schools.field.id')} placeholder={t('admin.schools.field.id')} value={form.schoolId} onChange={(e) => { setForm(f => ({ ...f, schoolId: e.target.value })) }} />}
        <input className={css.input} aria-label={t('admin.users.field.username')} placeholder={t('admin.users.field.username')} value={form.username} onChange={(e) => { setForm(f => ({ ...f, username: e.target.value })) }} />
        <input className={css.input} aria-label={t('admin.users.field.displayName')} placeholder={t('admin.users.field.displayName')} value={form.displayName} onChange={(e) => { setForm(f => ({ ...f, displayName: e.target.value })) }} />
        <input className={css.input} type="password" autoComplete="new-password" aria-label={t('admin.users.field.password')} placeholder={t('admin.users.field.password')} value={form.password} onChange={(e) => { setForm(f => ({ ...f, password: e.target.value })) }} />
        <GlassSelect className={css.select} value={form.role} ariaLabel={t('admin.users.field.role')} testId="user-role"
          options={[{ value: 'STUDENT', label: t('role.STUDENT') }, { value: 'TEACHER', label: t('role.TEACHER') }, ...isSuper ? [{ value: 'SCHOOL_ADMIN', label: t('role.SCHOOL_ADMIN') }] : []]}
          onChange={(role) => { setForm(f => ({ ...f, role })) }} />
        <button type="button" className={css.primary} disabled={busy} onClick={() => {
          run(() => api.createUser({ ...(form.schoolId === '' ? {} : { schoolId: form.schoolId }), username: form.username, displayName: form.displayName, password: form.password, role: form.role as 'STUDENT' | 'TEACHER' | 'SCHOOL_ADMIN' }).then(() => { setForm(f => ({ ...f, username: '', displayName: '', password: '' })) }))
        }}>{t('admin.confirm.submit')}</button>
      </div>
    </details>
    <div className={css.detailLayout}>
      <section className={css.detailList}>
        <AdminToolbar>
          <input className={css.input} aria-label={t('admin.users.search')} placeholder={t('admin.users.search')} value={q} onChange={(e) => { setQ(e.target.value) }} />
          <GlassSelect className={css.select} value={roleFilter} ariaLabel={t('admin.users.role.all')} testId="role-filter"
            options={[{ value: '', label: t('admin.users.role.all') }, { value: 'STUDENT', label: t('role.STUDENT') }, { value: 'TEACHER', label: t('role.TEACHER') }, { value: 'SCHOOL_ADMIN', label: t('role.SCHOOL_ADMIN') }, ...isSuper ? [{ value: 'SUPER_ADMIN', label: t('role.SUPER_ADMIN') }] : []]} onChange={setRoleFilter} />
        </AdminToolbar>
        {data === undefined ? <AdminEmpty>{t('admin.loading')}</AdminEmpty> : data.length === 0 ? <AdminEmpty>{t('admin.empty')}</AdminEmpty> : <AdminTable minWidth={560}>
          <thead><tr><th>{t('admin.users.field.username')}</th><th>{t('admin.users.field.displayName')}</th><th>{t('admin.schools.field.name')}</th><th>{t('admin.users.field.role')}</th><th>{t('admin.users.status')}</th><th>{t('admin.users.actions')}</th></tr></thead>
          <tbody>{data.map(user => <tr key={userKey(user)}
            data-selected={current !== undefined && userKey(current) === userKey(user) || undefined}>
            <td><button type="button" className={`${css.tableLink} ${css.userIdentity}`} aria-label={user.username} onClick={() => { setSelected(userKey(user)); setResetFor(undefined); setNewPassword('') }}><ActivityAvatar url={avatarFor(user)} label={user.displayName} /><span>{user.username}</span></button></td>
            <td>{user.displayName}</td><td>{user.schoolName}</td><td><span className={css.action}>{t(`role.${user.role}`)}</span></td>
            <td><span className={user.status === 'active' ? css.badgeActive : css.badgeRevoked}>{t(user.status === 'active' ? 'admin.schools.status.active' : 'admin.schools.status.disabled')}</span></td>
            <td><button type="button" className={css.ghost} aria-label={`${t('admin.users.select')} ${user.username}`} onClick={() => { setSelected(userKey(user)); setResetFor(undefined); setNewPassword('') }}>···</button></td>
          </tr>)}</tbody>
        </AdminTable>}
      </section>
      {current !== undefined && <AdminCard key={userKey(current)} className={css.detailPane}>
        <div className={css.userDetailsHeading}><ActivityAvatar url={avatarFor(current)} label={current.displayName} /><AdminCardTitle as="h2">{t('admin.users.details')}</AdminCardTitle></div>
        <dl className={css.detailFields}>
          <div><dt>{t('admin.users.field.displayName')}</dt><dd>{current.displayName}</dd></div>
          <div><dt>{t('admin.users.field.username')}</dt><dd>{current.username}</dd></div>
          <div><dt>{t('admin.users.field.role')}</dt><dd>{t(`role.${current.role}`)}</dd></div>
          <div><dt>{t('admin.schools.field.name')}</dt><dd>{current.schoolName}</dd></div>
          <div><dt>{t('admin.users.status')}</dt><dd>{t(current.status === 'active' ? 'admin.schools.status.active' : 'admin.schools.status.disabled')}</dd></div>
        </dl>
        <p className={css.cardMeta}>{t('admin.users.scope')}</p>
        {activityApi === undefined ? <p className={css.note}>使用统计服务尚未接入；不以旧版页面进入次数替代有效使用。</p> : <AdminUserActivity api={activityApi} schoolId={current.schoolId} username={current.username} status={current.status} />}
        {current.role !== 'SUPER_ADMIN' && <>
          <AdminCardActions className={css.detailActions}>
            <button type="button" className={current.status === 'active' ? css.danger : css.ghost} disabled={busy} onClick={() => { run(() => api.setUserStatus(current.schoolId, current.username, current.status === 'active' ? 'disabled' : 'active')) }}>{t(current.status === 'active' ? 'admin.users.disable' : 'admin.users.enable')}</button>
            <button type="button" className={css.ghost} disabled={busy} onClick={() => { setResetFor(resetFor === userKey(current) ? undefined : userKey(current)); setNewPassword('') }}>{t('admin.users.reset')}</button>
            <button type="button" className={css.ghost} disabled={busy} onClick={() => { run(() => api.revokeUserSessions(current.schoolId, current.username)) }}>{t('admin.users.revoke')}</button>
          </AdminCardActions>
          {resetFor === userKey(current) && <div className={css.formRow}>
            <input className={css.input} type="password" autoComplete="new-password" aria-label={t('admin.users.field.newPassword')} placeholder={t('admin.users.field.newPassword')} value={newPassword} onChange={(e) => { setNewPassword(e.target.value) }} />
            <button type="button" className={css.primary} disabled={busy || newPassword === ''} onClick={() => { run(() => api.resetUserPassword(current.schoolId, current.username, newPassword).then(() => { setResetFor(undefined); setNewPassword('') })) }}>{t('admin.confirm.submit')}</button>
          </div>}
        </>}
      </AdminCard>}
    </div>
  </>
}

/* ---- 审计 tab ---- */

function AuditTab({ api, t }: { api: AdminApi; t: (key: PhysicsosKey) => string }) {
  const { data, error } = useLoad(() => api.listAudit({ limit: 200 }).then(r => r.events), [api])
  const [query, setQuery] = useState('')
  if (error !== undefined) return <p className={css.error} role="alert">{error}</p>
  if (data === undefined) return <AdminEmpty>{t('admin.loading')}</AdminEmpty>
  const rows = data.filter(event => `${event.actorKey} ${event.action} ${event.target} ${event.schoolId}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  return <>
    <AdminToolbar><input className={css.input} type="search" aria-label={t('admin.audit.search')} placeholder={t('admin.audit.search')} value={query} onChange={(event) => { setQuery(event.target.value) }} /></AdminToolbar>
    {rows.length === 0 ? <AdminEmpty>{t('admin.empty')}</AdminEmpty> : <AdminTable minWidth={680}>
      <thead><tr><th>{t('admin.audit.time')}</th><th>{t('admin.audit.actor')}</th><th>{t('admin.audit.action')}</th><th>{t('admin.audit.target')}</th><th>{t('admin.schools.field.name')}</th><th>{t('admin.audit.detail')}</th></tr></thead>
      <tbody>{rows.map((event: AuditEventRow) => <tr key={event.id}>
        <td className={css.timeCell}>{fmtTime(event.createdAt)}</td><td>{event.actorKey}</td>
        <td><code className={css.action}>{event.action}</code></td><td>{event.target}</td><td>{event.schoolId}</td>
        <td>{event.detail === undefined ? '—' : <details className={css.auditDetail}><summary>{t('admin.audit.detail')}</summary><pre>{JSON.stringify(event.detail, null, 2)}</pre></details>}</td>
      </tr>)}</tbody>
    </AdminTable>}
  </>
}
