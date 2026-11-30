import { describe, expect, it } from 'vitest'
import { createSnapshotStore, defineStore } from '../../../packages/product-ui/src/store.ts'

describe('product-owned snapshot state', () => {
  it('keeps reference identity stable until a real write and isolates action instances', () => {
    const handle = defineStore({ init: () => ({ selected: [] as string[], title: '初始' }), actions: {
      select(state: { selected: string[]; title: string }, ids: readonly string[]) { state.selected = [...ids] },
    } })
    const first = handle.create(), second = handle.create(), original = first.getSnapshot()
    expect(first.getSnapshot()).toBe(original)
    first.actions.select(['a'])
    expect(first.getSnapshot()).not.toBe(original)
    expect(first.getSnapshot().selected).toEqual(['a'])
    expect(second.getSnapshot().selected).toEqual([])
  })
  it('publishes committed state before observers and contains a broken observer', () => {
    const source = createSnapshotStore({ value: 0 }), observed: number[] = []
    const release = source.subscribe(() => { observed.push(source.getSnapshot().value) })
    source.set({ value: 2 }); release(); source.set({ value: 3 })
    expect(observed).toEqual([2])
  })
})
