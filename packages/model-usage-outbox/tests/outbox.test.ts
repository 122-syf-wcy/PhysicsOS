import { mkdtemp, readFile, writeFile, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { ModelUsageOutbox, type ModelReceipt, type ModelUsageOutboxRecord, type OutboxErasureRecord, type ReceiptTable } from '../src/index.ts'
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'model-usage-outbox-')); onTestFinished(() => rm(directory, { recursive: true, force: true }))
  const file = join(directory, 'rows.json'); await writeFile(file, '{}')
  const table = async (): Promise<ReceiptTable> => {
    const rows = new Map<string, ModelUsageOutboxRecord>(Object.entries(JSON.parse(await readFile(file, 'utf8'))))
    const save = async () => { await writeFile(file + '.tmp', JSON.stringify(Object.fromEntries(rows))); await rename(file + '.tmp', file) }
    return { get: id => rows.get(id), entries: () => rows.entries(), put: async (id, value) => { rows.set(id, value); await save() }, delete: async id => { rows.delete(id); await save() } }
  }
  return { table }
}
describe('caller-owned durable model receipts', () => {
  it('retains exact measured usage and original occurrence through an unavailable sink and restart', async () => {
    const f = await fixture(); const errors: string[] = []; const table = await f.table()
    const first = new ModelUsageOutbox({ source: 'moderation', table, sink: () => undefined, onError: phase => errors.push(phase), now: () => new Date('2026-11-10T15:59:00Z'), id: () => 'stable-call' })
    await first.initialize(); const attempt = await first.begin({ provider: 'route', model: 'model' })
    await attempt.finish({ inputTokens: 31, outputTokens: 7, cacheReadTokens: 9 }); await first.close()
    expect(table.get(attempt.id)?.receipt.usage).toEqual({ inputTokens: 31, outputTokens: 7, cacheReadTokens: 9 })
    const delivered: ModelReceipt[] = []
    const restarted = new ModelUsageOutbox({ source: 'moderation', table: await f.table(), sink: () => ({ recordModelReceipt: async receipt => { delivered.push(receipt) } }), onError: phase => errors.push(phase) })
    await restarted.initialize(); await restarted.flush(); await restarted.close()
    expect(delivered).toHaveLength(1)
    expect(delivered[0]).toMatchObject({ id: attempt.id, occurredAt: '2026-11-10T15:59:00.000Z', usage: { inputTokens: 31, outputTokens: 7, cacheReadTokens: 9 } })
    expect(errors).toContain('deliver')
  })
  it('retries a lost sink response with the identical receipt instead of counting another model call', async () => {
    const f = await fixture(); const delivered: ModelReceipt[] = []; let fail = true
    const outbox = new ModelUsageOutbox({ source: 'paper', table: await f.table(), sink: () => ({ recordModelReceipt: async receipt => { delivered.push(receipt); if (fail) throw new Error('Transient response loss') } }), onError: () => undefined })
    await outbox.initialize()
    const attempt = await outbox.withOwner({ schoolId: 'school', userKey: 'teacher' }, () => outbox.begin({ provider: 'route', model: 'vision' }))
    await attempt.finish({ inputTokens: 3, outputTokens: 2 })
    await expect(outbox.flush()).rejects.toThrow('Transient response loss')
    fail = false; await outbox.flush(); await outbox.close()
    expect(delivered.length).toBeGreaterThanOrEqual(2)
    expect(delivered.at(-1)).toEqual(delivered[0])
    expect(delivered[0]?.owner).toEqual({ schoolId: 'school', userKey: 'teacher' })
  })
  it('marks an actually started interrupted call as missing without manufacturing zero tokens', async () => {
    const f = await fixture(); const first = new ModelUsageOutbox({ source: 'paper', table: await f.table(), sink: () => undefined, onError: () => undefined })
    await first.initialize(); const attempt = await first.begin({ provider: 'route', model: 'vision' }); await first.close()
    const delivered: ModelReceipt[] = []
    const next = new ModelUsageOutbox({ source: 'paper', table: await f.table(), sink: () => ({ recordModelReceipt: async receipt => { delivered.push(receipt) } }), onError: () => undefined })
    await next.initialize(); await next.flush(); await next.close()
    expect(delivered).toHaveLength(1); expect(delivered[0]?.id).toBe(attempt.id); expect(delivered[0]?.usage).toBeUndefined()
  })
  it('durably abandons an admitted but undispatched call so restart emits no receipt', async () => {
    const f = await fixture(); const delivered: ModelReceipt[] = []
    const sink = () => ({ recordModelReceipt: async (receipt: ModelReceipt) => { delivered.push(receipt) } })
    const first = new ModelUsageOutbox({ source: 'paper', table: await f.table(), sink, onError: () => undefined })
    await first.initialize(); const attempt = await first.begin({ provider: 'route', model: 'vision' }); await attempt.abandon(); await first.close()
    const next = new ModelUsageOutbox({ source: 'paper', table: await f.table(), sink, onError: () => undefined })
    await next.initialize(); await next.flush(); await next.close()
    expect(delivered).toEqual([])
  })

  it('suppresses a delayed finish after a durable owner erase while retaining other accounts and system receipts', async () => {
    const f = await fixture(), table = await f.table(), rows = new Map<string, OutboxErasureRecord>()
    const erasures = { get: (owner: string) => rows.get(owner), put: async (owner: string, row: OutboxErasureRecord) => { rows.set(owner, row) } }
    const options = { source: 'paper' as const, table, erasures, sink: () => undefined, onError: () => {} }
    const outbox = new ModelUsageOutbox(options)
    const request = { requestId: 'delete-1', userKey: 'school:alice', userId: 'alice-v1', schoolId: 'school' }
    const late = await outbox.withOwner(request, () => outbox.begin({ provider: 'route', model: 'vision' }))
    const other = await outbox.withOwner({ schoolId: 'school', userKey: 'school:bob', userId: 'bob-v1' }, () => outbox.begin({ provider: 'route', model: 'vision' }))
    const system = await outbox.begin({ provider: 'route', model: 'moderation' })
    await other.finish({ inputTokens: 8, outputTokens: 2 }); await system.finish()
    await outbox.eraseAccount(request)
    await late.finish({ inputTokens: 100, outputTokens: 40 })
    expect(table.get(late.id)).toBeUndefined()
    expect(table.get(other.id)).toBeDefined(); expect(table.get(system.id)).toBeDefined()
    expect(rows.get(request.userKey)).toMatchObject({ ...request, complete: true })
    await outbox.close()
    const reopened = new ModelUsageOutbox({ ...options, table: await f.table() })
    await expect(reopened.withOwner(request, () => reopened.begin({ provider: 'route', model: 'vision' }))).rejects.toThrow('erasure is pending')
    const replacement = await reopened.withOwner({ ...request, userId: 'alice-v2' }, () => reopened.begin({ provider: 'route', model: 'vision' }))
    await replacement.finish({ inputTokens: 1, outputTokens: 1 })
    expect(reopened.options.table.get(replacement.id)?.receipt.owner?.userId).toBe('alice-v2')
    await reopened.close()
  })

  it('persists only the erasure schema fields from a wider lifecycle request', async () => {
    const f = await fixture(), writes: OutboxErasureRecord[] = []
    const erasures = { get: () => undefined, put: async (_owner: string, row: OutboxErasureRecord) => { writes.push(row) } }
    const outbox = new ModelUsageOutbox({ source: 'moderation', table: await f.table(), erasures, sink: () => undefined, onError: () => {} })
    const fence = { requestId: 'delete-1', userKey: 'school:alice', userId: 'alice-v1', schoolId: 'school' }
    const request = { ...fence, username: 'alice' }
    try {
      await outbox.eraseAccount(request)
      expect(writes).toEqual([{ ...fence, complete: false }, { ...fence, complete: true }])
    } finally { await outbox.close() }
  })

  it('holds erasure pending until an already-sending owner receipt actually settles', async () => {
    const f = await fixture(), table = await f.table(), rows = new Map<string, OutboxErasureRecord>()
    const erasures = { get: (owner: string) => rows.get(owner), put: async (owner: string, row: OutboxErasureRecord) => { rows.set(owner, row) } }
    let sent!: () => void, release!: () => void
    const started = new Promise<void>(resolve => { sent = resolve }), held = new Promise<void>(resolve => { release = resolve })
    const outbox = new ModelUsageOutbox({ source: 'paper', table, erasures, sink: () => ({ recordModelReceipt: async () => { sent(); await held } }), onError: () => {} })
    const request = { requestId: 'delete-1', userKey: 'school:alice', userId: 'alice-v1', schoolId: 'school' }
    const attempt = await outbox.withOwner(request, () => outbox.begin({ provider: 'route', model: 'vision' }))
    await attempt.finish({ inputTokens: 3, outputTokens: 2 })
    const flushing = outbox.flush()
    await started
    let completed = false
    const erasing = outbox.eraseAccount(request).then(() => { completed = true })
    await Promise.resolve()
    expect(completed).toBe(false)
    release()
    await flushing; await erasing
    expect(table.get(attempt.id)).toBeUndefined()
    await outbox.close()
  })
})
