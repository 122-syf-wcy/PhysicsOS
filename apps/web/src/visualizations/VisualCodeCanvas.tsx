import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { LessonRenderer, LessonSnapshot } from '@product/experiments/visual-lesson-renderer.mjs'
import type { VisualizationPlayback } from '../api/python-learning.ts'
import { makeVisualCodeFrame } from '../../../../tools/validation-worker/visual-studio/frames.mjs'
import { connectVisualCode, isolatedPlaybackUrl, type CodeRenderFailure } from './visual-code-playback.ts'
import type { VisualCodeOrbit, VisualCodeView } from './visual-code-lesson.ts'

export type StartCodePlayback = (signal: AbortSignal) => Promise<VisualizationPlayback>
interface CanvasInput { lesson: unknown; time: number; orbit: VisualCodeOrbit }
interface CodeCanvasInput extends CanvasInput { variantIds: readonly string[]; view: VisualCodeView }
interface Lease { href: string; origin: string; expiresAt: number }
interface Launch {
  request: AbortController
  lease?: Lease
  loadTimeout?: ReturnType<typeof setTimeout>
  expiry?: ReturnType<typeof setTimeout>
  channel?: ReturnType<typeof connectVisualCode>
}

export function VisualCodeCanvas({ startPlayback, onPause, onUnavailable, ...input }: CodeCanvasInput & {
  startPlayback: StartCodePlayback
  onPause: () => void
  onUnavailable: (reason: CodeRenderFailure) => void
}) {
  const [lease, setLease] = useState<Lease>()
  const [status, setStatus] = useState<'loading' | 'paused' | 'painted'>('loading')
  const host = useRef<HTMLDivElement>(null)
  const launch = useRef<Launch>()
  const last = useRef(input)
  const stop = useCallback(() => {
    const old = launch.current; launch.current = undefined
    if (!old) return
    old.request.abort(); old.channel?.close()
    clearTimeout(old.loadTimeout); clearTimeout(old.expiry)
  }, [])
  const fail = useCallback((reason: CodeRenderFailure) => {
    stop(); setLease(undefined); onUnavailable(reason)
  }, [stop, onUnavailable])
  const renderLatest = useCallback(() => {
    const channel = launch.current?.channel
    if (!channel || !host.current || document.hidden || !document.hasFocus()) return
    const { width, height } = host.current.getBoundingClientRect()
    if (width < 1 || height < 1) return
    const scale = Math.min(1, 1600 / width, 1200 / height)
    const { lesson, time, variantIds, view, orbit } = last.current
    channel.enqueue(() => makeVisualCodeFrame(lesson, time, [...variantIds], {
      width: Math.round(width * scale), height: Math.round(height * scale), view, orbit: [...orbit],
    }))
  }, [])

  useLayoutEffect(() => { last.current = input; renderLatest() }, [input.lesson, input.time, input.orbit, input.variantIds, input.view, renderLatest])
  useLayoutEffect(() => {
    const pause = () => { stop(); setLease(undefined); setStatus('paused'); onPause() }
    const activate = () => {
      if (document.hidden || !document.hasFocus()) { pause(); return }
      if (launch.current) return
      const attempt: Launch = { request: new AbortController() }
      launch.current = attempt
      setStatus('loading')
      // Bound acquisition and iframe navigation as well as the message handshake.
      attempt.loadTimeout = setTimeout(() => fail('unavailable'), 8_000)
      void startPlayback(attempt.request.signal).then(result => {
        if (launch.current !== attempt) return
        const url = isolatedPlaybackUrl(result.launchUrl, window.location.origin)
        const expiresAt = Date.parse(result.expiresAt), remaining = expiresAt - Date.now()
        if (!url || !Number.isFinite(remaining)) { fail('unavailable'); return }
        if (remaining <= 0) { fail('expired'); return }
        attempt.lease = { href: url.href, origin: url.origin, expiresAt }
        attempt.expiry = setTimeout(() => fail('expired'), Math.min(remaining, 2_147_483_647))
        setLease(attempt.lease)
      }).catch(() => { if (launch.current === attempt) fail('unavailable') })
    }
    const resize = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(renderLatest)
    if (host.current) resize?.observe(host.current)
    window.addEventListener('resize', renderLatest)
    window.addEventListener('focus', activate)
    window.addEventListener('blur', pause)
    window.addEventListener('pagehide', pause)
    window.addEventListener('pageshow', activate)
    document.addEventListener('visibilitychange', activate)
    activate()
    return () => {
      stop(); resize?.disconnect()
      window.removeEventListener('resize', renderLatest)
      window.removeEventListener('focus', activate)
      window.removeEventListener('blur', pause)
      window.removeEventListener('pagehide', pause)
      window.removeEventListener('pageshow', activate)
      document.removeEventListener('visibilitychange', activate)
    }
  }, [startPlayback, onPause, fail, stop, renderLatest])

  return <div className="vl-canvas" ref={host} tabIndex={0} aria-label="物理场景" data-code-canvas={status}>
    {lease && <iframe className="vl-code-frame" title="Three.js 作品画布" src={lease.href} sandbox="allow-scripts allow-same-origin"
      referrerPolicy="no-referrer" tabIndex={-1} aria-hidden="true" onLoad={event => {
        const attempt = launch.current, target = event.currentTarget.contentWindow
        if (!attempt || attempt.lease !== lease) return
        // Never reconnect to a document which navigated after the platform shell loaded.
        if (attempt.channel || !target) { fail('unavailable'); return }
        clearTimeout(attempt.loadTimeout)
        attempt.channel = connectVisualCode(target, lease.origin, lease.expiresAt, () => setStatus('painted'), fail)
        renderLatest()
      }} />}
    {status !== 'painted' && <div className="vl-status" role="status"><strong>{status === 'paused' ? '窗口未激活，Three.js 画布已暂停' : '正在准备 Three.js 场景'}</strong></div>}
  </div>
}

