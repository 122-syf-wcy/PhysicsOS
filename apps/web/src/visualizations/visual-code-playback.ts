const loopback = new Set(['localhost', '127.0.0.1', '[::1]'])
const dnsLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const runtimePrefix = /^[a-f0-9]{32}$/
const ticketPath = /^\/v1\/[A-Za-z0-9_-]{60,1800}\/$/
const domainEnd = /^[a-z][a-z0-9-]{0,61}[a-z0-9]$/
const isDns = (labels: string[]) => labels.length >= 2 && labels.every(label => dnsLabel.test(label)) && domainEnd.test(labels[labels.length - 1]!)

/** Only the same-origin playback API supplies this input. Match its fail-closed site check. */
export function isolatedPlaybackUrl(input: string, appOrigin: string): URL | undefined {
  if (!/^https?:\/\//.test(input) || input.length > 8192 || /[\s\\]/.test(input)) return
  try {
    const url = new URL(input), app = new URL(appOrigin)
    if (url.origin === app.origin || url.username || url.password || url.search || url.hash || !ticketPath.test(url.pathname)) return
    if (loopback.has(app.hostname) && loopback.has(url.hostname)) return url
    if (url.protocol !== 'https:' || app.protocol !== 'https:' || url.port) return
    const host = url.hostname.split('.'), parent = app.hostname.split('.')
    if (host.length < 3 || !runtimePrefix.test(host[0]!) || !isDns(host) || !isDns(parent)) return
    if (host.slice(-2).join('.') !== parent.slice(-2).join('.')) return url
  } catch { /* Do not mount an iframe for an invalid or non-isolated address. */ }
}

const readyDeadline = 9_000
const firstPaintDeadline = 5_250
const paintDeadline = 2_000
export type CodeRenderFailure = 'unavailable' | 'expired'

interface FrameConnection {
  enqueue: (frame: () => unknown) => void
  close: () => void
}

/** One transferable channel, one render in flight, and at most the newest pending frame. */
export function connectVisualCode(
  target: Pick<Window, 'postMessage'>,
  origin: string,
  expiresAt: number,
  onPainted: () => void,
  onUnavailable: (reason: CodeRenderFailure) => void,
): FrameConnection {
  const { port1, port2 } = new MessageChannel()
  let state: 'connecting' | 'ready' | 'closed' = 'connecting'
  let pending: (() => unknown) | undefined, sequence = 0, waiting = 0
  let timeout: ReturnType<typeof setTimeout> | undefined
  const close = () => {
    state = 'closed'; pending = undefined
    clearTimeout(timeout)
    port1.onmessage = null; port1.onmessageerror = null
    port1.close()
  }
  const fail = (reason: CodeRenderFailure = 'unavailable') => {
    if (state === 'closed') return
    close(); onUnavailable(reason)
  }
  const checkExpiry = () => {
    if (Date.now() < expiresAt) return true
    fail('expired'); return false
  }
  const flush = () => {
    if (state !== 'ready' || waiting || !pending || !checkExpiry()) return
    const frame = pending; pending = undefined
    try {
      waiting = ++sequence
      port1.postMessage({ type: 'render', seq: waiting, frame: frame() })
      timeout = setTimeout(fail, waiting === 1 ? firstPaintDeadline : paintDeadline)
    } catch { fail() }
  }
  port1.onmessage = ({ data, ports }: MessageEvent<unknown>) => {
    if (ports.length) { for (const port of ports) port.close(); return }
    if (state === 'closed' || !checkExpiry() || !data || typeof data !== 'object' || Array.isArray(data) || !('type' in data)) return
    const keys = Object.keys(data).length
    if (data.type === 'unavailable' && keys === 1) { fail(); return }
    if (state === 'connecting' && data.type === 'ready' && keys === 1) {
      clearTimeout(timeout); state = 'ready'; flush()
    } else if (state === 'ready' && waiting && data.type === 'painted' && 'seq' in data && data.seq === waiting && keys === 2) {
      clearTimeout(timeout); waiting = 0; onPainted(); flush()
    }
  }
  port1.onmessageerror = () => fail()
  timeout = setTimeout(fail, readyDeadline)
  try {
    if (checkExpiry()) target.postMessage({ type: 'visual-code-connect' }, origin, [port2])
    else port2.close()
  } catch { port2.close(); fail() }
  return { enqueue: frame => { if (state !== 'closed' && checkExpiry()) { pending = frame; flush() } }, close }
}
