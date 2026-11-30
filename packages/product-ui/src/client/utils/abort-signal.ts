/**
 * Cross-browser AbortSignal utilities and polyfill installer for older Chromium
 * (e.g., Chrome 109 on Windows 7/8) and Safari (< 17.4) where `AbortSignal.any`
 * or `AbortSignal.timeout` is unavailable.
 */

function createAbortError(message: string, name: 'AbortError' | 'TimeoutError'): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException(message, name)
  }
  const err = new Error(message)
  err.name = name
  return err
}

function abortControllerWith(controller: AbortController, reason: unknown): void {
  try {
    controller.abort(reason)
  } catch {
    controller.abort()
  }
}

export function createTimeoutSignalFallback(ms: number): AbortSignal {
  const controller = new AbortController()
  const timer = setTimeout(() => {
    abortControllerWith(controller, createAbortError('The operation timed out.', 'TimeoutError'))
  }, ms)
  if (typeof timer === 'object' && timer !== null && 'unref' in timer && typeof timer.unref === 'function') {
    timer.unref()
  }
  return controller.signal
}

export function createAnySignalFallback(signals: Iterable<AbortSignal>): AbortSignal {
  const list: AbortSignal[] = []
  for (const s of signals) {
    if (s !== undefined && s !== null) list.push(s)
  }
  const controller = new AbortController()
  for (const s of list) {
    if (s.aborted) {
      abortControllerWith(controller, 'reason' in s ? s.reason : createAbortError('The operation was aborted.', 'AbortError'))
      return controller.signal
    }
  }
  if (list.length === 0) return controller.signal
  const cleanups: Array<() => void> = []
  const cleanupAll = (): void => {
    while (cleanups.length > 0) {
      cleanups.pop()?.()
    }
  }
  for (const s of list) {
    const onAbort = (): void => {
      cleanupAll()
      abortControllerWith(controller, 'reason' in s ? s.reason : createAbortError('The operation was aborted.', 'AbortError'))
    }
    s.addEventListener('abort', onAbort, { once: true })
    cleanups.push(() => s.removeEventListener('abort', onAbort))
  }
  return controller.signal
}

export function timeoutSignal(ms: number): AbortSignal {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return AbortSignal.timeout(ms)
  }
  return createTimeoutSignalFallback(ms)
}

export function anySignal(signals: readonly (AbortSignal | undefined)[]): AbortSignal {
  const active = signals.filter((s): s is AbortSignal => s !== undefined)
  if (active.length === 1 && active[0] !== undefined) return active[0]
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.any === 'function') {
    return AbortSignal.any(active)
  }
  return createAnySignalFallback(active)
}

export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal === undefined || !signal.aborted) return
  if (typeof signal.throwIfAborted === 'function') {
    signal.throwIfAborted()
    return
  }
  throw ('reason' in signal && signal.reason !== undefined)
    ? signal.reason
    : createAbortError('The operation was aborted.', 'AbortError')
}

export function installAbortSignalPolyfills(): void {
  if (typeof AbortSignal === 'undefined') return
  const ctor = AbortSignal as typeof AbortSignal & {
    any?: (signals: Iterable<AbortSignal>) => AbortSignal
    timeout?: (ms: number) => AbortSignal
  }
  if (typeof ctor.timeout !== 'function') {
    Object.defineProperty(ctor, 'timeout', {
      configurable: true,
      writable: true,
      value: (ms: number) => createTimeoutSignalFallback(ms),
    })
  }
  if (typeof ctor.any !== 'function') {
    Object.defineProperty(ctor, 'any', {
      configurable: true,
      writable: true,
      value: (signals: Iterable<AbortSignal>) => createAnySignalFallback(signals),
    })
  }
  if (typeof ctor.prototype.throwIfAborted !== 'function') {
    Object.defineProperty(ctor.prototype, 'throwIfAborted', {
      configurable: true,
      writable: true,
      value: function throwIfAbortedPolyfill(this: AbortSignal) {
        if (this.aborted) {
          throw ('reason' in this && this.reason !== undefined)
            ? this.reason
            : createAbortError('The operation was aborted.', 'AbortError')
        }
      },
    })
  }
}
