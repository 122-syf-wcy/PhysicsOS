import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { IconChevronLeftOutlineMedium, IconChevronRightOutlineMedium, IconCloseOutlineRegular, IconCompareSplitOutlineRegular, IconFullscreenOutlineRegular,
  IconPauseOutlineMedium, IconPlayOutlineMedium, IconRefreshOutlineRegular, IconSlidersTwoOutlineRegular, IconWarningOutlineRegular } from '@physicsos/ui-kit'
import type { LessonMetadata, LessonParameter, LessonRenderer, LessonSnapshot } from '@product/experiments/visual-lesson-renderer.mjs'
import { renderTexToReact } from '@product/physics/katex.tsx'
import type { VisualizationWork } from '../api/python-learning.ts'
import { VisualCodeCanvas, TrustedCodeFallback, type StartCodePlayback } from './VisualCodeCanvas.tsx'
import { createVisualCodeLesson, type LessonDisplay, type VisualCodeLesson, type VisualCodeView } from './visual-code-lesson.ts'
import type { CodeRenderFailure } from './visual-code-playback.ts'
import { formatReading as value, formatLessonTime as clock, playbackTimeScale, type LessonPlaybackRate } from './visual-time.ts'
import 'katex/dist/katex.min.css'
import './VisualizationPlayer.css'

type OriginalFacts = NonNullable<VisualizationWork['originalFacts']>
interface WorkOrigin { revision: number; facts: OriginalFacts; isOriginal: boolean; superseded: boolean }
export interface VisualizationPlayerProps { lesson: unknown; title?: string; onClose?: () => void; versionId?: string; origin?: WorkOrigin; codePlayback?: StartCodePlayback }
type PlayerController = LessonRenderer | VisualCodeLesson
type PlayerFrame = LessonSnapshot | ReturnType<VisualCodeLesson['snapshot']>
const fill = (ratio: number) => ({ '--vl-fill': `${Math.max(0, Math.min(1, ratio)) * 100}%` }) as CSSProperties
const speeds = [0.25, 0.5, 1, 1.5, 2]
const LessonFormula = memo(function LessonFormula({ formula, fallback }: { formula?: string; fallback: string }) {
  // Typeset the renderer's fixed law, not author-supplied labels or narration.
  if (formula !== '|a| = |ΣF| / m') return <>{formula ?? fallback}</>
  return <span className="vl-formula">{renderTexToReact(String.raw`\lvert\vec{a}\rvert = \frac{\lvert\sum\vec{F}\rvert}{m}`, false)}</span>
})
function unitText(unit?: string): string {
  if (!unit || unit === '1') return ''
  return unit === 'deg' ? '°' : ` ${unit === 'Ohm' ? 'Ω' : unit.replace('^2', '²')}`
}
const factNames: Record<string, string> = {
  mass: '质量', initial_velocity: '初速度', final_velocity: '末速度', horizontal_speed: '水平速度', velocity: '速度',
  gravity: '重力加速度', acceleration: '加速度', time: '时间', height: '高度', distance: '路程', displacement: '位移',
  length: '长度', radius: '半径', incline_angle: '斜面倾角', launch_angle: '抛射角', angle: '夹角',
  applied_force: '外力', net_force: '合力', friction_force: '摩擦力', normal_force: '支持力', friction_coefficient: '摩擦因数',
  magnetic_field_strength: '磁感应强度', electric_field_strength: '电场强度', charge: '电荷量', voltage: '电压', current: '电流', resistance: '电阻',
  surface_geometry: '接触面', frictionless_surface: '无摩擦', no_air_resistance: '忽略空气阻力', ignore_gravity: '忽略重力', at_rest: '保持静止',
  uniform_magnetic_field: '匀强磁场', uniform_electric_field: '匀强电场', constant_velocity: '匀速直线运动', constant_acceleration: '匀变速直线运动',
  charge_sign: '电荷符号', velocity_perpendicular_B: '速度垂直于磁场', velocity_parallel_B: '速度平行于磁场',
  magnetic_field_direction: '磁场方向', electric_field_direction: '电场方向', initial_velocity_direction: '初速度方向', velocity_direction: '速度方向', applied_force_direction: '外力方向', net_force_direction: '合力方向',
}
const factValues: Record<string, string> = { inclined: '斜面', horizontal: '水平面', negative: '负', positive: '正',
  into_page: '垂直纸面向里', out_of_page: '垂直纸面向外', right: '向右', left: '向左', up: '向上', down: '向下' }
