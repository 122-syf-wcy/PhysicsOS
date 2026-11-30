import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { IconChevronLeftOutlineRegular, IconCodeOutlineRegular, IconCopyOutlineRegular, IconFullscreenOutlineRegular, IconUsersOutlineRegular, writeClipboard } from '@physicsos/ui-kit'
import { visualizationError, type PythonLearningApi, type VisualizationGrant, type VisualizationWork } from '../api/python-learning.ts'
import { visualizationHref } from '../navigation.ts'
import { VisualizationSourceView, visualizationSourceHref } from '../visualizations/VisualizationSourceView.tsx'
import css from './VisualizationTasks.module.css'

const Player = lazy(async () => ({ default: (await import('../visualizations/VisualizationPlayer.tsx')).VisualizationPlayer }))

export function VisualizationLinks({ versionId, projection = false }: { versionId: string; projection?: boolean }) {
  const [copy, setCopy] = useState<'done' | 'manual'>()
  const href = visualizationHref(versionId)
  return <>
    <button type="button" className={css.quiet} title="私有链接，不会授予访问权限" onClick={() => { void writeClipboard(href).then(ok => setCopy(ok ? 'done' : 'manual')) }}><IconCopyOutlineRegular size={14} />{copy === 'done' ? '已复制私链' : '复制私有链接'}</button>
    {!projection && <a className={css.quiet} target="_blank" rel="noopener noreferrer" href={href}><IconFullscreenOutlineRegular size={14} />独立投影</a>}
    {copy === 'manual' && <label className={css.manualCopy}>请手动复制私有链接<input value={href} readOnly onFocus={e => e.currentTarget.select()} /></label>}
  </>
}

function WorkGrants({ api, versionId }: { api: PythonLearningApi; versionId: string }) {
  const [accountId, setAccountId] = useState('')
  const [days, setDays] = useState(7)
  const [grants, setGrants] = useState<VisualizationGrant[]>([])
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const request = useRef<AbortController>()

  const update = async (op: 'load' | 'add' | { revoke: string }): Promise<void> => {
    if (request.current) return
    const controller = new AbortController()
    request.current = controller
    setBusy(true); setError('')
    try {
      if (op === 'add') {
        await api.grantVisualization(versionId, accountId.trim(), new Date(Date.now() + days * 86_400_000).toISOString(), controller.signal)
        if (!controller.signal.aborted) setAccountId('')
      } else if (op !== 'load') await api.revokeVisualizationGrant(versionId, op.revoke, controller.signal)
      const next = await api.visualizationGrants(versionId, controller.signal)
      if (!controller.signal.aborted) setGrants(next)
    } catch (reason) {
      if (!controller.signal.aborted) { setGrants([]); setError(visualizationError(reason)) }
    } finally {
      if (!controller.signal.aborted) { request.current = undefined; setBusy(false) }
    }
  }
  useEffect(() => {
    void update('load')
    return () => { request.current?.abort(); request.current = undefined }
  }, [api, versionId])

  return <section className={css.grants} aria-label="指定账号只读授权">
    <form onSubmit={e => { e.preventDefault(); if (accountId.trim()) void update('add') }}>
      <label>同校账号 ID<input value={accountId} maxLength={200} required onChange={e => setAccountId(e.currentTarget.value)} /></label>
      <label>有效期<select value={days} onChange={e => setDays(Number(e.currentTarget.value))}>
        {[1, 7, 30].map(day => <option value={day} key={day}>{day} 天</option>)}
      </select></label>
      <button type="submit" className={css.primary} disabled={busy || !accountId.trim()}>授予只读访问</button>
    </form>
    {busy && <p role="status">正在同步授权…</p>}
    {grants.filter(grant => !grant.revokedAt && Date.parse(grant.expiresAt) > Date.now()).map(grant => <div className={css.grantRow} key={grant.id}>
      <span>{grant.accountId} · 至 {new Date(grant.expiresAt).toLocaleDateString()}</span>
      <button type="button" className={css.quiet} disabled={busy} onClick={() => { void update({ revoke: grant.id }) }}>撤销授权</button>
    </div>)}
    {error && <p className={css.error} role="alert">{error} <button type="button" className={css.quiet} disabled={busy} onClick={() => { void update('load') }}>刷新授权</button></p>}
  </section>
}

