import { useEffect, useRef, useState } from 'react'
import { IconPlayOutlineRegular, IconRefreshOutlineRegular } from '@physicsos/ui-kit'
import { IconPhysicsLab } from '@product/icons/physics-icons.tsx'
import { visualizationError, type VisualizationJob } from '../api/python-learning.ts'
import type { PythonSessionModel } from '../agent/python-model.ts'
import { normalizePhoto } from '../kernel/photo.ts'
import { VisualizationLinks } from './VisualizationWorkView.tsx'
import css from './VisualizationTasks.module.css'

const labels: Record<VisualizationJob['status'], string> = {
  queued: '已排队', running: '正在搭建', needs_input: '待补充条件', candidate: '已生成候选演示',
  validating: '正在校验', ready: '演示已就绪', failed: '生成失败', cancelled: '已取消', superseded: '已被新任务替代',
}
const stageLabels: Record<string, string> = { reading: '正在读题', designing: '正在设计步骤', authoring: '正在搭建', building: '正在编译', candidate: '已生成候选演示', validating: '正在校验' }

export function VisualizationJobCard({ job, agent, opened, onOpen, readOnly }: {
  job: VisualizationJob; agent: PythonSessionModel; opened: boolean; onOpen: (versionId: string) => void; readOnly: boolean
}) {
  const [text, setText] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const inFlight = useRef<AbortController>()
  useEffect(() => () => inFlight.current?.abort(), [])
  const active = !['ready', 'failed', 'cancelled', 'superseded'].includes(job.status)
  const label = job.status === 'running' ? (stageLabels[job.stage] ?? labels.running) : labels[job.status]
  const step = job.status === 'validating' || job.status === 'candidate' || /validat|candidate|verif|校验/.test(job.stage) ? 2
    : job.status === 'queued' || job.status === 'needs_input' || /^(?:reading|analyzing|intake)$/.test(job.stage) ? 0
    : job.status === 'running' ? 1 : 2

  const act = async (action: 'cancel' | 'refresh' | 'supplement' | 'resume'): Promise<void> => {
    if (inFlight.current) return
    const controller = new AbortController()
    inFlight.current = controller
    setBusy(true); setError('')
    try {
      if (action === 'supplement') {
        const attachmentIds: string[] = []
        for (const file of files) {
          const uploaded = await agent.api.upload(await normalizePhoto(file), controller.signal)
          attachmentIds.push(uploaded.id)
        }
        if (controller.signal.aborted) return
        await agent.updateVisualization(job, { text: text.trim(), attachmentIds })
        if (!controller.signal.aborted) { setText(''); setFiles([]) }
      } else if (action === 'resume') {
        await agent.api.resumeVisualization(job.id, controller.signal)
        if (!controller.signal.aborted) await agent.refreshVisualizationJobs(job.sessionId)
      } else await agent.updateVisualization(job, action)
    } catch (reason) {
      if (!controller.signal.aborted) setError(visualizationError(reason))
    } finally {
      inFlight.current = undefined
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  return <article className={css.job} data-visualization-job={job.id} data-status={job.status} aria-label={`${job.title} · ${label}`}>
    <div className={css.jobHeader}>
      <span className={css.jobIcon} aria-hidden="true"><IconPhysicsLab size={20} /></span>
      <div className={css.heading}><strong>{job.title || '物理演示'}</strong><span role="status">{job.renderer === 'threejs' && 'Three.js 作品 · '}{label}</span></div>
      {active && !readOnly && <button type="button" className={css.quiet} disabled={busy} onClick={() => { void act('cancel') }}>取消生成</button>}
    </div>
    {job.message && <p className={css.message}>{job.message}</p>}
    {active && <ol className={css.steps} aria-label="生成进度">{['读题', '搭建', '校验'].map((label, i) => (
      <li key={label} data-done={i < step} aria-current={i === step ? 'step' : undefined}>{label}</li>
    ))}</ol>}
    {job.status === 'needs_input' && !readOnly && <form className={css.supplement} onSubmit={e => { e.preventDefault(); if (text.trim()) void act('supplement') }}>
      <label>补充条件<textarea value={text} rows={2} maxLength={4000} disabled={busy} onChange={e => setText(e.currentTarget.value)} /></label>
      <div className={css.actions}>
        <label className={css.fileLabel}>附加题图或文件<input type="file" multiple disabled={busy} accept="image/*,.pdf,.txt,.md,.csv,.json" onChange={e => {
          const next = Array.from(e.currentTarget.files ?? [])
          e.currentTarget.value = ''
          if (next.length > 8 || next.some(file => file.size > 20 * 1024 * 1024)) { setError('最多附加 8 个文件，每个文件不超过 20 MB。'); return }
          setFiles(next); setError('')
        }} /></label>
        <button type="submit" className={css.primary} disabled={busy || !text.trim()}>提交补充</button>
      </div>
      {files.length > 0 && <span className={css.hint}>{files.map(file => file.name).join('、')} <button type="button" className={css.quiet} disabled={busy} onClick={() => setFiles([])}>移除附件</button></span>}
    </form>}
    {job.status === 'ready' && job.versionId && <div className={css.actions}>
      <button type="button" className={css.primary} aria-pressed={opened} onClick={() => onOpen(job.versionId!)}><IconPlayOutlineRegular size={14} />{opened ? '演示已打开' : '打开演示'}</button>
      <VisualizationLinks versionId={job.versionId} />
    </div>}
    {job.canResume && !readOnly && <div className={css.actions}>
      <button type="button" className={css.primary} disabled={busy} onClick={() => { void act('resume') }}><IconRefreshOutlineRegular size={14} />继续生成</button>
    </div>}
    {(active || job.status === 'failed' || (job.status === 'ready' && !job.versionId)) && <button type="button" className={css.refresh} aria-label="刷新任务状态" title="刷新任务状态" disabled={busy} onClick={() => { void act('refresh') }}><IconRefreshOutlineRegular size={14} /></button>}
    {error && <p className={css.error} role="alert">{error}</p>}
  </article>
}
