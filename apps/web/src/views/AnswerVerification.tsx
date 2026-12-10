import type { AnswerVerification, VerificationStatus } from '../api/python-learning.ts'
import type { ChatMessage } from '../agent/python-model.ts'
import css from './shell.module.css'

/** A verified badge describes only the listed quantities, never the whole response. */
export function PhysicsVerification({ verification, traceStatus, problemStatus }: {
  verification?: AnswerVerification; traceStatus?: VerificationStatus; problemStatus?: ChatMessage['problemStatus']
}) {
  const evidence = verification?.status === 'conflict' || traceStatus === 'conflict' ? 'conflict'
    : verification?.status === 'verified' && (traceStatus === undefined || traceStatus === 'verified') ? 'verified' : 'unverified'
  const status = problemStatus ?? evidence
  const claims = verification?.claims ?? []
  const namedClaims = claims.filter(claim => claim.status !== 'unverified' || claim.label?.trim() || claim.symbol?.trim()
    || claim.key || claim.claimedValue !== undefined || claim.claimedUnit?.trim())
  const anonymousCount = claims.length - namedClaims.length
  return <section className={css.verification} aria-label="物理核验" data-verification-status={status}>
    <span className={css.agentVerifyChip}>{status === 'stale' ? '原题已修订，需重算' : status === 'checking' ? '原题版本待核对'
      : status === 'pending' ? '题面条件待教师确认' : status === 'verified' ? '已核验数值' : status === 'conflict' ? '数值冲突，需复核' : '物理结论未核验'}</span>
    {status === 'stale' && verification?.claims.length ? <div>以下为旧版核验记录，不适用于修订后的原题。</div> : null}
    {verification?.note && verification.status === evidence && !verification.warnings.includes(verification.note) && <div>{problemStatus && '当时记录：'}{verification.note}</div>}
    {verification?.warnings.map((warning, i) => <div key={i} className={css.connectionNotice}>警告：{warning}</div>)}
    {claims.length ? <ul>{namedClaims.map((claim, i) => <li key={i}>
      {claim.label || claim.symbol || claim.key || `数值 ${i + 1}`} · {claim.claimedValue !== undefined && <>回答：{claim.claimedValue} {claim.claimedUnit}；</>}
      {claim.status === 'unverified' ? '缺少逐项证据' : <>
        引擎：{claim.expectedValue} {claim.expectedUnit}{claim.status === 'conflict' ? '（不一致）' : ''}
        <details><summary>核验依据</summary>
          场景 {claim.sceneId} v{claim.sceneRevision} · {claim.engineId} {claim.engineVersion} · {claim.verifierId} · {claim.checkIds.join('、')}
        </details>
      </>}
    </li>)}
      {anonymousCount > 0 && <li>{namedClaims.length ? '另有' : '本轮有'} {anonymousCount} 项数值缺少逐项证据</li>}
    </ul> : null}
  </section>
}