const term = (dictionary: Record<string, string>, key: string) => Object.hasOwn(dictionary, key) ? dictionary[key] : key
function OriginalConditions({ facts }: { facts: OriginalFacts }) {
  return facts.length ? <dl className="vl-facts" aria-label="本版原题条件">{facts.map(f => <div key={f.key}>
    <dt>{term(factNames, f.key)}</dt><dd>{typeof f.value === 'number' ? `${f.value}${unitText(f.unit)}` :
      typeof f.value === 'boolean' ? (f.value ? '是' : '否') : term(factValues, f.value)}</dd>
  </div>)}</dl> : <p className="vl-no-facts">此版本未提供原题条件。</p>
}
function Parameter({ parameter: p, current, onChange }: { parameter: LessonParameter; current: number; onChange: (id: string, n: number) => void }) {
  const i = p.values.indexOf(current)
  const reading = `${current}${unitText(p.unit)}`
  return <label className="vl-param"><span>{p.label} <strong>{reading}</strong></span>
    <input type="range" aria-label={p.label} min={0} max={Math.max(0, p.values.length - 1)} step={1} value={i}
      aria-valuetext={reading} disabled={p.values.length === 1} style={fill(i / (p.values.length - 1 || 1))}
      onChange={e => { const n = p.values[Number(e.currentTarget.value)]; if (n !== undefined) onChange(p.id, n) }} /></label>
}

