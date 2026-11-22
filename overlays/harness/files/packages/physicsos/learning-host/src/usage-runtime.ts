/** Runtime bridge for exact Session owners and proved Agent descendants. */
import type { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-query'
import type {} from '@deepseek-ai/dsh-agent'
import type { UsageService } from './usage-service.ts'
import type { UsageOwner } from './usage-types.ts'
import { LearningError } from './identity.ts'
export interface UsageOwnedSession extends UsageOwner {
  readonly sessionId: string
}
export interface UsageOwnership {
  readonly ownerForSession: (sessionId: string) => UsageOwner | undefined
  readonly ownedSessions: () => Iterable<UsageOwnedSession>
}
export class UsageRuntime {
  private readonly releases: (() => void)[] = []
  private readonly lifetime = new AbortController()
  private running: Promise<void> | undefined
  private readonly pendingSessions = new Set<string>()
  private fullScanPending = false
  private closed = false
  private isClosed(): boolean {
    return this.closed
  }
  private constructor(
    private readonly ctx: Context,
    private readonly service: UsageService,
    private readonly ownership: UsageOwnership,
    private readonly onError: (error: Error) => void,
  ) {
    this.releases.push(ctx.on('session/event', session => this.scheduleSession(session.id)))
    this.releases.push(ctx.on('agent/created', ({ agent }) => this.scheduleSession(agent.id)))
    this.releases.push(ctx.on('domain/changed', change => {
      if (change.domain === 'physicsos_auth' && change.table === 'api_resources')
        this.scheduleFullScan()
    }))
  }
  /**
   * Mount usage observers.
   * @param ctx - Session and Agent services.
   * @param service - Durable usage service.
   * @param ownership - Exact auth inventory.
   * @param options - Safe diagnostics.
   * @returns Ready runtime.
   */
  static async create(
    ctx: Context,
    service: UsageService,
    ownership: UsageOwnership,
    options: { readonly onError?: (error: Error) => void } = {},
  ): Promise<UsageRuntime> {
    const runtime = new UsageRuntime(ctx, service, ownership, options.onError ?? (() => {}))
    setImmediate(() => {
      if (!runtime.closed) void runtime.flush().catch(runtime.onError)
    })
    return runtime
  }
  private same(left: UsageOwner | undefined, right: UsageOwner | undefined): boolean {
    return left !== undefined && right !== undefined && left.schoolId === right.schoolId && left.userKey === right.userKey
  }
  private async owned(): Promise<Map<string, UsageOwner>> {
    const found = new Map<string, UsageOwner>()
    for (const row of this.ownership.ownedSessions()) {
      if (this.same(row, this.ownership.ownerForSession(row.sessionId))) found.set(row.sessionId, row)
    }
    const bindings = this.service.childBindings()
    let changed = true
    while (changed) {
      changed = false
      for (const child of bindings) {
        if (found.has(child.sessionId)) continue
        const exact = this.ownership.ownerForSession(child.sessionId)
        if (exact !== undefined || !this.same(found.get(child.parentSessionId), child)) continue
        found.set(child.sessionId, child)
        changed = true
      }
    }
    const agents = this.ctx.get('agents')
    if (agents !== undefined) {
      const live = agents.list()
      for (const [parentId, owner] of found) {
        const parent = agents.get(SessionId(parentId))
        if (parent === undefined) continue
        for (const child of live) {
          if (found.has(child.id) || this.ownership.ownerForSession(child.id) !== undefined || !agents.isOwnedBy(child.id, parent)) continue
          if (!this.same(found.get(parentId), owner) || agents.get(child.id) !== child) continue
          await this.service.bindChild({
            sessionId: child.id,
            parentSessionId: parentId,
            schoolId: owner.schoolId,
            userKey: owner.userKey,
            createdAt: new Date().toISOString(),
          })
          if (
            this.ownership.ownerForSession(child.id) === undefined &&
            agents.get(child.id) === child &&
            agents.isOwnedBy(child.id, parent)
          )
            found.set(child.id, owner)
        }
      }
    }
    return found
  }
  private async scanSession(sessionId: string, owner: UsageOwner): Promise<void> {
    if (this.closed) return
    const exact = this.ownership.ownerForSession(sessionId)
    if (exact !== undefined && !this.same(exact, owner)) return
    const query = this.ctx.get('sessionQuery')
    if (query === undefined) throw new LearningError(503, 'USAGE_SESSION_QUERY_UNAVAILABLE', 'Session usage history is unavailable.')
    try {
      using observation = await query.observeSession(SessionId(sessionId), { projectionMode: 'none', signal: this.lifetime.signal })
      if (!this.same(this.currentOwner(sessionId), owner)) return
      // The observation is one immutable cut; bounded passes share its exact inherited boundary.
      while (!this.isClosed() && this.same(this.currentOwner(sessionId), owner) && this.service.sessionCursor(sessionId) < observation.cursor) {
        const before = this.service.sessionCursor(sessionId)
        await this.service.ingestSession({
          sessionId,
          owner,
          inheritedEventCount: observation.inheritedEventCount,
          events: observation.events,
        })
        if (this.service.sessionCursor(sessionId) <= before)
          throw new LearningError(503, 'USAGE_CHECKPOINT_STALLED', 'Session usage did not reach its durable checkpoint.')
      }
      if (!this.isClosed() && this.same(this.currentOwner(sessionId), owner))
        await this.service.sessionAvailability(sessionId, owner, true)
    } catch {
      if (this.isClosed() || !this.same(this.currentOwner(sessionId), owner)) return
      await this.service.sessionAvailability(sessionId, owner, false)
      this.onError(new LearningError(503, 'USAGE_SESSION_UNAVAILABLE', 'One owned session could not be accounted.'))
    }
  }
  private async yieldToHost(): Promise<void> {
    await new Promise<void>(resolve => setImmediate(resolve))
  }
  private async scan(): Promise<void> {
    const owners = await this.owned()
    for (const [sessionId, owner] of owners) {
      if (this.closed) return
      await this.scanSession(sessionId, owner)
      await this.yieldToHost()
    }
  }
  private scheduleSession(sessionId: string): void {
    if (this.closed) return
    this.pendingSessions.add(sessionId)
    void this.drain().catch(this.onError)
  }
  private scheduleFullScan(): void {
    if (this.closed) return
    this.fullScanPending = true
    void this.drain().catch(this.onError)
  }
  private drain(): Promise<void> {
    if (this.closed) return Promise.resolve()
    if (this.running !== undefined) return this.running
    const task = (async () => {
      while (!this.closed && (this.fullScanPending || this.pendingSessions.size > 0)) {
        if (this.fullScanPending) {
          this.fullScanPending = false
          this.pendingSessions.clear()
          await this.scan()
          continue
        }
        const sessionIds = [...this.pendingSessions]
        this.pendingSessions.clear()
        const owners = await this.owned()
        for (const sessionId of sessionIds) {
          if (this.closed) return
          const owner = owners.get(sessionId)
          if (owner !== undefined) await this.scanSession(sessionId, owner)
          await this.yieldToHost()
        }
      }
    })().catch(() => {
      // Provider/session errors may contain user text; expose only this numerical-accounting failure.
      throw new LearningError(503, 'USAGE_HISTORY_UNAVAILABLE', 'Some session usage could not be read or durably recorded.')
    })
    this.running = task
    const settled = (): void => {
      if (this.running !== task) return
      this.running = undefined
      if (this.closed) return
      if (this.fullScanPending || this.pendingSessions.size > 0)
        queueMicrotask(() => { void this.drain().catch(this.onError) })
    }
    void task.then(settled, settled)
    return task
  }
  private currentOwner(sessionId: string): UsageOwner | undefined {
    const bindings = new Map(this.service.childBindings().map(row => [row.sessionId, row]))
    const visited = new Set<string>()
    let current = sessionId,
      expected: UsageOwner | undefined
    while (!visited.has(current)) {
      visited.add(current)
      const exact = this.ownership.ownerForSession(current)
      if (exact !== undefined) return expected === undefined || this.same(exact, expected) ? exact : undefined
      const binding = bindings.get(current)
      if (binding === undefined || (expected !== undefined && !this.same(binding, expected))) return undefined
      expected = binding
      current = binding.parentSessionId
    }
    return undefined
  }
  /** Catch up exact owners and retained observations. @returns Completion after admitted notifications settle. */
  flush(): Promise<void> {
    if (this.closed) return Promise.resolve()
    this.fullScanPending = true
    return this.drain()
  }
  /** Detach observers before service closure. @returns Completion after retained observations settle. */
  async dispose(): Promise<void> {
    if (this.closed) return
    this.closed = true
    this.pendingSessions.clear()
    this.fullScanPending = false
    for (const release of this.releases.splice(0)) release()
    this.lifetime.abort()
    await this.running?.catch(() => {})
  }
}
