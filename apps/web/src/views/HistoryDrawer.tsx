import { useState } from 'react'
import { Modal } from '@physicsos/ui-kit'
import { RecentSpaces } from '@product/RecentSpaces.tsx'
import { IconChatBubble } from '@product/icons/physics-icons.tsx'
import { useSource } from '../kernel/observable.ts'
import { useProductHooks } from '../kernel/product-props.ts'
import type { ProductRuntime } from '../product-runtime.ts'
import css from './shell.module.css'

export default function HistoryDrawer({ runtime, onClose, onNavigate }: {
  runtime: ProductRuntime
  onClose: () => void
  onNavigate: () => void
}) {
  const hooks = useProductHooks(runtime), state = useSource(runtime.agent)
  const [query, setQuery] = useState('')
  const needle = query.trim().toLocaleLowerCase()
  const sessions = state.sessions.filter(item => !needle || item.title.toLocaleLowerCase().includes(needle))
  const openSession = (id: string): void => {
    onNavigate(); onClose()
    void runtime.openSession(id).catch(runtime.report)
  }
  const forkSession = (id: string): void => {
    onNavigate(); onClose()
    void runtime.forkSession(id).catch(runtime.report)
  }
  return <Modal open title="历史对话" closeLabel="关闭历史对话" className={css.historyDrawer} contentClassName={css.historyContent} onClose={onClose} backdropBlur={false}>
    <div className={css.historyScroll} onClick={event => {
      if (event.target instanceof Element && event.target.closest('[data-physicsos-history-open]')) { onNavigate(); onClose() }
    }}>
      <RecentSpaces wide t={runtime.t} useRecentExperiments={hooks.useRecentExperiments} useSessions={hooks.useSessions} useWorkspaces={hooks.useWorkspaces}
        openSurface={runtime.openSurface} removeRecent={runtime.surface.removeRecent} restoreRecent={runtime.surface.restoreRecent} archiveRecent={runtime.surface.archiveRecent} unarchiveRecent={runtime.surface.unarchiveRecent}
        requestSceneInCanvas={runtime.requestSceneInCanvas} openSession={openSession} archiveSession={id => { void runtime.agent.update(id, { archived: true }).catch(runtime.report) }}
        sessionContent={<section className={css.historyList} aria-label="全部对话">
          <label className={css.historySearch}><span>搜索历史</span><input type="search" value={query} onChange={event => { setQuery(event.currentTarget.value) }} /></label>
          {state.loading && <p role="status">正在加载对话…</p>}
          {state.error && <p role="alert">{state.error} <button type="button" onClick={() => { void runtime.agent.refresh() }}>重试</button></p>}
          {!state.loading && !state.error && sessions.length === 0 && <p>{needle ? '没有匹配的对话。' : '暂无历史对话。'}</p>}
          {sessions.length > 0 && <ul>{sessions.map(item => <li key={item.id}>
            <button type="button" className={css.historyEntry} aria-current={item.id === state.selected ? 'true' : undefined} onClick={() => { openSession(item.id) }}>
              <IconChatBubble size={16} /><span>{item.title}{item.isLegacyArchive ? '（旧版只读归档）' : item.archived ? '（已归档）' : ''}</span>
            </button>
            {item.isLegacyArchive ? <button type="button" className={css.historyAction} onClick={() => { forkSession(item.id) }}>基于此继续</button>
              : <button type="button" className={css.historyAction} aria-label={`${item.archived ? '恢复' : '归档'} · ${item.title}`} onClick={() => { void runtime.agent.update(item.id, { archived: !item.archived }).catch(runtime.report) }}>{item.archived ? '恢复' : '归档'}</button>}
          </li>)}</ul>}
        </section>} />
    </div>
  </Modal>
}
