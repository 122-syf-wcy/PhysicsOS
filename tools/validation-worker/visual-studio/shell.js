(() => {
  'use strict'

  const parentOrigin = document.querySelector('meta[name="visual-code-parent-origin"]')?.content
  if (!parentOrigin || window.parent === window) return
  // Normal playback still expects exactly { type: 'unavailable' }.
  const reportFailure = parentOrigin === 'https://viewer.physicsos-validation.invalid'

  const kindsByRole = new Map([
    ['body', ['box', 'sphere', 'cylinder']],
    ['apparatus', ['box', 'sphere', 'cylinder', 'plane']],
    ['field', ['field']],
    ['force', ['arrow']],
    ['velocity', ['arrow']],
    ['trajectory', ['trajectory']],
  ])
  const reserved = new Set(['constructor', 'prototype', '__proto__'])
  const id = (value) => typeof value === 'string' && value.length <= 128 && !/[^A-Za-z0-9_:-]/.test(value)
    && /^[A-Za-z][A-Za-z0-9_-]{0,39}(?::[A-Za-z][A-Za-z0-9_-]{0,39}){0,3}$/.test(value)
    && !value.split(':').some((part) => reserved.has(part))
  const number = (value, bound = 1e30) => Number.isFinite(value) && Math.abs(value) <= bound
  const integer = (value, max) => Number.isInteger(value) && value >= 1 && value <= max
  const list = (value, min, max) => Array.isArray(value) && value.length >= min && value.length <= max
  const vec = (value) => list(value, 3, 3) && number(value[0]) && number(value[1]) && number(value[2])
  function keys(value, required, optional = []) {
    if (value === null || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return false
    return required.every((key) => Object.hasOwn(value, key))
      && Object.keys(value).every((key) => required.includes(key) || optional.includes(key))
  }

  // Copy only this wire contract, not the parent's original structured clone.
  function checkedFrame(input) {
    if (!keys(input, ['width', 'height', 'time', 'duration', 'view', 'orbit', 'panels'])) return
    const { width, height, time, duration, view, orbit } = input
    if (!integer(width, 1600) || !integer(height, 1200) || !number(duration, 120) || duration <= 0
      || !number(time, duration) || time < 0 || (view !== 'scene' && view !== 'forces')
      || !list(orbit, 2, 2) || !number(orbit[0], Math.PI) || !number(orbit[1], Math.PI / 2)
      || !list(input.panels, 1, 2)) return
    const panels = []
    for (const panel of input.panels) {
      if (!keys(panel, ['objects'], ['trail']) || !list(panel.objects, 1, 96)) return
      const ids = new Set(), clean = { objects: [] }
      for (const object of panel.objects) {
        if (!keys(object, ['id', 'kind', 'role', 'position', 'rotation', 'size'], ['vector', 'direction'])
          || !id(object.id) || ids.has(object.id) || !kindsByRole.get(object.role)?.includes(object.kind)
          || !vec(object.position) || !vec(object.rotation) || !vec(object.size)
          || object.size[0] <= 0 || object.size[1] <= 0 || object.size[2] <= 0
          || (object.kind === 'arrow' ? !vec(object.vector) : Object.hasOwn(object, 'vector'))
          || (Object.hasOwn(object, 'direction') && !vec(object.direction))) return
        ids.add(object.id)
        const { id: objectId, kind, role, position, rotation, size } = object
        clean.objects.push({ id: objectId, kind, role, position: [...position], rotation: [...rotation], size: [...size],
          ...(object.vector ? { vector: [...object.vector] } : {}),
          ...(object.direction ? { direction: [...object.direction] } : {}) })
      }
      if (Object.hasOwn(panel, 'trail')) {
        if (!list(panel.trail, 1, 64)) return
        clean.trail = []
        for (const point of panel.trail) {
          if (!vec(point)) return
          clean.trail.push([...point])
        }
      }
      panels.push(clean)
    }
    return { width, height, time, duration, view, orbit: [...orbit], panels }
  }

  let port, worker, timeout
  let state = 'waiting', pending = 0, latest = 0, renders = 0, hasPainted = false
  let second = 0, rate = 0
  function stop(reason = 'shell-error') {
    if (state === 'stopped') return
    state = 'stopped'
    clearTimeout(timeout)
    worker?.terminate()
    if (port) {
      try {
        if (reason !== null) port.postMessage(reportFailure ? { type: 'unavailable', reason } : { type: 'unavailable' })
      } catch { /* parent is gone */ }
      port.close()
    }
  }

  function render(event) {
    const message = event.data
    if (event.ports.length !== 0 || state !== 'ready' || pending !== 0
      || !keys(message, ['type', 'seq', 'frame']) || message.type !== 'render'
      || !integer(message.seq, 2_147_483_647) || message.seq <= latest) {
      stop()
      return
    }
    const now = performance.now()
    if (now - second >= 1000) { second = now; rate = 0 }
    if (++rate > 90 || ++renders > 36_000) { stop(); return }
    const frame = checkedFrame(message.frame)
    if (!frame) { stop(); return }
    latest = pending = message.seq
    // First draw also compiles shaders. Keep the steady-state deadline tighter.
    timeout = setTimeout(() => stop('worker-timeout'), hasPainted ? 1_800 : 5_000)
    try { worker.postMessage({ type: 'render', seq: pending, frame }) } catch { stop() }
  }

  function workerMessage(event) {
    const message = event.data
    if (event.ports.length !== 0) { stop('worker-protocol'); return }
    if (state === 'starting' && keys(message, ['type']) && message.type === 'ready') {
      clearTimeout(timeout)
      state = 'ready'
      port.postMessage({ type: 'ready' })
    } else if (state === 'ready' && pending !== 0 && keys(message, ['type', 'seq'])
      && message.type === 'painted' && message.seq === pending) {
      clearTimeout(timeout)
      const seq = pending
      pending = 0
      hasPainted = true
      port.postMessage({ type: 'painted', seq })
    } else stop('worker-protocol')
  }

  window.addEventListener('message', (event) => {
    if (state !== 'waiting' || event.origin !== parentOrigin || event.source !== window.parent
      || !keys(event.data, ['type']) || event.data.type !== 'visual-code-connect' || event.ports.length !== 1) {
      for (const rejected of event.ports) rejected.close()
      return
    }
    port = event.ports[0]
    port.onmessage = render
    port.onmessageerror = () => stop()
    state = 'starting'
    if (document.hidden) { stop(); return }
    try {
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 1
      document.body.append(canvas)
      canvas.addEventListener('webglcontextlost', () => stop())
      const surface = canvas.transferControlToOffscreen()
      worker = new Worker(new URL('./work.js', location.href), { type: 'classic' })
      worker.onmessage = workerMessage
      worker.onmessageerror = () => stop()
      worker.onerror = (event) => {
        event.preventDefault()
        // Script exceptions carry ErrorEvents; a load failure can be a plain Event.
        stop(event instanceof ErrorEvent ? 'worker-error' : 'shell-error')
      }
      timeout = setTimeout(() => stop('worker-timeout'), 8_000)
      worker.postMessage({ type: 'init', canvas: surface }, [surface])
    } catch { stop() }
  })
  window.addEventListener('pagehide', () => stop(null), { once: true })
  document.addEventListener('freeze', () => stop())
  document.addEventListener('visibilitychange', () => { if (document.hidden && port) stop() })
})()
