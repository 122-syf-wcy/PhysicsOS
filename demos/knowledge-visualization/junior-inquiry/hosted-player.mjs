import { COURSEWARE_MESSAGE_BYTES, COURSEWARE_PROTOCOL, coursewareMessageSize } from '../../../packages/product-ui/src/client/courseware/protocol.ts'

export const stageSize = { width: 1280, height: 720 }

const connectKeys = ['type', 'protocol', 'nonce']
const commandKeys = ['type', 'protocol', 'seq', 'requestId', 'command']
const gotoKeys = [...commandKeys, 'slideId']
const ident = /^[A-Za-z0-9_-]{1,128}$/

function hasKeys(data, keys) {
  if (!data || typeof data !== 'object' || Object.getPrototypeOf(data) !== Object.prototype) return false
  const present = Object.keys(data)
  return present.length === keys.length && present.every(key => keys.includes(key))
}

function exactOrigin(value) {
  try {
    const url = new URL(value)
    return url.origin === value && (url.protocol === 'https:' || url.protocol === 'http:')
  } catch { return false }
}

export function connectHostedPlayer({ state, command }) {
  const query = new URLSearchParams(location.search)
  const [nonce, ...extraNonces] = query.getAll('cwNonce')
  const [origin, ...extraOrigins] = query.getAll('parentOrigin')
  const parent = window.parent
  const ready = { type: 'courseware/ready', protocol: COURSEWARE_PROTOCOL, nonce }
  if (parent === window || !nonce || extraNonces.length || extraOrigins.length ||
    !exactOrigin(origin) || coursewareMessageSize(ready) >= 256) return

  let port, incoming = 0, outgoing = 0, queued, lastState, forceQueued = false
  const receivedAt = []
  function post(type, fields) {
    port.postMessage({ type: `courseware/${type}`, protocol: COURSEWARE_PROTOCOL, seq: ++outgoing, ...fields })
  }
  function publish(force = false) {
    clearTimeout(queued)
    queued = undefined
    force ||= forceQueued
    forceQueued = false
    if (!port) return
    const next = state()
    if (!next) return
    const serialized = JSON.stringify(next)
    if (force || serialized !== lastState) {
      lastState = serialized
      post('state', next)
    }
  }
  function changed(force = false) {
    if (!port) return
    forceQueued ||= force
    if (queued === undefined) queued = setTimeout(publish, 50)
  }
  function close() {
    window.removeEventListener('message', connect)
    clearTimeout(queued)
    if (port) {
      port.onmessage = port.onmessageerror = null
      port.close()
      port = undefined
    }
  }
  function receive(event) {
    if (event.ports.length) {
      for (const extra of event.ports) extra.close()
      close()
      return
    }
    const data = event.data
    if (!hasKeys(data, data?.command === 'goto' ? gotoKeys : commandKeys) ||
      data.type !== 'courseware/command' || data.protocol !== COURSEWARE_PROTOCOL ||
      !Number.isSafeInteger(data.seq) || data.seq <= incoming ||
      typeof data.requestId !== 'string' || !data.requestId.length || data.requestId.length > 128 ||
      typeof data.command !== 'string' || (data.command === 'goto' && (typeof data.slideId !== 'string' || !ident.test(data.slideId))) ||
      coursewareMessageSize(data) > COURSEWARE_MESSAGE_BYTES) return

    const now = performance.now()
    while (receivedAt.length && receivedAt[0] <= now - 1000) receivedAt.shift()
    if (receivedAt.length >= 90) { close(); return }
    receivedAt.push(now)
    incoming = data.seq

    const ok = command(data.command, data.slideId)
    post('ack', ok ? { requestId: data.requestId, ok } : { requestId: data.requestId, ok, error: 'unsupported-command-or-slide' })
    // The parent ignores state while a command is pending. Always follow the ack.
    // During viewport drags the parent also requests state; coalesce those reports.
    if (data.command === 'state') changed(true)
    else publish(true)
  }
  function connect(event) {
    const data = event.data
    if (data?.type !== 'courseware/connect') return
    if (event.source !== parent || event.origin !== origin || event.ports.length !== 1 ||
      !hasKeys(data, connectKeys) || data.protocol !== COURSEWARE_PROTOCOL || data.nonce !== nonce) {
      for (const extra of event.ports) extra.close()
      return
    }
    window.removeEventListener('message', connect)
    port = event.ports[0]
    port.onmessage = receive
    port.onmessageerror = close
    port.start()
    publish(true)
  }
  window.addEventListener('message', connect)
  window.addEventListener('pagehide', close, { once: true })
  parent.postMessage(ready, origin)
  return changed
}
