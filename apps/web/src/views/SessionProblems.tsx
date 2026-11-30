import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Button, IconRefreshOutlineRegular, Modal } from '@physicsos/ui-kit'
import type { PythonSessionModel, SessionView } from '../agent/python-model.ts'
import { ProductHttpError } from '../api/http.ts'
import { problemError, type ProblemContext, type ProblemCorrection, type ProblemRef, type SessionProblem } from '../api/python-learning.ts'
import css from './SessionProblems.module.css'

const NEW = '@new'
export function problemTitle(problems: readonly SessionProblem[], id: string): string {
  const title = problems.find(p => p.problemId === id)?.title || '原题'
  return problems.filter(p => p.title === title).length > 1 ? `${title}（${id}）` : title
}

export function ProblemPicker({ agent, view, onOpen, blankNew, onBlankNew }: {
  agent: PythonSessionModel; view?: SessionView; onOpen: (ref: ProblemRef) => void; blankNew: boolean; onBlankNew: (value: boolean) => void
}) {
  const choice = view ? view.problemChoice : blankNew ? { new: true } as const : undefined, bound = choice && 'problemId' in choice ? choice : undefined
  const heads = view?.problemHeads ?? new Map<string, ProblemRef>()
  const latest = bound && heads.get(bound.problemId)
  const value = bound?.problemId ?? (choice ? NEW : '')
  return <div className={css.picker}>
    <select aria-label="本轮原题" title="选择本轮原题" value={value} onChange={e => {
      const id = e.currentTarget.value, ref = heads.get(id)
      if (!view) { onBlankNew(id === NEW); return }
      agent.chooseProblem(view.session.id, id === NEW ? { new: true } : ref ? { problemId: id, revision: ref.revision } : undefined)
    }}>
      <option value="">本轮原题</option><option value={NEW}>作为新题</option>
      {bound && !heads.has(bound.problemId) && <option value={bound.problemId}>待同步原题 · v{bound.revision}</option>}
      {[...heads.values()].map(ref => <option key={ref.problemId} value={ref.problemId}>
        {problemTitle(view?.problems ?? [], ref.problemId)} · v{bound?.problemId === ref.problemId ? bound.revision : ref.revision}
      </option>)}
    </select>
    {bound && <button type="button" onClick={() => onOpen(bound)}>查看原题</button>}
    {view && bound && latest && latest.revision > bound.revision && <button type="button" onClick={() => agent.chooseProblem(view.session.id, { problemId: bound.problemId, revision: latest.revision })}>改用当前版 v{latest.revision}</button>}
    {view?.problemSyncError && <button type="button" title={view.problemSyncError} onClick={() => { void agent.refreshProblems(view.session.id) }}>
      <IconRefreshOutlineRegular size={13} /> 刷新原题</button>}
  </div>
}

type Fact = ProblemContext['factBundle']['facts'][number]
type SourceRef = Fact['sourceRef']

const sourceNames: Record<string, string> = { stem: '题干', pdf_page: '题页', attachment_text: '附件文字', teacher_correction: '教师更正',
  teacher_transcription: '教师确认的转写', image: '题图', private_transcription: '待核转写' }
const reasonNames: Record<string, string> = { image_transcription_required: '题图文字待确认', transcription_unconfirmed: '转写尚未确认',
  conflicting_values: '条件数值不一致', ambiguous_unit_or_value: '单位或数值不明确', ambiguous_statement: '题意不明确',
  unbound_quantity: '数值对应的物理量不明确', unparsed_target: '所求量不明确', ambiguous_correction: '更正后的条件不明确',
  no_confirmed_conditions: '尚无已确认条件', unresolved_structure: '物体关系待确认', unresolved_direction: '方向待确认',
  ambiguous_subject: '物理量所属物体不明确', invalid_source_ref: '附件来源无法核对', text_unavailable: '附件文字不可用',
  conflicting_transcriptions: '转写内容不一致', inconsistent_conditions: '条件相互矛盾' }
