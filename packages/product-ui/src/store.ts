import { useSyncExternalStore } from 'react'

export interface ObservableSnapshot<T> { getSnapshot(): T; subscribe(listener: () => void): () => void }
export interface SnapshotStore<T> extends ObservableSnapshot<T> { set(next: T): void; update(mutator: (draft: T) => void): void }
export type SnapshotSelectorHook<T> = <S>(selector: (state: T) => S) => S
export interface StoreInstance<T, A extends Record<string, (...args: never[]) => void>> extends ObservableSnapshot<T> {
  readonly actions: { [K in keyof A]: A[K] extends (draft: T, ...args: infer P) => void ? (...args: P) => void : never }
  clearPersisted(): void
}
export interface StoreHandle<T, A extends Record<string, (...args: never[]) => void>> {
  readonly spec: { readonly init: () => T; readonly persist?: string; readonly actions: A }
  create(scopeKey?: string): StoreInstance<T, A>
}

function copy<T>(value: T): T {
  if (typeof structuredClone === 'function') return structuredClone(value)
  return JSON.parse(JSON.stringify(value)) as T
}

/** Small product-owned external snapshot source; no Cordis or plugin binding. */
export function createSnapshotStore<T>(initial: T, options?: { persist?: { name: string }; flush?: 'sync' | 'raf' }): SnapshotStore<T> {
  let value = initial
  const listeners = new Set<() => void>()
  let scheduled = false
  const notify = (): void => {
    if (options?.flush === 'raf' && typeof requestAnimationFrame === 'function') {
      if (scheduled) return
      scheduled = true
      requestAnimationFrame(() => { scheduled = false; for (const listener of [...listeners]) { try { listener() } catch (error) { console.error('Product state observer failed', error) } } })
    } else for (const listener of [...listeners]) { try { listener() } catch (error) { console.error('Product state observer failed', error) } }
  }
  if (options?.persist && typeof localStorage !== 'undefined') {
    try { const saved = localStorage.getItem(options.persist.name); if (saved !== null) value = JSON.parse(saved) as T } catch (error) { console.warn('Could not restore product state', error) }
  }
  const store: SnapshotStore<T> = {
    getSnapshot: () => value,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
    set(next) {
      if (Object.is(value, next)) return
      value = next
      if (options?.persist && typeof localStorage !== 'undefined') { try { localStorage.setItem(options.persist.name, JSON.stringify(next)) } catch (error) { console.warn('Could not persist product state', error) } }
      notify()
    },
    update(mutator) { const next = copy(value); mutator(next); store.set(next) },
  }
  return store
}

/** Root-scoped action handle used by canvas and chat presentation state. */
export function defineStore<T, A extends Record<string, (draft: T, ...args: never[]) => void>>(spec: {
  readonly init: () => T
  readonly persist?: string
  readonly actions: A
}): StoreHandle<T, A> {
  return {
    spec,
    create(scopeKey) {
      const key = spec.persist === undefined ? undefined : scopeKey === undefined ? spec.persist : `${spec.persist}.${scopeKey}`
      const state = createSnapshotStore(spec.init(), key ? { persist: { name: key } } : undefined)
      const actions = Object.fromEntries(Object.entries(spec.actions).map(([name, action]) => [name, (...args: unknown[]) => {
        state.update(draft => (action as (draft: T, ...values: unknown[]) => void)(draft, ...args))
      }])) as StoreInstance<T, A>['actions']
      return { getSnapshot: state.getSnapshot, subscribe: state.subscribe, actions,
        clearPersisted: () => { if (key && typeof localStorage !== 'undefined') localStorage.removeItem(key) } }
    },
  }
}

export function useStoreSelector<T, S>(source: ObservableSnapshot<T>, selector: (state: T) => S): S {
  return selector(useSyncExternalStore(source.subscribe, source.getSnapshot, source.getSnapshot))
}
export function shallowEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (typeof a !== 'object' || a === null || typeof b !== 'object' || b === null) return false
  const ak = Object.keys(a), bk = Object.keys(b)
  return ak.length === bk.length && ak.every(key => Object.is(Reflect.get(a, key), Reflect.get(b, key)))
}
