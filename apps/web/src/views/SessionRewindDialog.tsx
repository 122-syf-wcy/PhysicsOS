import { useId, useRef, useState } from 'react'
import { Button, Modal } from '@physicsos/ui-kit'
import { sessionRewindError } from '../api/python-learning.ts'
import css from './SessionRewind.module.css'

export function SessionRewindDialog({ blocked, onConfirm, onClose }: {
  blocked?: string
  onConfirm: () => Promise<void>
  onClose: () => void
}) {
  const description = useId()
  const inFlight = useRef(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string>()

  const confirm = async (): Promise<void> => {
    if (blocked || inFlight.current) return
    inFlight.current = true
    setSaving(true)
    setError(undefined)
    try {
      await onConfirm()
      onClose()
    } catch (reason) {
      setError(sessionRewindError(reason))
    } finally {
      inFlight.current = false
      setSaving(false)
    }
  }
  const close = (): void => { if (!inFlight.current) onClose() }

  return <Modal open title="回滚到此处？" closeLabel="关闭确认" onClose={close} footer={<>
    <Button data-modal-autofocus onClick={close} disabled={saving}>取消</Button>
    <Button variant="primary" aria-describedby={description} onClick={() => { void confirm() }} disabled={Boolean(blocked) || saving}>
      {saving ? '正在回滚…' : '确认回滚'}
    </Button>
  </>}>
    <p className={css.description} id={description}>保留这条消息，之后的消息和结果将从本对话移除，无法撤销。未发送的文字会保留，附件和引用会清除。</p>
    {error ? <p className={css.error} role="alert">{error}</p> : blocked && !saving && <p className={css.error} role="status">{blocked}</p>}
  </Modal>
}