const factNames: Record<string, string> = {
  mass: '质量', initial_velocity: '初速度', final_velocity: '末速度', horizontal_speed: '水平速度', velocity: '速度',
  gravity: '重力加速度', acceleration: '加速度', time: '时间', height: '高度', distance: '路程', displacement: '位移',
  length: '长度', radius: '半径', incline_angle: '斜面倾角', launch_angle: '抛射角', angle: '角度',
  applied_force: '外力', net_force: '合力', friction_force: '摩擦力', normal_force: '支持力', friction_coefficient: '摩擦因数',
  magnetic_field_strength: '磁感应强度', electric_field_strength: '电场强度', charge: '电荷量', voltage: '电压', current: '电流', resistance: '电阻',
  force: '受力', trajectory: '运动轨迹', period: '周期', kinetic_energy: '动能', rotation_direction: '偏转方向',
  magnetic_force: '磁场力', electric_force: '电场力', max_height: '最大高度', range: '水平射程', flight_time: '飞行时间',
  velocity_direction: '速度方向', initial_velocity_direction: '初速度方向', electric_field_direction: '电场方向',
  magnetic_field_direction: '磁场方向', net_force_direction: '合力方向', applied_force_direction: '外力方向',
  surface_geometry: '接触面', frictionless_surface: '接触面摩擦', no_air_resistance: '空气阻力', ignore_gravity: '重力',
  uniform_magnetic_field: '匀强磁场', uniform_electric_field: '匀强电场', constant_velocity: '匀速直线运动',
  constant_acceleration: '匀变速直线运动', charge_sign: '电荷符号', velocity_perpendicular_B: '速度垂直于磁场',
  velocity_parallel_B: '速度平行于磁场', at_rest: '静止',
}
const valueNames: Record<string, string> = { inclined: '斜面', horizontal: '水平面', positive: '正', negative: '负',
  into_page: '垂直纸面向里', out_of_page: '垂直纸面向外', right: '向右', left: '向左', up: '向上', down: '向下' }
const booleanNames: Record<string, readonly [string, string]> = {
  frictionless_surface: ['有摩擦', '无摩擦'], no_air_resistance: ['计入', '不计'], ignore_gravity: ['计入', '不计'],
}

function nameOf<T>(names: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(names, key) ? names[key] : undefined
}

function factName(fact: Fact): string {
  return nameOf(factNames, fact.key) ?? fact.key.replaceAll('_', ' ')
}

function factValue({ key, value, unit }: Fact): string | undefined {
  if (typeof value === 'boolean') return (nameOf(booleanNames, key) ?? ['否', '是'])[value ? 1 : 0]
  if (typeof value === 'string') return nameOf(valueNames, value) ?? value
  if (typeof value !== 'number') return undefined
  switch (unit) {
    case 'deg': case '°': return `${value}°`
    case 'm/s^2': return `${value} m/s²`
    case 'Ohm': return `${value} Ω`
    case '%': return `${value}%`
    case '1': case '': case undefined: return String(value)
    default: return `${value} ${unit}`
  }
}

function attachmentRef(ref: SourceRef) {
  return ref && 'attachmentId' in ref ? ref : undefined
}

function sourceIndex(sources: ProblemContext['sourceRefs'], ref: Pick<SessionProblem['sourceRefs'][number], 'attachmentId' | 'sha256'>): number {
  return sources.findIndex(s => s.attachmentId === ref.attachmentId && s.sha256 === ref.sha256)
}

function sourceLabel(sources: ProblemContext['sourceRefs'], source: string, ref: SourceRef): string {
  const name = nameOf(sourceNames, source) ?? '原题条件'
  if (ref && 'revision' in ref) return `${name} · v${ref.revision}`
  if (!ref) return name
  const index = sourceIndex(sources, ref)
  const file = index >= 0 ? ` · ${sources[index]?.filename || `附件 ${index + 1}`}` : ''
  return `${name}${file}${ref.page ? ` · 第 ${ref.page} 页` : ''}`
}

const confirmed = (row: Fact) => row.status === 'confirmed' && row.source !== 'private_transcription' && row.source !== 'image'
const conditionKey = (row: Fact) => JSON.stringify([row.key, row.value, row.unit ?? ''])
function uniqueRows(rows: Fact[], keyOf: (row: Fact) => string) {
  return new Map(rows.map(row => [keyOf(row), row]))
}

type ExcerptGroup = { label: string; text: Map<string, string>; full?: string; matchesStem?: boolean }