export function VisualizationPlayer({ lesson, title, onClose, versionId, origin, codePlayback }: VisualizationPlayerProps) {
  const slot = useRef<HTMLDivElement>(null), host = useRef<HTMLDivElement>(null), root = useRef<HTMLElement>(null)
  const renderer = useRef<PlayerController | null>(null), originButton = useRef<HTMLButtonElement>(null), inspectorButton = useRef<HTMLButtonElement>(null)
  const inspectorClose = useRef<HTMLButtonElement>(null), frameRequest = useRef<number>()
  // Keep the v1 portal for normal works. Moving an iframe's ancestors would reload it, so code works use a fixed dialog instead.
  const [mount] = useState(() => !codePlayback && typeof document !== 'undefined' ? document.createElement('div') : null)
  const stableMount = useRef<HTMLDialogElement>(null)
  const projection = useRef<{ container: HTMLElement; dialog: HTMLDialogElement | null; inert: HTMLElement[]; overflow: string; native: boolean } | null>(null)
  const [projected, setProjected] = useState(false), [inspector, setInspector] = useState(false)
  const [meta, setMeta] = useState<LessonMetadata | null>(null), [frame, setFrame] = useState<PlayerFrame | null>(null)
  const [error, setError] = useState(''), [playing, setPlaying] = useState(false), [rate, setRate] = useState<LessonPlaybackRate>('teaching'), [metricId, setMetricId] = useState('')
  const [display, setDisplay] = useState<LessonDisplay>('threejs'), [codeView, setCodeView] = useState<VisualCodeView>('scene')
  const [compareId, setCompareId] = useState('')
  const [fallback, setFallback] = useState<{ mode: LessonSnapshot['mode']; reason: string }>()
  const [fallbackAttempt, setFallbackAttempt] = useState(0)
  const [codeFailure, setCodeFailure] = useState<CodeRenderFailure>()

  const cancelFrame = useCallback(() => {
    if (frameRequest.current !== undefined) cancelAnimationFrame(frameRequest.current)
    frameRequest.current = undefined
  }, [])
  const pause = useCallback(() => { cancelFrame(); setPlaying(false) }, [cancelFrame])
  const closeInspector = useCallback(() => { setInspector(false); inspectorButton.current?.focus() }, [])
  useLayoutEffect(() => { if (inspector) inspectorClose.current?.focus() }, [inspector])

  const resizeLegacy = () => { const r = renderer.current; if (r && 'resize' in r) r.resize() }
  const restore = useCallback((focus = true) => {
    const old = projection.current; if (!old) return
    projection.current = null
    for (const sibling of old.inert) sibling.inert = false
    document.body.style.overflow = old.overflow; old.container.removeAttribute('data-projected')
    if (old.dialog) { if (old.dialog.open) old.dialog.close() }
    else slot.current?.appendChild(old.container)
    setProjected(false)
    if (focus) { originButton.current?.focus({ preventScroll: true }); resizeLegacy() }
  }, [])
  const exit = useCallback(() => {
    if (document.fullscreenElement === root.current && document.fullscreenElement) void document.exitFullscreen().catch(() => undefined)
    restore()
  }, [restore])
  const enter = () => {
    const dialog = stableMount.current, container = dialog ?? mount, surface = root.current
    if (!container || !surface || projection.current) return
    const scrollTop = surface.scrollTop
    const record = { container, dialog, inert: [] as HTMLElement[], overflow: document.body.style.overflow, native: false }
    projection.current = record
    if (!dialog) document.body.appendChild(container)
    container.dataset.projected = 'true'
    for (let child: HTMLElement | null = container; child?.parentElement && child !== document.body; child = child.parentElement) {
      for (const sibling of child.parentElement.children) if (sibling instanceof HTMLElement && sibling !== child && !sibling.inert && !['SCRIPT', 'STYLE', 'LINK'].includes(sibling.tagName)) {
        sibling.inert = true; record.inert.push(sibling)
      }
    }
    document.body.style.overflow = 'hidden'; setProjected(true); setInspector(false)
    surface.focus({ preventScroll: true }); surface.scrollTop = scrollTop; resizeLegacy()
    const modalFallback = () => {
      if (!dialog?.showModal || projection.current !== record) return
      try { dialog.showModal(); surface.focus({ preventScroll: true }); surface.scrollTop = scrollTop } catch { /* Fixed positioning still applies. */ }
    }
    if (surface.requestFullscreen) {
      try { void surface.requestFullscreen().then(() => {
        if (projection.current === record) record.native = true
        else if (document.fullscreenElement === surface) void document.exitFullscreen().catch(() => undefined)
      }).catch(modalFallback) } catch { modalFallback() }
    } else modalFallback()
  }
  useLayoutEffect(() => {
    if (!mount) return () => restore(false)
    if (!slot.current) return
    mount.className = 'vl-mount'; slot.current.appendChild(mount)
    return () => { restore(false); mount.remove() }
  }, [mount, restore])
  useEffect(() => {
    const change = () => { if (!document.fullscreenElement && projection.current?.native) restore() }
    const key = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (projection.current) { e.preventDefault(); e.stopPropagation(); exit() }
      else if (root.current?.contains(document.activeElement) && inspectorClose.current) closeInspector()
    }
    document.addEventListener('fullscreenchange', change); document.addEventListener('keydown', key, true)
    return () => { document.removeEventListener('fullscreenchange', change); document.removeEventListener('keydown', key, true) }
  }, [restore, exit, closeInspector])

  useEffect(() => {
    let active = true, instance: PlayerController | undefined
    setMeta(null); setFrame(null); setError(''); pause(); setRate('teaching'); setInspector(false); setMetricId('')
    if (codePlayback) { setDisplay('threejs'); setCodeView('scene'); setCompareId(''); setFallback(undefined); setCodeFailure(undefined) }
    const install = (control: PlayerController) => {
      instance = control; renderer.current = control; setMeta(control.metadata); setFrame(control.snapshot())
    }
    const fail = (reason: unknown) => { if (active) setError(reason instanceof Error ? reason.message : '无法读取作品数据') }
    if (codePlayback) {
      try { install(createVisualCodeLesson(lesson)) } catch (reason) { fail(reason) }
    } else {
      const target = host.current
      if (target) void import('@product/experiments/visual-lesson-renderer.mjs').then(({ createLessonRenderer }) => {
        if (!active) return
        install(createLessonRenderer(target, lesson, {
          onModeChange: () => { if (active && instance) setFrame(instance.snapshot()) },
          onError: message => { if (active) { pause(); setError(message) } },
        }))
      }).catch(fail)
    }
    return () => { active = false; if (renderer.current === instance) renderer.current = null; if (instance && 'dispose' in instance) instance.dispose() }
  }, [lesson, versionId, mount, codePlayback, pause])

  const onCodeUnavailable = useCallback((reason: CodeRenderFailure) => {
    pause(); setCodeFailure(reason); setFallback(undefined); setDisplay('2d')
  }, [pause])
  const onFallbackMode = useCallback((mode: LessonSnapshot['mode'], reason: string) => { setFallback({ mode, reason }) }, [])
  function changeDisplay(mode: LessonDisplay) {
    if (!codePlayback) {
      if (mode !== 'threejs') action(r => 'setMode' in r ? r.setMode(mode) : r.snapshot())
      return
    }
    if (mode === 'webgl' && mode === display) setFallbackAttempt(attempt => attempt + 1)
    pause(); setCodeFailure(undefined); setFallback(undefined); setDisplay(mode)
  }

  function action(run: (r: PlayerController) => PlayerFrame) {
    if (!renderer.current) return
    try { setFrame(run(renderer.current)) } catch (e) { pause(); setError(e instanceof Error ? e.message : '无法显示此帧') }
  }
  function seek(t: number) { pause(); action(r => r.seek(t)) }
  function parameter(id: string, n: number) { pause(); action(r => r.setParameter(id, n)) }
  function selectStep(index: number) {
    if (!meta || index < 0 || index >= meta.steps.length) return
    pause(); action(r => r.setStep(index))
  }
  function resetLesson() {
    pause(); if (!codePlayback) { setRate('teaching'); setMetricId('') }
    action(r => r.reset())
  }
  function toggle() {
    if (!renderer.current || !meta || !frame) return
    if (playing) { pause(); return }
    if (frame.time >= meta.durationSeconds) action(r => r.seek(0))
    setPlaying(true)
  }
  useLayoutEffect(() => {
    const r = renderer.current; if (!r || !playing || !meta) return
    const from = r.snapshot().time, start = performance.now(), scale = playbackTimeScale(meta.durationSeconds, rate)
    let last = -Infinity
    const tick = (now: number) => {
      frameRequest.current = undefined
      const t = Math.min(meta.durationSeconds, from + scale * (now - start) / 1000)
      if (document.hidden || (codePlayback && !document.hasFocus())) { pause(); return }
      if (now - last >= 1000 / 30 || t === meta.durationSeconds) {
        try { setFrame(r.seek(t)); last = now } catch { setError('物理画面已中断'); pause(); return }
      }
      if (t < meta.durationSeconds) frameRequest.current = requestAnimationFrame(tick); else pause()
    }
    const visibility = () => { if (document.hidden) pause() }
    frameRequest.current = requestAnimationFrame(tick); document.addEventListener('visibilitychange', visibility)
    if (codePlayback) window.addEventListener('blur', pause)
    return () => { cancelFrame(); document.removeEventListener('visibilitychange', visibility); window.removeEventListener('blur', pause) }
  }, [meta, playing, rate, cancelFrame, codePlayback, pause])

  const duration = meta?.durationSeconds ?? 0, t = frame?.time ?? 0, ready = !!frame && !!meta && !error
  const controller = renderer.current
  const codeFrame = frame?.mode === 'threejs' ? frame : undefined
  const code = controller && 'variants' in controller ? controller : undefined
  const comparison = code && compareId && codeFrame ? code.compare(compareId, t) : undefined
  const variantIds = useMemo(() => [...(frame ? [frame.variantId] : []), ...(compareId ? [compareId] : [])], [frame?.variantId, compareId])
  const visibleMode = codeFrame ? display === 'threejs' ? display : fallback?.mode ?? display : frame?.mode
  const nextCompare = code?.variants.find(variant => variant.id !== frame?.variantId)?.id
  const variantLabel = (values: Record<string, number>) => meta?.parameters.map(p => `${p.label} ${values[p.id]}${unitText(p.unit)}`).join(' · ') || '默认参数'
  const codeNotice = codeFailure === 'expired' ? '播放租约已到期' : codeFailure ? 'Three.js 画面不可用' : undefined
  const exploring = ready && frame.variantId !== 'default'
  const resetLabel = origin?.isOriginal ? '恢复原题' : '恢复默认'
  const stepIndex = frame?.stepIndex ?? 0
  const step = meta?.steps[stepIndex], readout = frame?.readouts.find(r => r.id === metricId) ?? frame?.readouts[0]
  const primary = meta?.parameters[0], currentTitle = title ?? meta?.title ?? '物理可视化作品'
  const rotate = (dir: number) => action(r => r.orbit(dir * Math.PI / 9))
  const keys = (e: KeyboardEvent<HTMLElement>) => {
    if (!ready || (e.target instanceof Element && e.target.closest('input,button,select,summary,a,textarea')) || e.altKey || e.ctrlKey || e.metaKey) return
    if (e.key === ' ') { e.preventDefault(); toggle() }
    else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); const d = e.key === 'ArrowRight' ? 1 : -1; if (e.shiftKey) rotate(d); else seek(t + d * duration / 40) }
  }
  const player = <section ref={root} className="vl-player" tabIndex={-1} aria-label="物理作品播放器"
    data-version-id={versionId} data-mode={visibleMode} data-variant={frame?.variantId} data-step-index={frame?.stepIndex} data-playing={playing} onKeyDown={keys}>
    <header className="vl-header">{projected && <span className="vl-brand"><img src="/physicsos/brand/physicsos-mark-32.png" alt="" width="24" height="24" />PhysicsOS</span>}
      <h2 title={currentTitle}>{currentTitle}</h2><div className="vl-tools">
        <button ref={originButton} className="vl-full" type="button" aria-label={projected ? '退出全屏演示' : '全屏演示'} title={projected ? '退出全屏演示' : '全屏演示'} onClick={projected ? exit : enter}>
          <IconFullscreenOutlineRegular size={17}/><span>{projected ? '退出全屏' : '全屏演示'}</span></button>
        {!projected && onClose && <button type="button" onClick={onClose} className="vl-icon" aria-label="关闭作品" title="关闭作品"><IconCloseOutlineRegular size={17}/></button>}
      </div></header>
    {(origin || ready) && <section className="vl-conditions" aria-label={origin ? '原题条件' : '演示条件'}>
      <div className="vl-condition-head">
        <div className="vl-condition-labels">
          {origin && <strong>原题条件<span className="vl-revision">第 {origin.revision} 版</span></strong>}
          {origin?.superseded && <span className="vl-stale"><IconWarningOutlineRegular size={15} />原题已更正，该版待重算</span>}
          {ready && <span className="vl-parameter-state" data-exploring={exploring} aria-live="polite">{exploring ? <><IconSlidersTwoOutlineRegular size={14} />正在探索{origin ? ' · 原题未改动' : ''}</>
            : origin?.isOriginal && !origin.superseded ? '按原题演示' : '作品默认参数'}</span>}
        </div>
        {ready && <button className="vl-reset" onClick={resetLesson} type="button" title={codeFrame ? '保留当前时间并恢复参数'
          : origin?.isOriginal ? '恢复本版原题参数和起始帧' : '恢复作品默认参数和起始帧'}>
          <IconRefreshOutlineRegular size={15}/>{resetLabel}</button>}
      </div>
      {origin && <OriginalConditions facts={origin.facts} />}
    </section>}
    {ready && <div className="vl-stage-bar"><div className="vl-stage-state" role={visibleMode === '2d' ? 'status' : undefined}>
      <strong>{visibleMode === 'threejs' ? 'Three.js 场景' : `${codeFrame ? '可信' : ''}${visibleMode === '2d' ? '二维投影' : '三维场景'}`}</strong>
      {codeNotice ? <span className="vl-fallback">{codeNotice}</span>
        : visibleMode === '2d' && <span className="vl-fallback">{frame.mode === '2d' ? frame.fallbackReason : fallback?.reason}</span>}
      {codeNotice && <button type="button" className="vl-retry" onClick={() => changeDisplay('threejs')}><IconRefreshOutlineRegular size={14}/>重新加载 Three.js</button>}
    </div><div className="vl-camera" aria-label="视角控制" role="group">
      <button className="vl-icon" type="button" aria-label="向左旋转视角" title="向左旋转视角" onClick={() => rotate(-1)}><IconChevronLeftOutlineMedium size={16}/></button>
      <button className="vl-icon" type="button" aria-label="还原视角" title="还原视角" onClick={() => action(r => r.resetView())}><IconRefreshOutlineRegular size={16}/></button>
      <button className="vl-icon" type="button" aria-label="向右旋转视角" title="向右旋转视角" onClick={() => rotate(1)}><IconChevronRightOutlineMedium size={16}/></button>
    </div></div>}
    {ready && codeFrame && <div className="vl-code-controls">
      {display === 'threejs' && <div className="vl-code-views" role="group" aria-label="场景视图">
        <button type="button" aria-pressed={codeView === 'scene'} onClick={() => setCodeView('scene')}>场景</button>
        <button type="button" aria-pressed={codeView === 'forces'} onClick={() => setCodeView('forces')}>受力</button>
      </div>}
      {(nextCompare || comparison) && <button type="button" className="vl-compare" aria-pressed={!!comparison}
        onClick={() => { pause(); setCompareId(comparison ? '' : nextCompare ?? '') }}><IconCompareSplitOutlineRegular size={16} />同屏对照</button>}
      {comparison && <div className="vl-variant-head">
        <span><b>A</b> {variantLabel(frame.parameters)}</span>
        <label><b>B</b><select aria-label="对照参数 B" value={compareId} onChange={e => { pause(); setCompareId(e.currentTarget.value) }}>
          {code?.variants.map(variant => <option key={variant.id} value={variant.id}>{variantLabel(variant.values)}</option>)}
        </select></label>
      </div>}
    </div>}
    <div className="vl-stage">
      {!codePlayback && <div className="vl-canvas" ref={host} tabIndex={0} aria-label="物理场景" />}
      {ready && codePlayback && codeFrame && (display === 'threejs'
        ? <VisualCodeCanvas lesson={lesson} time={t} variantIds={variantIds} view={codeView} orbit={codeFrame.orbit}
          startPlayback={codePlayback} onPause={pause} onUnavailable={onCodeUnavailable}/>
        : <TrustedCodeFallback key={fallbackAttempt} lesson={lesson} time={t} variantId={frame.variantId} orbit={codeFrame.orbit} mode={display} onMode={onFallbackMode}/>) }
      {!ready && <div className="vl-status" role={error ? 'alert' : 'status'}><strong>{error ? '作品无法播放' : '正在准备物理场景'}</strong>{error && <span>{error}</span>}</div>}
    </div>
    {ready && <footer className="vl-footer"><div className="vl-transport">
      <button className="vl-play" type="button" aria-label={playing ? '暂停' : '播放'} title={playing ? '暂停' : '播放'} onClick={toggle}>{playing ? <IconPauseOutlineMedium size={19}/> : <IconPlayOutlineMedium size={19}/>}</button>
      <input className="vl-scrub" type="range" aria-label="演示时间" min={0} max={duration} step="any" value={t} style={fill(t / duration)}
        aria-valuetext={`${value(t)} 秒，共 ${value(duration)} 秒`} onPointerDown={pause} onChange={e => seek(Number(e.currentTarget.value))}/>
      <div className="vl-transport-meta"><span className="vl-time">{clock(t,duration)} <span>/</span> {clock(duration,duration)}</span>
        <select aria-label="播放速度" className="vl-rate" value={rate} onChange={e => setRate(e.currentTarget.value === 'teaching' ? 'teaching' : Number(e.currentTarget.value))}>
          <option value="teaching">教学慢放</option>{speeds.map(v => <option key={v} value={v}>{v}×{v === 1 ? ' 实时' : ''}</option>)}
        </select>
        <button ref={inspectorButton} className="vl-icon" type="button" aria-expanded={inspector} aria-label="参数与读数" title="参数与读数" onClick={() => setInspector(v => !v)}><IconSlidersTwoOutlineRegular size={18}/></button>
      </div>
    </div>
    <nav className="vl-steps" aria-label="教学步骤">{meta.steps.map((s,i) => <button key={s.at} type="button" aria-current={i === stepIndex ? 'step' : undefined} title={s.title}
      onClick={() => selectStep(i)}><small>{String(i+1).padStart(2,'0')}</small><span>{s.title}</span></button>)}</nav>
    {step && <section className="vl-caption" aria-label="当前教学步骤">
      <div className="vl-step-heading" aria-live="polite"><small>第 {stepIndex + 1} / {meta.steps.length} 步</small><h3>{step.title}</h3></div>
      <nav className="vl-step-paging" aria-label="切换教学步骤">
        <button className="vl-icon" type="button" aria-label="上一步" title="上一步" aria-disabled={stepIndex <= 0} onClick={() => selectStep(stepIndex - 1)}><IconChevronLeftOutlineMedium size={18}/></button>
        <select aria-label="选择教学步骤" value="" onChange={e => { if (e.currentTarget.value) selectStep(Number(e.currentTarget.value)) }}>
          <option value="" disabled>跳到步骤</option>
          {meta.steps.map((s, i) => <option value={i} key={s.at}>{i + 1}. {s.title}</option>)}
        </select>
        <button className="vl-icon" type="button" aria-label="下一步" title="下一步" aria-disabled={stepIndex >= meta.steps.length - 1} onClick={() => selectStep(stepIndex + 1)}><IconChevronRightOutlineMedium size={18}/></button>
      </nav>
      {((primary && !inspector) || readout) && <div className="vl-readouts">
        {primary && !inspector && <Parameter parameter={primary} current={frame.parameters[primary.id]!} onChange={parameter}/>}
        {readout && <b className="vl-equation" title={readout.label}><LessonFormula formula={readout.formula} fallback={readout.symbol} />{' = '}
          <span className="vl-reading">{value(readout.value)}{unitText(readout.unit)}</span></b>}
      </div>}
      {step.text && <p>{step.text}</p>}
    </section>}
    {comparison && <section className="vl-comparison" aria-label="同刻对照读数"><table>
      <caption>同刻对照　{value(t)} s{display !== 'threejs' && ' · 可信画面仅显示 A'}</caption>
      <thead><tr><th scope="col">物理量</th><th scope="col">A</th><th scope="col">B</th></tr></thead>
      <tbody>{frame.readouts.map(a => {
        const b = comparison.readouts.find(reading => reading.id === a.id)
        return <tr key={a.id}><th scope="row">{a.label}</th><td>{value(a.value)}{unitText(a.unit)}</td><td>{b ? `${value(b.value)}${unitText(b.unit)}` : '—'}</td></tr>
      })}</tbody>
    </table></section>}
    </footer>}
    {inspector && ready && <aside className="vl-inspector" aria-label="物理参数与读数"><header><h3>参数与读数</h3><button ref={inspectorClose} className="vl-icon" type="button" aria-label="关闭参数与读数" onClick={closeInspector}><IconCloseOutlineRegular size={16}/></button></header>
      <div className="vl-modes" role="group" aria-label="画面模式">{(codeFrame ? ['threejs', 'webgl', '2d'] as const : ['webgl', '2d'] as const).map(mode =>
        <button key={mode} type="button" aria-pressed={visibleMode === mode} onClick={() => changeDisplay(mode)}>
          {mode === 'threejs' ? 'Three.js' : mode === 'webgl' ? '三维场景' : '二维投影'}
        </button>)}</div>
      {meta.parameters.map(p => <Parameter key={p.id} parameter={p} current={frame.parameters[p.id]!} onChange={parameter}/>)}
      <label className="vl-select-label">显示读数<select aria-label="显示读数" value={readout?.id ?? ''} onChange={e => setMetricId(e.currentTarget.value)}>{frame.readouts.map(r => <option key={r.id} value={r.id}>{r.label}</option>)}</select></label>
      <table><caption>求解帧　{value(frame.sampleTime)} s</caption><tbody>{frame.readouts.map(r => <tr key={r.id}><th scope="row">{r.label}</th><td>{value(r.value)} {r.unit}</td></tr>)}</tbody></table>
      <ul aria-label="场景图例">{frame.objects.map(o => <li key={o.id}><i style={{ backgroundColor: o.color }}/>{o.label}</li>)}</ul>
    </aside>}
  </section>
  return <div className="vl-slot" ref={slot}>{codePlayback
    ? <dialog ref={stableMount} className="vl-mount vl-code-mount" role={projected ? undefined : 'presentation'}
      aria-label={projected ? '全屏演示' : undefined} onCancel={event => { event.preventDefault(); exit() }}>{player}</dialog>
    : mount && createPortal(player, mount)}</div>
}
export default VisualizationPlayer
