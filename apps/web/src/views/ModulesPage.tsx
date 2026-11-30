import { useEffect, useState } from 'react'
import { request } from '../api/http.ts'
import type { ProductRuntime } from '../product-runtime.ts'
import css from './shell.module.css'
interface ModuleEntry { id: string; name: string; version: string; source: 'official' | 'physicsos'; compatibility: 'compatible' | 'incompatible' | 'unknown'; status: 'enabled' | 'disabled' | 'failed'; capabilities: string[]; description?: string; publisher: string; integrity: 'verified' | 'missing' }
interface ModuleState { entries: ModuleEntry[]; updatedAt: string; pinnedHarnessVersion?: string }

/** Only server-verified fixed product modules are controllable. Descriptors never load JavaScript. */
export default function ModulesPage({ runtime }: { runtime: ProductRuntime }) {
  const [state, setState] = useState<ModuleState>(), [error, setError] = useState<string>(), [busy, setBusy] = useState<string>(), [revision, refresh] = useState(0)
  const owner = runtime.accountKey(), isAdmin = runtime.account()?.role === 'SUPER_ADMIN'
  useEffect(() => {
    if (!isAdmin) return
    const controller = new AbortController()
    setState(undefined); setError(undefined)
    void request<ModuleState>('/physicsos/plugins/state', { signal: controller.signal }).then(value => {
      if (!Array.isArray(value.entries)) throw new Error('模块状态格式无效。')
      if (!controller.signal.aborted && runtime.accountKey() === owner) setState(value)
    }).catch(reason => { if (!controller.signal.aborted && runtime.accountKey() === owner) setError(reason instanceof Error ? reason.message : String(reason)) })
    return () => controller.abort()
  }, [runtime, owner, revision, isAdmin])
  if (!isAdmin) return <section className={css.settingsPage}><h1>模块管理</h1><p role="alert">仅平台管理员可以管理已签名产品模块。</p></section>
  const change = async (entry: ModuleEntry): Promise<void> => {
    if (entry.integrity !== 'verified' || entry.compatibility !== 'compatible' || busy) return
    setBusy(entry.id); setError(undefined)
    try {
      await request(`/physicsos/plugins/entries/${encodeURIComponent(entry.id)}`, { method: 'PATCH', body: JSON.stringify({ enabled: entry.status !== 'enabled' }) })
      if (runtime.accountKey() === owner) refresh(value => value + 1)
    } catch (reason) { if (runtime.accountKey() === owner) setError(reason instanceof Error ? reason.message : String(reason)) }
    finally { if (runtime.accountKey() === owner) setBusy(undefined) }
  }
  return <section className={css.settingsPage} data-product-modules><header><h1>产品模块</h1><p>启停已经验证的产品模块。模块描述由服务端签名清单提供。</p><button type="button" onClick={() => refresh(value => value + 1)}>刷新状态</button></header>
    {error && <p role="alert">{error}。模块服务暂时不可用，当前没有执行启停。</p>}
    {!state && !error && <p role="status">正在读取模块状态…</p>}
    {state?.entries.length === 0 && <p role="status">服务端清单没有可管理模块。</p>}
    {state?.entries.map(entry => <article key={entry.id} className={css.moduleRow}><div><h2>{entry.name}</h2><p>{entry.description}</p><small>{entry.version} · {entry.publisher} · {entry.status} · {entry.integrity} · {entry.compatibility}</small></div>
      <button type="button" disabled={!!busy || entry.integrity !== 'verified' || entry.compatibility !== 'compatible'} onClick={() => { void change(entry) }}>{busy === entry.id ? '应用中…' : entry.status === 'enabled' ? '停用' : '启用'}</button></article>)}
  </section>
}
