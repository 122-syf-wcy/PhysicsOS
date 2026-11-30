import type { EventTable, JobEvent, JobTable, TaskRecord } from './types.ts'

/** In-memory durable-port implementation for tests; production supplies its own storage. */
export class MemoryJobTable implements JobTable {
  private readonly rows = new Map<string, TaskRecord>()
  get(id: string): TaskRecord | undefined { return this.rows.get(id) }
  entries(): Iterable<readonly [string, TaskRecord]> { return this.rows.entries() }
  async put(id: string, record: TaskRecord): Promise<unknown> { this.rows.set(id, structuredClone(record)); return undefined }
  async insert(id: string, record: TaskRecord): Promise<TaskRecord> {
    const existing = this.rows.get(id)
    if (existing !== undefined) return existing
    const stored = structuredClone(record)
    this.rows.set(id, stored)
    return stored
  }
  async update(id: string, change: (current: TaskRecord) => TaskRecord): Promise<TaskRecord> {
    const current = this.rows.get(id)
    if (current === undefined) throw new Error('Task not found')
    const next = structuredClone(change(current))
    this.rows.set(id, next)
    return next
  }
  async delete(id: string): Promise<unknown> { this.rows.delete(id); return undefined }
}

export class MemoryEventTable implements EventTable {
  private readonly rows = new Map<string, JobEvent>()
  get(id: string): JobEvent | undefined { return this.rows.get(id) }
  entries(): Iterable<readonly [string, JobEvent]> { return this.rows.entries() }
  async put(id: string, record: JobEvent): Promise<unknown> { this.rows.set(id, structuredClone(record)); return undefined }
  async delete(id: string): Promise<unknown> { this.rows.delete(id); return undefined }
  size(): number { return this.rows.size }
}