function evidenceExcerpts(context: ProblemContext, rows: Fact[]) {
  const groups = new Map<string, ExcerptGroup>()
  const normalize = (text: string) => text.trim().replace(/\s+/g, ' ')
  const stem = normalize(context.stem)
  const add = (source: string, ref: SourceRef, text: string, full = false) => {
    const excerpt = normalize(text)
    if (!excerpt || (source === 'stem' && excerpt === stem)) return
    const key = JSON.stringify(ref && 'attachmentId' in ref ? [source, ref.attachmentId, ref.sha256, ref.page ?? null] : [source, ref?.revision ?? null])
    const group: ExcerptGroup = groups.get(key) ?? { label: sourceLabel(context.sourceRefs, source, ref), text: new Map() }
    if (excerpt === stem) group.matchesStem = true
    else if ((full || !group.full?.includes(excerpt)) && !group.text.has(excerpt)) group.text.set(excerpt, text)
    if (full) group.full = excerpt
    groups.set(key, group)
  }
  // The original teacher entries already contain their extracted clauses.
  for (const item of context.corrections) add('teacher_correction', { revision: item.revision }, item.text, true)
  for (const item of context.transcriptions) add('teacher_transcription', item, item.text, true)
  for (const row of rows) add(row.source, row.sourceRef, row.excerpt)
  return groups
}

function Evidence({ context, canCorrect }: { context: ProblemContext; canCorrect: boolean }) {
  const id = useId()
  const { factBundle, sourceRefs } = context
  const facts = factBundle.facts.filter(confirmed), targets = factBundle.targets.filter(confirmed)
  const pending = factBundle.status === 'pending' ? factBundle.pending : []
  const excerpts = evidenceExcerpts(context, [...facts, ...targets])
  return <>
    <section aria-labelledby={`${id}-stem`}>
      <h3 id={`${id}-stem`}>原题题干</h3><p className={css.stem}>{context.stem || '本题题干见原始附件。'}</p>
      {sourceRefs.length > 0 && <div className={css.sources}>{sourceRefs.map((s, i) => <a key={s.attachmentId}
        href={`/physicsos/v1/attachments/${encodeURIComponent(s.attachmentId)}`} target="_blank" rel="noopener noreferrer">
        {s.filename || `附件 ${i + 1}`}{s.pages?.length ? ` · 第 ${s.pages.join('、')} 页` : ''}</a>)}</div>}
    </section>
    {facts.length > 0 && <section aria-labelledby={`${id}-facts`}>
      <h3 id={`${id}-facts`}>已确认条件</h3>
      <ul className={css.facts} role="list">{[...uniqueRows(facts, conditionKey)].map(([key, row]) => <li key={key}>
        {factName(row)} <strong>{factValue(row)}</strong>
      </li>)}</ul>
    </section>}
    {targets.length > 0 && <section aria-labelledby={`${id}-targets`}>
      <h3 id={`${id}-targets`}>所求量</h3>
      <ul className={css.targets}>{[...uniqueRows(targets, row => row.key)].map(([key, row]) => <li key={key}>{factName(row)}</li>)}</ul>
    </section>}
    {factBundle.status === 'pending' && <section aria-labelledby={`${id}-pending`}>
      <h3 id={`${id}-pending`}>待确认条件</h3>{pending.length ? <ul className={css.pending}>{pending.map((p, i) => <li key={i}>
        {nameOf(reasonNames, p.reason ?? '') ?? '原题条件待确认'}{nameOf(factNames, p.key) ? ` · ${factName(p)}` : ''}
        {' '}<small>{sourceLabel(sourceRefs, p.source, p.sourceRef)}</small>
        {canCorrect && p.source === 'private_transcription' && p.excerpt && <p className={css.stem}>候选文字（未确认）：{p.excerpt}</p>}
      </li>)}</ul> : <p>原题条件尚未确认。</p>}
    </section>}
    {excerpts.size > 0 && <details className={css.excerpts}>
      <summary tabIndex={0}>来源摘录</summary>
      {[...excerpts].map(([key, group]) => <div className={css.excerptGroup} key={key}>
        <h4>{group.label}</h4>
        {group.matchesStem && <p>与题干相同</p>}
        {[...group.text].map(([normalized, text]) => <p className={css.stem} key={normalized}>{text}</p>)}
      </div>)}
    </details>}
  </>
}

function ProblemBody({ children }: { children: ReactNode }) {
  return <div className={css.reader} role="region" aria-label="原题内容" tabIndex={0}>{children}</div>
}

