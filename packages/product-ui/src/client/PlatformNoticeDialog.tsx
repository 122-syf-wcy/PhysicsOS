/** Account-scoped PhysicsOS platform notice. */

import { useEffect, useId, useState, type ReactNode } from 'react'
import { IconCloseOutlineMedium, MarkdownText } from '@physicsos/ui-kit'
import type { SnapshotStore } from './runtime-compat.ts'
import type { InjectFace, PropsLocale } from '../view-props.ts'

import type { AuthState } from './auth-store.ts'
import { markdownLabels } from './markdown-labels.ts'
import type { NoticeApi, PlatformNoticeRow } from './notice-api.ts'
import css from './PlatformDialog.module.css'
import { useModalFocus } from './use-modal-focus.ts'

export interface PlatformNoticeDialogInjected {
  readonly api: NoticeApi
  readonly openRequest?: number
  readonly hooks: {
    readonly auth: SnapshotStore<AuthState>
  }
}

export type PlatformNoticeDialogProps =
  InjectFace<PlatformNoticeDialogInjected>
  & PropsLocale<'physicsos'>

export function PlatformNoticeDialog({
  api, useAuth, t, openRequest = 0,
}: PlatformNoticeDialogProps): ReactNode {
  const account = useAuth(state => state.status === 'authed' && state.user
    ? JSON.stringify([state.user.schoolId, state.user.id]) : undefined)
  return account === undefined ? null : <NoticeAccount key={account} api={api} t={t} openRequest={openRequest} />
}

type NoticeProps = Pick<PlatformNoticeDialogProps, 'api' | 't'>

function NoticeAccount({ api, t, openRequest }: NoticeProps & { openRequest: number }): ReactNode {
  const [visit, setVisit] = useState(() => ({ id: 0, initialRequest: openRequest }))

  useEffect(() => {
    // History navigation can restore this document without remounting React.
    const restore = (event: PageTransitionEvent): void => {
      if (event.persisted) setVisit(value => ({ id: value.id + 1, initialRequest: openRequest }))
    }
    window.addEventListener('pageshow', restore)
    return () => window.removeEventListener('pageshow', restore)
  }, [openRequest])

  return <NoticeForVisit key={`${visit.id}:${openRequest}`} api={api} t={t} manual={openRequest !== visit.initialRequest} />
}

type NoticePanel = { kind: 'loading' | 'empty' | 'failed' }
  | { kind: 'notice'; notice: PlatformNoticeRow; read: boolean }

function NoticeForVisit({ api, t, manual }: NoticeProps & { manual: boolean }): ReactNode {
  const titleId = useId()
  const [panel, setPanel] = useState<NoticePanel | undefined>(manual ? { kind: 'loading' } : undefined)
  const [dismissed, setDismissed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [error, setError] = useState<string | undefined>()
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (dismissed) return
    let live = true
    void api.getPlatformNotice().then(
      ({ notice, acknowledgedVersion }) => {
        if (!live) return
        const read = acknowledgedVersion === notice?.version
        if (notice?.enabled && (manual || !read)) setPanel({ kind: 'notice', notice, read })
        else if (manual) setPanel({ kind: 'empty' })
      },
      () => { if (live && manual) setPanel({ kind: 'failed' }) },
    )
    return () => { live = false }
  }, [api, manual, attempt, dismissed])

  const close = (): void => { setDismissed(true) }
  const panelRef = useModalFocus<HTMLElement>(panel !== undefined && !dismissed, close)

  if (!panel || dismissed) return null
  const hasNotice = panel.kind === 'notice'
  const heading = t('admin.platformNotice.title')

  const acknowledge = async (): Promise<void> => {
    if (panel.kind !== 'notice' || panel.read || saving) return
    setSaving(true)
    setError(undefined)
    try {
      const receipt = await api.ackPlatformNotice(panel.notice.version)
      if (receipt.acknowledgedVersion !== panel.notice.version) throw new Error(t('platformNotice.error'))
      close()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('platformNotice.error'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className={css.backdrop} data-physicsos-platform-notice="">
      <section
        className={`${css.dialog} ${css.noticeDialog}`}
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <header className={`${css.header} ${css.noticeHeader}`}>
          <div>
            {hasNotice && <p className={css.eyebrow}>
              {heading}{panel.read ? ` · ${t('platformNotice.readStatus')}` : ''}
            </p>}
            <h2 id={titleId} className={css.title}>{hasNotice ? panel.notice.title : heading}</h2>
          </div>
          <button
            type="button"
            className={`${css.iconButton} ${css.noticeClose}`}
            aria-label={t('platformNotice.close')}
            title={t('platformNotice.close')}
            onClick={close}
          >
            <IconCloseOutlineMedium size={18} />
          </button>
        </header>
        <div className={css.noticeContent} tabIndex={0} role="region" aria-labelledby={titleId}>
          {hasNotice ? (
            <div className={`${css.copy} ${css.noticeCopy}`}>
              <MarkdownText text={panel.notice.body} labels={markdownLabels(t)} />
            </div>
          ) : (
            <p className={css.hint} role={panel.kind === 'failed' ? 'alert' : 'status'}>
              {t(panel.kind === 'empty' ? 'platformNotice.empty' : panel.kind === 'failed' ? 'platformNotice.loadError' : 'notice.loading')}
            </p>
          )}
          {error !== undefined && <p className={css.error} role="alert">{error}</p>}
          {hasNotice && !panel.read && (
            <div className={css.actions}>
              <button type="button" className={css.primary} disabled={saving} onClick={() => { void acknowledge() }}>
                {saving ? t('platformNotice.saving') : t('platformNotice.read')}
              </button>
            </div>
          )}
          {panel.kind === 'failed' && (
            <div className={css.actions}>
              <button type="button" className={css.ghost} onClick={() => {
                setPanel({ kind: 'loading' })
                setAttempt(value => value + 1)
              }}>{t('platformNotice.retry')}</button>
            </div>
          )}
        </div>
      </section>
    </div>
  )
}

/**
 * Keep the upstream Harness onboarding ledger occupied forever.
 *
 * `settings.onboarding` renders only the first incomplete step. PhysicsOS
 * owns model configuration server-side, so neither the upstream developer
 * notice nor its API-key setup step belongs in the product. Returning null
 * without calling `complete` is the only seam that suppresses both without
 * editing the upstream package.
 */
export function UpstreamOnboardingSink(): null {
  return null
}
