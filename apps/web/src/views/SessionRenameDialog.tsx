import { useRef, useState, type FormEvent } from 'react'
import { Modal } from '@physicsos/ui-kit'
import type { ChatSessionSummary, PythonSessionModel } from '../agent/python-model.ts'
import { useSource } from '../kernel/observable.ts'
import css from './shell.module.css'

export function SessionRenameDialog({ agent, session, onClose }: {
  readonly agent: PythonSessionModel
  readonly session: Pick<ChatSessionSummary, 'id' | 'title'>
  readonly onClose: () => void
}) {
  const { id } = session
  const state = useSource(agent)
  const current = state.sessions.find(item => item.id === id) ?? state.views[id]?.session
  const available = Boolean(current && !current.archived && !current.isLegacyArchive && state.unresolvedSession !== id)
  const blocked = !available || state.archivePending.has(id) || state.renamePending.has(id)
  const [title, setTitle] = useState(session.title)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string>()
  const inFlight = useRef(false)

  const save = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    const next = title.trim()
    if (!next || blocked || inFlight.current) return
    if (next === current?.title) { onClose(); return }
    inFlight.current = true
    setSaving(true)
    setError(undefined)
    try {
      await agent.update(id, { title: next })
      onClose()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '无法保存会话标题。')
    } finally {
      inFlight.current = false
      setSaving(false)
    }
  }

  return <Modal open title="重命名会话" closeLabel="取消" onClose={() => { if (!inFlight.current) onClose() }}>
    <form className={css.renameForm} onSubmit={event => { void save(event) }} aria-busy={saving}>
      <input aria-label="会话标题" value={title} onChange={event => setTitle(event.currentTarget.value)}
        maxLength={200} data-modal-autofocus readOnly={saving || !available} />
      <button className={css.textAction} type="submit" disabled={!title.trim() || blocked || saving}>
        {saving ? '保存中…' : '保存'}
      </button>
    </form>
    {!available && <p className={css.renameError} role="status">此对话当前不可重命名。</p>}
    {error && <p className={css.renameError} role="alert">{error}</p>}
  </Modal>
}
