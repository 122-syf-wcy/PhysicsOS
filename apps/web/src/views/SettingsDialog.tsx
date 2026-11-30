import { useCallback, useEffect, useId, useRef, useState } from 'react'
import clsx from 'clsx'
import {
  IconAgentPresetOutlineRegular,
  IconChevronDownOutlineRegular,
  IconCloseOutlineRegular,
  IconDarkOutlineRegular,
  IconFollowsystemOutlineRegular,
  IconLightOutlineRegular,
  IconSettingsOutlineRegular,
  Modal,
} from '@physicsos/ui-kit'
import { PhysicsProfileSettings } from '@product/PhysicsProfileSettings.tsx'
import type { PhysicsProfileSeatProps } from '@product/PhysicsProfileSeat.tsx'
import { agentOsApi } from '../api/agent-os.ts'
import { ProductHttpError } from '../api/http.ts'
import css from './SettingsDialog.module.css'

export type ThemePreference = 'light' | 'dark' | 'system'
type SettingsTab = 'general' | 'learning'

interface SettingsDialogProps {
  open: boolean
  onClose: () => void
  language: 'zh' | 'en'
  onLanguageChange: (language: 'zh' | 'en') => void
  theme: ThemePreference
  onThemeChange: (theme: ThemePreference) => void
  dynamicBackground: boolean
  onDynamicBackgroundChange: (enabled: boolean) => void
  chatFontSize: number
  onChatFontSizeChange: (size: number) => void
  usePhysicsProfile: PhysicsProfileSeatProps['usePhysicsProfile']
  selectPhysicsProfile: PhysicsProfileSeatProps['select']
  t: PhysicsProfileSeatProps['t']
}

const THEME_OPTIONS: readonly { id: ThemePreference; label: string; Icon: typeof IconLightOutlineRegular }[] = [
  { id: 'light', label: '浅色', Icon: IconLightOutlineRegular },
  { id: 'dark', label: '深色', Icon: IconDarkOutlineRegular },
  { id: 'system', label: '跟随系统', Icon: IconFollowsystemOutlineRegular },
]

const unsupportedMemorySettings = (error: unknown): boolean =>
  error instanceof ProductHttpError && [404, 405, 501].includes(error.status)

function AccountMemorySetting() {
  const id = useId()
  const request = useRef<AbortController>()
  const [enabled, setEnabled] = useState<boolean>()
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)

  const load = useCallback(async () => {
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    setBusy(true); setEnabled(undefined); setError(''); setSaved(false)
    try {
      const settings = await agentOsApi.getMemorySettings(controller.signal)
      if (!controller.signal.aborted) setEnabled(settings.enabled)
    } catch (reason) {
      if (!controller.signal.aborted) setError(unsupportedMemorySettings(reason) ? '当前服务不支持账号记忆设置。' : '无法读取账号记忆设置。')
    } finally { if (!controller.signal.aborted) setBusy(false) }
  }, [])

  useEffect(() => {
    void load()
    return () => request.current?.abort()
  }, [load])

  const change = async (next: boolean) => {
    const signal = request.current?.signal
    if (!signal || signal.aborted || busy || enabled === undefined || enabled === next) return
    setBusy(true); setError(''); setSaved(false)
    try {
      const settings = await agentOsApi.updateMemorySettings(next, signal)
      if (!signal.aborted) { setEnabled(settings.enabled); setSaved(true) }
    } catch (reason) {
      if (signal.aborted) return
      if (unsupportedMemorySettings(reason)) {
        setEnabled(undefined)
        setError('当前服务不支持保存账号记忆设置。')
      } else setError('服务未确认保存，请重试。')
    } finally { if (!signal.aborted) setBusy(false) }
  }

  return (
    <div className={clsx(css.row, css.backgroundToggle)}>
      <div className={css.rowLabel}>
        <label htmlFor={enabled === undefined ? undefined : id}>账号长期记忆</label>
        <p id={`${id}-hint`} className={css.rowHint}>关闭后停止召回和自动记录长期记忆，不删除已保存的条目。</p>
        {error ? <p role="alert" className={css.rowHint}>{error}</p>
          : busy ? <p role="status" className={css.rowHint}>{enabled === undefined ? '正在读取…' : '正在保存…'}</p>
            : saved ? <p role="status" className={css.rowHint}>已保存</p> : null}
      </div>
      {enabled !== undefined ? <input id={id} type="checkbox" aria-describedby={`${id}-hint`} checked={enabled} disabled={busy}
        onChange={event => { void change(event.currentTarget.checked) }} />
        : error && <button type="button" onClick={() => { void load() }}>重新读取</button>}
    </div>
  )
}