function CorrectionForm({ agent, context, onSaved, onCancel, onConflict }: {
  agent: PythonSessionModel; context: ProblemContext; onSaved: (context: ProblemContext) => void; onCancel: () => void; onConflict: () => void
}) {
  const sources = context.sourceRefs
  const pendingImage = context.factBundle.pending.find(p => {
    const ref = attachmentRef(p.sourceRef)
    return p.status === 'pending' && (p.source === 'image' || p.source === 'private_transcription') && ref && sourceIndex(sources, ref) >= 0
  })
  const initialRef = attachmentRef(pendingImage?.sourceRef)
  const [mode, setMode] = useState<'correction' | 'stem' | 'transcription'>(pendingImage ? 'transcription' : 'correction')
  const [body, setBody] = useState(pendingImage?.source === 'private_transcription' ? pendingImage.excerpt : '')
  const [attachmentId, setAttachment] = useState(initialRef?.attachmentId ?? sources[0]?.attachmentId ?? '')
  const [page, setPage] = useState(String(initialRef?.page ?? ''))
  const source = sources.find(s => s.attachmentId === attachmentId)
  const [saving, setSaving] = useState(false), [error, setError] = useState(''), [conflict, setConflict] = useState(false)
  const attempt = useRef<{ content: string; id: string }>()
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const modeControl = useRef<HTMLSelectElement>(null)
  useLayoutEffect(() => { modeControl.current?.focus() }, [])
  const effectivePage = page || (source?.pages?.length === 1 ? String(source.pages[0]) : '')
  const pdf = source?.mediaType === 'application/pdf' || source?.filename?.toLowerCase().endsWith('.pdf')
  const pageValid = effectivePage ? /^[1-9]\d*$/.test(effectivePage) && Number.isSafeInteger(Number(effectivePage)) && (!source?.pages?.length || source.pages.includes(Number(effectivePage))) : !pdf && !source?.pages?.length
  const valid = body.trim() && (mode !== 'transcription' || (source && pageValid))
  return <form className={css.panel} onSubmit={async e => {
    e.preventDefault(); if (!valid || saving || conflict) return
    const text = body.trim(), patch: Omit<ProblemCorrection, 'requestId'> = { expectedRevision: context.revision,
      ...(mode === 'transcription' ? { transcription: { attachmentId, ...(effectivePage ? { page: Number(effectivePage) } : {}), text } } : { [mode]: text }) }
    const content = JSON.stringify(patch)
    if (attempt.current?.content !== content) attempt.current = { content, id: crypto.randomUUID() }
    setSaving(true); setError('')
    try { const saved = await agent.correctProblem(context.sessionId, context.problemId, patch, attempt.current.id); if (mounted.current) onSaved(saved) }
    catch (reason) { if (mounted.current) { setError(problemError(reason)); if (reason instanceof ProductHttpError && reason.status === 409) setConflict(true) } }
    finally { if (mounted.current) setSaving(false) }
  }}>
    <ProblemBody>
      <Evidence context={context} canCorrect />
      <fieldset disabled={saving || conflict} className={css.form}>
        <legend>更正 v{context.revision}</legend>
        <label>更正方式<select ref={modeControl} value={mode} onChange={e => { const type = e.currentTarget.value as typeof mode; setMode(type); setBody(type === 'stem' ? context.stem : '') }}>
          <option value="correction">补充或更正条件</option><option value="stem">更正完整题干</option>
          {sources.length > 0 && <option value="transcription">确认题图文字</option>}
        </select></label>
        {mode === 'transcription' && <>
          <label>转写来源<select value={attachmentId} onChange={e => { setAttachment(e.currentTarget.value); setPage(''); setBody('') }}>
            {sources.map((s, i) => <option key={s.attachmentId} value={s.attachmentId}>{s.filename || `附件 ${i + 1}`}</option>)}
          </select></label>
          {(pdf || Boolean(source?.pages?.length) || Boolean(page)) && <label>原题页码{source?.pages?.length ? <select value={effectivePage} onChange={e => { setPage(e.currentTarget.value); setBody('') }}>
            <option value="">选择页码</option>{source.pages.map(n => <option key={n} value={n}>{n}</option>)}
          </select> : <input type="number" min="1" step="1" value={page} onChange={e => setPage(e.currentTarget.value)} />}</label>}
        </>}
        <label>{mode === 'transcription' ? '经核对的题图文字' : mode === 'stem' ? '完整题干' : '更正内容'}
          <textarea rows={4} value={body} onChange={e => setBody(e.currentTarget.value)} required /></label>
      </fieldset>
    </ProblemBody>
    <div className={css.footer}>
      {error && <p className={css.error} role="alert">{error}</p>}
      <div className={css.actions} role="group" aria-label="原题操作">
        <Button onClick={onCancel} disabled={saving}>取消更正</Button>
        {conflict ? <Button variant="primary" onClick={onConflict}>刷新原题</Button>
          : <Button variant="primary" type="submit" disabled={!valid || saving}>{saving ? '保存中…' : mode === 'transcription' ? '确认转写并保存新版' : '保存为新版'}</Button>}
      </div>
    </div>
  </form>
}