export function VisualizationWorkView({ api, versionId, jobId, onClose, projection = false }: {
  api: PythonLearningApi; versionId: string; jobId?: string; onClose: () => void; projection?: boolean
}) {
  // A version/account change unmounts the entire private subtree, even before its next GET resolves.
  return <WorkReader key={JSON.stringify([versionId, jobId])} {...{ api, versionId, jobId, onClose, projection }} />
}

function WorkReader({ api, versionId, jobId, onClose, projection }: {
  api: PythonLearningApi; versionId: string; jobId?: string; onClose: () => void; projection: boolean
}) {
  const [work, setWork] = useState<VisualizationWork>()
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [manage, setManage] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    void api.visualizationWork(versionId, controller.signal).then(result => {
      if (controller.signal.aborted) return
      if (jobId && result.jobId !== jobId) { setError('演示版本不匹配，请重新打开。'); return }
      setWork(result)
    }).catch(reason => { if (!controller.signal.aborted) setError(visualizationError(reason)) })
    return () => controller.abort()
  }, [api, versionId, jobId, attempt])

  const launchCode = useCallback((signal: AbortSignal) => api.visualizationPlayback(versionId, signal), [api, versionId])
  const sourceMode = projection && typeof window !== 'undefined' && new URLSearchParams(window.location.hash.split('?', 2)[1]).get('view') === 'source'
  const sourceAllowed = work?.code?.canReadSource === true
  const canShare = !sourceMode && work?.canShare && !work.superseded
  return <section className={css.work} aria-label={sourceMode ? '私有源码' : projection ? '独立演示' : '对话实验'} data-visualization-view={projection ? 'projection' : 'split'}>
    <header className={css.workHead}>
      <button type="button" className={css.back} onClick={onClose}><IconChevronLeftOutlineRegular size={16} />{projection ? '返回工作台' : '返回对话'}</button>
      {work && <div className={css.actions}>
        {!sourceMode && <VisualizationLinks versionId={versionId} projection={projection} />}
        {!sourceMode && sourceAllowed && <a className={css.quiet} href={visualizationSourceHref(versionId)} target="_blank" rel="noopener noreferrer">
          <IconCodeOutlineRegular size={14} />查看源码
        </a>}
        {canShare && <button type="button" className={css.quiet} aria-expanded={manage} onClick={() => setManage(value => !value)}><IconUsersOutlineRegular size={15} />授权账号</button>}
      </div>}
    </header>
    {canShare && manage && <WorkGrants api={api} versionId={versionId} />}
    {error ? <div className={css.workNotice} role="alert"><p>{error}</p><button type="button" className={css.quiet} onClick={() => { setError(''); setAttempt(n => n + 1) }}>重新加载</button></div>
      : !work ? <p className={css.workNotice} role="status">正在读取演示…</p>
        : sourceMode ? sourceAllowed ? <VisualizationSourceView api={api} work={work} />
          : <div className={css.workNotice} role="alert"><p>内容不可用，或当前账号没有访问权限。</p><a className={css.quiet} href={visualizationHref(versionId)}>返回演示</a></div>
          : <div className={css.playerHost}><Suspense fallback={<p className={css.workNotice} role="status">正在加载播放器…</p>}>
            <Player lesson={work.lesson} title={work.title} versionId={work.versionId} onClose={onClose} codePlayback={work.code ? launchCode : undefined}
              origin={work.problemRef ? { revision: work.problemRef.revision, facts: work.originalFacts, isOriginal: work.isOriginal, superseded: work.superseded } : undefined} />
          </Suspense></div>}
  </section>
}