/** Restores the original PhysicsOS two-column Settings dialog (General + Learning Mode). */
export default function SettingsDialog({
  open,
  onClose,
  language,
  onLanguageChange,
  theme,
  onThemeChange,
  dynamicBackground,
  onDynamicBackgroundChange,
  chatFontSize,
  onChatFontSizeChange,
  usePhysicsProfile,
  selectPhysicsProfile,
  t,
}: SettingsDialogProps) {
  const [tab, setTab] = useState<SettingsTab>('general')

  return (
    <Modal headless open={open} title="设置" onClose={onClose} className={css.modal}>
      <div className={css.layout}>
        <aside className={css.sidebar}>
          <h2 className={css.heading}>设置</h2>
          <nav className={css.nav} role="tablist" aria-label="设置分区" aria-orientation="vertical">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'general'}
              className={clsx(css.navItem, tab === 'general' && css.navItemActive)}
              onClick={() => setTab('general')}
            >
              <IconSettingsOutlineRegular size={18} />
              <span>通用设置</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'learning'}
              className={clsx(css.navItem, tab === 'learning' && css.navItemActive)}
              onClick={() => setTab('learning')}
            >
              <IconAgentPresetOutlineRegular size={18} />
              <span>学习模式</span>
            </button>
          </nav>
        </aside>

        <div className={css.pane}>
          <div className={css.paneHeader}>
            <button type="button" className={css.close} aria-label="关闭" onClick={onClose}>
              <IconCloseOutlineRegular size={16} />
            </button>
          </div>

          <div className={css.body} role="tabpanel">
            {tab === 'general' ? (
              <div className={css.general}>
                <div className={css.row}>
                  <div className={css.rowLabel}>
                    <label htmlFor="physicsos-setting-lang">语言</label>
                  </div>
                  <div className={css.selectWrap}>
                    <select
                      id="physicsos-setting-lang"
                      aria-label="语言"
                      className={css.select}
                      value={language}
                      onChange={event => onLanguageChange(event.currentTarget.value === 'en' ? 'en' : 'zh')}
                    >
                      <option value="zh">中文</option>
                      <option value="en">English</option>
                    </select>
                    <IconChevronDownOutlineRegular size={14} className={css.selectChevron} aria-hidden="true" />
                  </div>
                </div>

                <div className={clsx(css.row, css.rowStacked)}>
                  <div className={css.rowLabel}>
                    <span>外观</span>
                  </div>
                  <div className={css.themeGrid} role="radiogroup" aria-label="外观">
                    {THEME_OPTIONS.map(({ id, label, Icon }) => {
                      const active = theme === id
                      return (
                        <button
                          key={id}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          className={clsx(css.themeCard, active && css.themeCardActive)}
                          onClick={() => onThemeChange(id)}
                        >
                          <Icon size={20} />
                          <span>{label}</span>
                        </button>
                      )
                    })}
                  </div>
                </div>

                <label className={clsx(css.row, css.backgroundToggle)}>
                  <span className={css.rowLabel}>{language === 'en' ? 'Animated background' : '动态背景'}</span>
                  <input type="checkbox" checked={dynamicBackground} onChange={event => onDynamicBackgroundChange(event.currentTarget.checked)} />
                </label>

                {open && <AccountMemorySetting />}

                <div className={css.row}>
                  <div className={css.rowLabel}>
                    <label htmlFor="physicsos-setting-fontsize">字号大小</label>
                    <p className={css.rowHint}>仅影响会话内容的字号</p>
                  </div>
                  <div className={css.fontSizeWrap}>
                    <input
                      id="physicsos-setting-fontsize"
                      type="number"
                      min={12}
                      max={20}
                      step={1}
                      value={chatFontSize}
                      className={css.fontSizeInput}
                      onChange={event => {
                        const next = Number.parseInt(event.currentTarget.value, 10)
                        if (Number.isFinite(next)) onChatFontSizeChange(Math.min(20, Math.max(12, next)))
                      }}
                    />
                    <span className={css.fontSizeUnit}>px</span>
                  </div>
                </div>
              </div>
            ) : (
              <div className={css.profileWrap}>
                <PhysicsProfileSettings
                  usePhysicsProfile={usePhysicsProfile}
                  select={selectPhysicsProfile}
                  t={t}
                />
              </div>
            )}
          </div>
        </div>
      </div>
    </Modal>
  )
}
