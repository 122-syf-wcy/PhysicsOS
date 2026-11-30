import { describe, expect, it } from 'vitest'
import {
  anySignal,
  createAnySignalFallback,
  createTimeoutSignalFallback,
  installAbortSignalPolyfills,
  throwIfAborted,
} from '@product/utils/abort-signal.ts'

describe('AbortSignal older-browser compatibility (Chrome 109 / Safari < 17.4)', () => {
  it('createAnySignalFallback propagates abort from any input signal', () => {
    const a = new AbortController()
    const b = new AbortController()
    const combined = createAnySignalFallback([a.signal, b.signal])
    expect(combined.aborted).toBe(false)
    b.abort('cancelled-by-b')
    expect(combined.aborted).toBe(true)
    expect(combined.reason).toBe('cancelled-by-b')
  })

  it('createAnySignalFallback aborts immediately when an input is already aborted', () => {
    const a = new AbortController()
    a.abort('pre-aborted')
    const b = new AbortController()
    const combined = createAnySignalFallback([a.signal, b.signal])
    expect(combined.aborted).toBe(true)
    expect(combined.reason).toBe('pre-aborted')
  })

  it('createTimeoutSignalFallback aborts after timeout with TimeoutError', async () => {
    const sig = createTimeoutSignalFallback(25)
    expect(sig.aborted).toBe(false)
    await new Promise(resolve => setTimeout(resolve, 60))
    expect(sig.aborted).toBe(true)
    expect(() => throwIfAborted(sig)).toThrow()
  })

  it('installAbortSignalPolyfills restores missing AbortSignal.any and AbortSignal.timeout', () => {
    const ctor = AbortSignal as typeof AbortSignal & { any?: unknown; timeout?: unknown }
    const origAny = ctor.any
    const origTimeout = ctor.timeout
    try {
      Object.defineProperty(ctor, 'any', { configurable: true, writable: true, value: undefined })
      Object.defineProperty(ctor, 'timeout', { configurable: true, writable: true, value: undefined })
      expect(typeof ctor.any).toBe('undefined')
      installAbortSignalPolyfills()
      expect(typeof ctor.any).toBe('function')
      expect(typeof ctor.timeout).toBe('function')
      const c = new AbortController()
      const merged = anySignal([c.signal, AbortSignal.timeout(5000)])
      expect(merged.aborted).toBe(false)
      c.abort('done')
      expect(merged.aborted).toBe(true)
    } finally {
      Object.defineProperty(ctor, 'any', { configurable: true, writable: true, value: origAny })
      Object.defineProperty(ctor, 'timeout', { configurable: true, writable: true, value: origTimeout })
    }
  })
})