export function ProblemDialog({ agent, view, refAt, canCorrect, onClose }: {
  agent: PythonSessionModel; view: SessionView; refAt: ProblemRef; canCorrect: boolean; onClose: () => void
}) {
  const sid = view.session.id, pid = refAt.problemId
  const [version, setVersion] = useState<number | undefined>(refAt.revision)
  const [versionDraft, setVersionDraft] = useState<string>()
  const [nonce, setNonce] = useState(0), [result, setResult] = useState<ProblemContext>(), [error, setError] = useState(''), [editing, setEditing] = useState(false)
  const versionControl = useRef<HTMLLabelElement>(null)
  useEffect(() => {
    const controller = new AbortController()
    void agent.loadProblem(sid, pid, version, controller.signal).then(item => {
      if (controller.signal.aborted) return
      if (version === refAt.revision && refAt.digest && item.digest !== refAt.digest) throw new Error('原题版本标识不一致。')
      setResult(item)
    }).catch(reason => { if (!controller.signal.aborted) setError(problemError(reason)) })
    return () => controller.abort()
  }, [agent, sid, pid, version, nonce, refAt.revision, refAt.digest])
  const selectVersion = (n?: number): void => { setEditing(false); setResult(undefined); setError(''); setVersion(n); setVersionDraft(undefined); setNonce(i => i + 1) }
  const head = Math.max(view.problemHeads.get(pid)?.revision ?? 0, refAt.revision, result?.revision ?? 0)
  const showing = result?.revision ?? version ?? head
  const current = result && !result.stale && result.revision === head
  const commitVersion = (n: number) => {
    setVersionDraft(undefined)
    if (Number.isInteger(n) && n >= 1 && n <= head && n !== showing) selectVersion(n)
  }
  const focusVersion = () => versionControl.current?.querySelector<HTMLElement>('input, select')?.focus()
  const openCurrent = () => { void agent.refreshProblems(sid); selectVersion(); focusVersion() }
  return <Modal open title="原题与版本" closeLabel="关闭原题" onClose={onClose} className={css.dialog} contentClassName={css.dialogContent}>
    <div className={css.detail}>
      <div className={css.top}>
        <label ref={versionControl}>版本 {head > 100
          ? <input aria-label="查看原题版本" type="number" min="1" max={head} step="1" value={versionDraft ?? showing}
            onChange={e => setVersionDraft(e.currentTarget.value)} onBlur={e => commitVersion(e.currentTarget.valueAsNumber)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); commitVersion(e.currentTarget.valueAsNumber) } }} />
          : <select aria-label="查看原题版本" value={showing} onChange={e => selectVersion(Number(e.currentTarget.value))}>
            {Array.from({ length: head }, (_, i) => head - i).map(n => <option key={n} value={n}>v{n}{n === head && !(result?.stale && result.revision === n) ? '（当前）' : '（历史）'}</option>)}
          </select>}
        </label>
      </div>
      {error || !result ? <>
        <ProblemBody>{error ? <p role="alert" className={css.error}>{error}</p> : <p role="status">正在读取原题…</p>}</ProblemBody>
        {error && <div className={css.footer}><div className={css.actions} role="group" aria-label="原题操作">
          <Button onClick={() => { void agent.refreshProblems(sid); selectVersion(version); focusVersion() }}>重试</Button>
        </div></div>}
      </> : editing && canCorrect ? <CorrectionForm key={`${pid}/${result.revision}`} agent={agent} context={result}
        onCancel={() => { setEditing(false); focusVersion() }}
        onSaved={next => { void agent.refreshProblems(sid); selectVersion(next.revision); focusVersion() }} onConflict={openCurrent} /> : <>
        <ProblemBody><Evidence context={result} canCorrect={canCorrect} /></ProblemBody>
        <div className={css.footer}><div className={css.actions} role="group" aria-label="原题操作">
          {current ? <>
            {canCorrect && <Button onClick={() => setEditing(true)}>教师更正</Button>}
            <Button variant="primary" onClick={() => { agent.chooseProblem(sid, { problemId: pid, revision: result.revision }); onClose() }}>用于本轮</Button>
          </> : <Button onClick={openCurrent}>查看当前版</Button>}
        </div></div>
      </>}
    </div>
  </Modal>
}
