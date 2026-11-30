import type { TaskRecord } from './types.ts'

const object = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const string = (value: unknown, max = 1000): value is string => typeof value === 'string' && value.length > 0 && value.length <= max
const integer = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const digest = (value: unknown): boolean => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const date = (value: unknown): boolean => typeof value === 'string' && Number.isFinite(Date.parse(value))

/** Validate persisted tasks without depending on a host's schema library. */
export function parseTaskRecord(value: unknown): TaskRecord {
  const fail = (): never => { throw new Error('Invalid persisted generation task') }
  if (!object(value) || !string(value.id, 200) || !['experiment-code', 'web-research'].includes(String(value.kind))
    || !object(value.owner) || !string(value.owner.userKey, 300) || !string(value.owner.ownerSessionId, 200)
    || !object(value.input) || !digest(value.input.inputSha256)
    || !['queued', 'running', 'candidate', 'validating', 'ready', 'failed', 'cancelled', 'superseded'].includes(String(value.status))
    || !integer(value.leaseEpoch) || !integer(value.budgetMs) || value.budgetMs === 0
    || !date(value.createdAt) || !date(value.updatedAt) || !Array.isArray(value.attempts) || value.attempts.length > 128) return fail()
  if (value.input.sceneId !== undefined && !string(value.input.sceneId, 200)
    || value.input.sceneRevision !== undefined && !integer(value.input.sceneRevision)
    || value.input.requestSha256 !== undefined && !digest(value.input.requestSha256)
    || value.input.scene !== undefined && !object(value.input.scene)
    || value.leaseExpiresAt !== undefined && !date(value.leaseExpiresAt)
    || value.publishedAt !== undefined && !date(value.publishedAt)
    || value.modelAttempts !== undefined && !integer(value.modelAttempts)
    || value.maxAttempts !== undefined && (!integer(value.maxAttempts) || value.maxAttempts < 1 || value.maxAttempts > 8)
    || value.resultSha256 !== undefined && !digest(value.resultSha256)) return fail()
  for (const attempt of value.attempts) {
    if (!object(attempt) || attempt.taskId !== value.id || !integer(attempt.index)
      || !['running', 'passed', 'rejected', 'infrastructure-failed', 'cancelled'].includes(String(attempt.status))
      || !date(attempt.startedAt) || attempt.finishedAt !== undefined && !date(attempt.finishedAt)
      || attempt.candidateRef !== undefined && !string(attempt.candidateRef, 300)
      || attempt.candidateSha256 !== undefined && !digest(attempt.candidateSha256)) return fail()
    if (attempt.validation !== undefined) {
      const report = attempt.validation
      if (!object(report) || report.version !== 1 || typeof report.passed !== 'boolean' || !digest(report.candidateSha256)
        || !date(report.finishedAt) || !date(report.expiresAt) || !object(report.binding)
        || report.binding.taskId !== value.id || !integer(report.binding.leaseEpoch)
        || report.binding.userKey !== value.owner.userKey || report.binding.ownerSessionId !== value.owner.ownerSessionId
        || report.binding.sceneId !== value.input.sceneId || report.binding.sceneRevision !== value.input.sceneRevision
        || report.binding.inputSha256 !== value.input.inputSha256 || !Array.isArray(report.checks) || report.checks.length > 20
        || report.checks.some(check => !object(check) || !string(check.name, 80) || typeof check.passed !== 'boolean'
          || check.detail !== undefined && (typeof check.detail !== 'string' || check.detail.length > 600))) return fail()
    }
  }
  if (value.pendingEvents !== undefined && (!Array.isArray(value.pendingEvents) || value.pendingEvents.length > 512
    || value.pendingEvents.some(event => !object(event) || !string(event.id, 200) || event.taskId !== value.id || !integer(event.seq)
      || !['task', 'attempt', 'validated', 'failed', 'cancelled', 'superseded'].includes(String(event.kind)) || !date(event.at) || !object(event.payload)))) return fail()
  return structuredClone(value) as unknown as TaskRecord
}

/** Minimal parser accepted by storage adapters including the legacy Domain. */
export const taskRecordSchema = {
  parse: parseTaskRecord,
  safeParse: (value: unknown): { success: boolean } => { try { parseTaskRecord(value); return { success: true } } catch { return { success: false } } },
}