/** CPU fallback by default; the legacy WebGL renderer is created only when the code frame is gone. */
export function TrustedCodeFallback({ lesson, time, orbit, variantId, mode, onMode }: CanvasInput & {
  variantId: string; mode: LessonSnapshot['mode']; onMode: (mode: LessonSnapshot['mode'], reason: string) => void
}) {
  const host = useRef<HTMLDivElement>(null), renderer = useRef<LessonRenderer>()
  const pose = useRef<VisualCodeOrbit>()
  const latest = useRef({ time, variantId, orbit })
  const [status, setStatus] = useState<'loading' | 'ready' | 'unavailable'>('loading')
  const draw = (instance: LessonRenderer) => {
    const input = latest.current
    if (pose.current !== input.orbit) {
      pose.current = input.orbit
      instance.resetView()
      if (input.orbit[0] || input.orbit[1]) instance.orbit(...input.orbit)
    }
    instance.render(input.time, input.variantId)
  }
  useLayoutEffect(() => {
    latest.current = { time, variantId, orbit }
    if (renderer.current) try { draw(renderer.current) } catch { setStatus('unavailable') }
  }, [time, variantId, orbit])
  useLayoutEffect(() => {
    const target = host.current; if (!target) return
    let active = true
    let instance: LessonRenderer | undefined
    setStatus('loading'); pose.current = undefined
    void import('@product/experiments/visual-lesson-renderer.mjs').then(({ createLessonRenderer }) => {
      if (!active) return
      instance = createLessonRenderer(target, lesson, { force2D: mode === '2d',
        onModeChange: (actual, reason) => { if (active) onMode(actual, reason) },
        onError: () => { if (active) setStatus('unavailable') },
      })
      renderer.current = instance
      draw(instance)
      const snapshot = instance.snapshot()
      onMode(snapshot.mode, snapshot.fallbackReason)
      setStatus('ready')
    }).catch(() => { if (active) setStatus('unavailable') })
    return () => { active = false; renderer.current = undefined; instance?.dispose() }
  }, [lesson, mode, onMode])
  return <div className="vl-canvas" ref={host} tabIndex={0} aria-label="物理场景">
    {status !== 'ready' && <div className="vl-status" role={status === 'loading' ? 'status' : 'alert'}>
      <strong>{status === 'loading' ? '正在准备可信投影' : '此设备无法绘制可信画面'}</strong>
    </div>}
  </div>
}
