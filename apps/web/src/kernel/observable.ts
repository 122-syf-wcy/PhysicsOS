import { useSyncExternalStore } from 'react'

export interface Source<T> { getSnapshot(): T; subscribe(listener: () => void): () => void }
export type SelectorHook<T> = { (): T; <R>(selector: (state: T) => R): R }

/** Read the stable external snapshot once; selectors never create subscription identities. */
export function useSource<T>(source: Source<T>): T {
  return useSyncExternalStore(source.subscribe, source.getSnapshot, source.getSnapshot)
}
export function bindSource<T>(source: Source<T>): SelectorHook<T> {
  function useBound<R>(selector?: (state: T) => R): R | T {
    const value = useSource(source)
    return selector ? selector(value) : value
  }
  return useBound as SelectorHook<T>
}
const absent = { getSnapshot: () => undefined, subscribe: (_listener: () => void) => () => {} }
export function bindKeyedSource<T>(source: (key: string) => Source<T> | undefined) {
  return function useKeyed<R = T>(key: string, selector?: (state: T | undefined) => R): T | R | undefined {
    const owner: Source<T | undefined> = source(key) ?? absent
    const value = useSource(owner)
    return selector ? selector(value) : value
  }
}

export class Cell<T> implements Source<T> {
  private readonly listeners = new Set<() => void>()
  constructor(private value: T) {}
  getSnapshot = (): T => this.value
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  set(value: T): void {
    if (Object.is(value, this.value)) return
    this.value = value
    for (const listener of [...this.listeners]) { try { listener() } catch (error) { console.error('Product observer failed', error) } }
  }
}
