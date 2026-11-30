import { useEffect, useSyncExternalStore, type ReactNode } from 'react'

const COVER_HOLD_MS = 2400
const COVER_LEAVE_MS = 520
const STARTUP_FINISHED = 'physicsos:startup-finished'

function subscribeToStartup(listener: () => void): () => void {
  window.addEventListener(STARTUP_FINISHED, listener)
  return () => window.removeEventListener(STARTUP_FINISHED, listener)
}

export function useStartupFinished(): boolean {
  return useSyncExternalStore(subscribeToStartup, () => document.getElementById('startup') === null)
}

/** Leave the original cover in place until a real login or workspace view commits. */
export function finishStartup(immediate = false): void {
  const cover = document.getElementById('startup')
  if (!cover) return
  const root = document.getElementById('root')
  const reveal = (): void => { root?.removeAttribute('inert') }
  const removeCover = (): void => {
    if (!cover.isConnected) return
    cover.remove()
    window.dispatchEvent(new Event(STARTUP_FINISHED))
  }
  if (immediate || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    reveal()
    removeCover()
    return
  }
  if (cover.hasAttribute('data-ready')) return
  cover.setAttribute('data-ready', '')
  const status = cover.querySelector('[role="status"]')
  if (status) status.textContent = '准备就绪'
  window.setTimeout(() => {
    if (!cover.isConnected) return
    reveal()
    cover.inert = true
    cover.setAttribute('data-leaving', '')
    window.setTimeout(removeCover, COVER_LEAVE_MS)
  }, Math.max(180, COVER_HOLD_MS - performance.now()))
}

export function StartupReady({ ready, children }: { ready: boolean; children: ReactNode }) {
  useEffect(() => { if (ready) finishStartup() }, [ready])
  return <>{children}</>
}
