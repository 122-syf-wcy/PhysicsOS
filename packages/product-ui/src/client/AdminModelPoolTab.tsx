/**
 * SUPER_ADMIN console for the platform model pool.
 *
 * The server owns routing, cooldowns, and credentials; this screen is the
 * maintenance surface. It deliberately keeps raw key material local to the
 * form that creates or replaces a key, and every list view renders the host's
 * four-character tail only.
 */
import { useCallback, useEffect, useId, useState } from 'react'

import type {
  ModelPoolApi,
  ModelPoolChannelView,
  ModelPoolKeyView,
  ModelPoolProbeResult,
  ModelPoolProfiles,
  ModelPoolRouteRole,
  ModelPoolState,
} from './model-pool-api.ts'
import type { PhysicsosKey } from './locales.ts'
import {
  AdminCard,
  AdminCardActions,
  AdminCardHead,
  AdminCardMeta,
  AdminCardTitle,
  AdminEmpty,
  AdminStats,
  AdminTable,
} from './AdminPrimitives.tsx'
import { AdminSectionTabs } from './AdminSectionTabs.tsx'
import css from './AdminWorkspace.module.css'

export interface AdminModelPoolTabProps {
  readonly api: ModelPoolApi
  readonly t: (key: PhysicsosKey) => string
  readonly onModelCatalogChanged?: (() => void) | undefined
}

interface ChannelDraft {
  name: string
  baseURL: string
  models: string
  contextWindows: ReadonlyMap<string, string | null>
  modelProfiles: string
  routeRole: ModelPoolRouteRole
  priority: string
  enabled: boolean
}

interface KeyDraft {
  label: string
  key: string
  weight: string
  enabled: boolean
}

interface PolicyDraft {
  retryCount: string
  failureThreshold: string
  cooldownBaseMs: string
  cooldownMaxMs: string
  autoRecover: boolean
}

const emptyChannel = (): ChannelDraft => ({
  name: '',
  baseURL: '',
  models: '',
  contextWindows: new Map(),
  modelProfiles: '{}',
  routeRole: 'main',
  priority: '50',
  enabled: true,
})

const emptyKey = (): KeyDraft => ({ label: '', key: '', weight: '1', enabled: true })

const channelDraft = (channel: ModelPoolChannelView): ChannelDraft => ({
  name: channel.name,
  baseURL: channel.baseURL,
  models: channel.models.join(', '),
  contextWindows: new Map(Object.entries(channel.contextWindows ?? {}).map(([id, tokens]) => [id, String(tokens)])),
  modelProfiles: JSON.stringify(channel.modelProfiles ?? {}, null, 2),
  routeRole: channel.routeRole ?? 'main',
  priority: String(channel.priority),
  enabled: channel.enabled,
})

const keyDraft = (key: ModelPoolKeyView): KeyDraft => ({
  label: key.label,
  key: '',
  weight: String(key.weight),
  enabled: key.enabled,
})

const policyDraft = (state: ModelPoolState): PolicyDraft => ({
  retryCount: String(state.settings.retryCount),
  failureThreshold: String(state.settings.failureThreshold),
  cooldownBaseMs: String(state.settings.cooldownBaseMs),
  cooldownMaxMs: String(state.settings.cooldownMaxMs),
  autoRecover: state.settings.autoRecover,
})

const parseModels = (value: string): string[] =>
  [...new Set(value.split(/[\n,]/).map(item => item.trim()).filter(item => item !== ''))]

const MIN_CONTEXT_WINDOW = 8_192
const MAX_CONTEXT_WINDOW = 4_000_000
const isContextWindow = (tokens: unknown): tokens is number => typeof tokens === 'number'
  && Number.isInteger(tokens) && tokens >= MIN_CONTEXT_WINDOW && tokens <= MAX_CONTEXT_WINDOW

const parseContextWindows = (values: ChannelDraft['contextWindows'], models: readonly string[]): Record<string, number> =>
  Object.fromEntries(models.flatMap(id => {
    const value = values.get(id)
    if (value === undefined || value === '') return []
    const tokens = Number(value)
    if (!isContextWindow(tokens)) throw new Error('invalid')
    return [[id, tokens] as const]
  }))

const parseInteger = (value: string): number | undefined => {
  const parsed = Number(value)
  return Number.isInteger(parsed) ? parsed : undefined
}

const parseProfiles = (value: string, models: string[]): ModelPoolProfiles => {
  const parsed: unknown = JSON.parse(value || '{}')
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)
    || Object.entries(parsed).some(([id, profile]) => !models.includes(id) || !profile || typeof profile !== 'object' || Array.isArray(profile))) {
    throw new Error('invalid')
  }
  // The server strictly checks each profile, including supported wire values and unknown fields.
  return parsed as ModelPoolProfiles
}

const omitRecord = <T,>(record: Record<string, T>, key: string): Record<string, T> => {
  const next: Record<string, T> = {}
  for (const [entry, value] of Object.entries(record)) {
    if (entry !== key) next[entry] = value
  }
  return next
}

const fmtTime = (iso: string | null): string => {
  if (iso === null || iso === '') return '—'
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString('zh-CN', { hour12: false })
}

const fmtPercent = (value: number): string => `${(value * 100).toFixed(value === 0 ? 0 : 1)}%`

const statusKey = (key: ModelPoolKeyView): PhysicsosKey => {
  if (!key.enabled) return 'admin.modelPool.status.disabled'
  return key.status === 'cooldown'
    ? 'admin.modelPool.status.cooldown'
    : 'admin.modelPool.status.active'
}

const statusClass = (key: ModelPoolKeyView): string | undefined => {
  if (!key.enabled) return css.poolBadgeDisabled
  return key.status === 'cooldown' ? css.poolBadgeCooling : css.poolBadgeActive
}

const ChannelEditor = ({
  draft,
  busy,
  models,
  modelError,
  fetching,
  canFetch,
  roleLocked = false,
  onFetchModels,
  onChange,
  onSave,
  onCancel,
  t,
}: {
  readonly draft: ChannelDraft
  readonly busy: boolean
  /** The upstream roster, once 获取模型 has read it. */
  readonly models?: readonly string[] | undefined
  /** The upstream's refusal, shown verbatim. */
  readonly modelError?: string | undefined
  readonly fetching: boolean
  /** False while the channel has no key to read the roster with. */
  readonly canFetch: boolean
  readonly roleLocked?: boolean
  readonly onFetchModels: () => void
  readonly onChange: (next: ChannelDraft) => void
  readonly onSave: () => void
  readonly onCancel: () => void
  readonly t: (key: PhysicsosKey) => string
}) => {
  const capacityHelpId = useId()
  const selected = new Set(parseModels(draft.models))
  const changeContextWindow = (id: string, input: HTMLInputElement): void => {
    const value = input.validity.badInput ? null : input.value
    if (draft.contextWindows.get(id) === value) return
    const contextWindows = new Map(draft.contextWindows)
    contextWindows.set(id, value)
    onChange({ ...draft, contextWindows })
  }
  const toggleModel = (id: string): void => {
    const next = new Set(selected)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    onChange({ ...draft, models: [...next].join(', ') })
  }
  return (
    <div className={css.poolEditor} data-testid="model-pool-channel-editor">
      <div className={css.poolFieldGrid}>
        <label className={css.field}>
          <span className={css.fieldLabel}>{t('admin.modelPool.channel.name')}</span>
          <input className={css.input} value={draft.name}
            onChange={(event) => { onChange({ ...draft, name: event.target.value }) }} />
        </label>
        <label className={css.field}>
          <span className={css.fieldLabel}>{t('admin.modelPool.channel.baseURL')}</span>
          <input className={css.input} value={draft.baseURL}
            onChange={(event) => { onChange({ ...draft, baseURL: event.target.value }) }} />
        </label>
        <label className={css.field}>
          <span className={css.fieldLabel}>{t('admin.modelPool.channel.models')}</span>
          <input className={css.input} value={draft.models}
            placeholder={t('admin.modelPool.channel.modelsHint')}
            onChange={(event) => { onChange({ ...draft, models: event.target.value }) }} />
        </label>
        <label className={css.field}>
          <span className={css.fieldLabel}>{t('admin.modelPool.channel.priority')}</span>
          <input className={css.input} type="number" min={1} max={1000} value={draft.priority}
            onChange={(event) => { onChange({ ...draft, priority: event.target.value }) }} />
        </label>
        <label className={css.field}>
          <span className={css.fieldLabel}>{t('admin.modelPool.channel.routeRole')}</span>
          <select className={css.input} value={draft.routeRole} disabled={roleLocked}
            onChange={(event) => { onChange({ ...draft, routeRole: event.target.value as ModelPoolRouteRole }) }}>
            <option value="main">{t('admin.modelPool.channel.roleMain')}</option>
            <option value="specialist">{t('admin.modelPool.channel.roleSpecialist')}</option>
          </select>
        </label>
        <label className={css.field}>
          <span className={css.fieldLabel}>{t('admin.modelPool.channel.modelProfiles')}</span>
          <textarea className={css.textarea} rows={5} spellCheck={false} value={draft.modelProfiles}
            onChange={(event) => { onChange({ ...draft, modelProfiles: event.target.value }) }} />
          <small className={css.poolModelHint}>{t('admin.modelPool.channel.profilesHint')}</small>
        </label>
      </div>
      <p className={css.cardMeta}>{t('admin.modelPool.channel.baseURLHint')}</p>
      {/* 获取模型: the upstream's own roster, one click per model. Typing an id
          by hand was guesswork the moment the allow-list became load-bearing —
          a channel restricted to a model the upstream does not serve answers
          503 to every request, and the console said nothing about it. */}
      <div className={css.poolModelPicker}>
        <div className={css.actions}>
          <button type="button" className={css.ghost} disabled={busy || fetching || !canFetch}
            aria-busy={fetching}
            onClick={onFetchModels}>
            {t(fetching ? 'admin.modelPool.channel.fetching' : 'admin.modelPool.channel.fetchModels')}
          </button>
          {models !== undefined && (
            <span className={css.poolModelHint}>
              {t('admin.modelPool.channel.modelsLoaded').replace('{count}', String(models.length))}
            </span>
          )}
        </div>
        {!canFetch && <small className={css.poolModelHint}>{t('admin.modelPool.channel.modelsNeedKey')}</small>}
        {modelError !== undefined && <small className={css.poolKeyError}>{modelError}</small>}
        {models !== undefined && (
          models.length === 0
            ? <small className={css.poolModelHint}>{t('admin.modelPool.channel.modelsEmpty')}</small>
            : (
              <div className={css.poolModelChips}>
                {models.map(id => (
                  <button
                    key={id}
                    type="button"
                    className={selected.has(id) ? css.poolModelChipActive : css.poolModelChip}
                    aria-pressed={selected.has(id)}
                    data-model-id={id}
                    onClick={() => { toggleModel(id) }}
                  >
                    {id}
                  </button>
                ))}
              </div>
            )
        )}
      </div>
      {selected.size > 0 && (
        <div role="group" aria-label={t('admin.modelPool.channel.contextWindows')} className={css.poolModelPicker}>
          <span className={css.fieldLabel}>{t('admin.modelPool.channel.contextWindows')}</span>
          <small id={capacityHelpId} className={css.poolModelHint}>{t('admin.modelPool.channel.contextWindowsHint')}</small>
          <div className={css.poolFieldGrid}>
            {[...selected].map(id => {
              const value = draft.contextWindows.get(id)
              return (
                <label key={id} className={css.field}>
                  <code className={css.fieldLabel} style={{ overflowWrap: 'anywhere' }}>{id}</code>
                  <input
                    className={css.input} type="number" inputMode="numeric" min={MIN_CONTEXT_WINDOW} max={MAX_CONTEXT_WINDOW} step={1}
                    value={value ?? ''} placeholder={t('admin.modelPool.channel.contextWindowUnset')}
                    aria-describedby={capacityHelpId}
                    aria-invalid={value !== undefined && value !== '' && !isContextWindow(Number(value)) || undefined}
                    onChange={(event) => { changeContextWindow(id, event.currentTarget) }}
                    onInput={(event) => {
                      // The browser can change badInput without changing the empty value.
                      if (event.currentTarget.value === '') changeContextWindow(id, event.currentTarget)
                    }}
                  />
                </label>
              )
            })}
          </div>
        </div>
      )}
      <div className={css.poolInline}>
        <label className={css.checkbox}>
          <input type="checkbox" checked={draft.enabled}
            onChange={(event) => { onChange({ ...draft, enabled: event.target.checked }) }} />
          {t('admin.modelPool.channel.enabled')}
        </label>
        <div className={css.actions}>
          <button type="button" className={css.ghost} disabled={busy}
            onClick={onCancel}>{t('admin.modelPool.cancel')}</button>
          <button type="button" className={css.primary} disabled={busy}
            onClick={onSave}>{t('admin.modelPool.save')}</button>
        </div>
      </div>
    </div>
  )
}

export function AdminModelPoolTab({ api, t, onModelCatalogChanged }: AdminModelPoolTabProps): React.ReactNode {
  const [section, setSection] = useState<'channels' | 'policy'>('channels')
  const [state, setState] = useState<ModelPoolState | undefined>()
  const [policy, setPolicy] = useState<PolicyDraft | undefined>()
  const [newChannel, setNewChannel] = useState<ChannelDraft>(emptyChannel)
  const [channelEdits, setChannelEdits] = useState<Record<string, ChannelDraft>>({})
  const [newKeys, setNewKeys] = useState<Record<string, KeyDraft>>({})
  const [keyEdits, setKeyEdits] = useState<Record<string, KeyDraft>>({})
  const [probes, setProbes] = useState<Record<string, ModelPoolProbeResult>>({})
  const [modelLists, setModelLists] = useState<Record<string, readonly string[]>>({})
  const [modelErrors, setModelErrors] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState<string | undefined>()
  const [error, setError] = useState<string | undefined>()
  const [notice, setNotice] = useState<string | undefined>()

  const load = useCallback(async (): Promise<void> => {
    try {
      const next = await api.state()
      setState(next)
      setPolicy(policyDraft(next))
      setError(undefined)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('admin.modelPool.loadError'))
    }
  }, [api, t])

  useEffect(() => { void load() }, [load])

  const execute = async (
    id: string,
    job: () => Promise<unknown>,
    notifyCatalogChanged?: () => void,
  ): Promise<boolean> => {
    setBusy(id)
    setError(undefined)
    setNotice(undefined)
    try {
      await job()
      notifyCatalogChanged?.()
      await load()
      setNotice(t('admin.modelPool.saved'))
      return true
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('admin.modelPool.error'))
      return false
    } finally {
      setBusy(undefined)
    }
  }

  const saveChannel = (id: string, draft: ChannelDraft): void => {
    const priority = parseInteger(draft.priority)
    if (draft.name.trim() === '' || draft.baseURL.trim() === '' || priority === undefined) {
      setError(t('admin.modelPool.channel.invalid'))
      return
    }
    const models = parseModels(draft.models)
    let contextWindows: Record<string, number>
    try { contextWindows = parseContextWindows(draft.contextWindows, models) } catch {
      setError(t('admin.modelPool.channel.invalidContextWindows'))
      return
    }
    let modelProfiles: ModelPoolProfiles
    try { modelProfiles = parseProfiles(draft.modelProfiles, models) } catch {
      setError(t('admin.modelPool.channel.invalidProfiles'))
      return
    }
    void execute(`channel:edit:${id}`, () => api.updateChannel(id, {
      name: draft.name.trim(),
      baseURL: draft.baseURL.trim(),
      models,
      contextWindows,
      modelProfiles,
      priority,
      enabled: draft.enabled,
    }), onModelCatalogChanged).then((ok) => {
      if (!ok) return
      setChannelEdits(current => omitRecord(current, id))
    })
  }

  /* 获取模型 reads the roster with a key of THIS channel and keeps the answer
     beside the draft; selecting a chip only edits the draft, so the allow-list
     lands through the editor's own 保存 like every other field. */
  const fetchModels = (channelId: string): void => {
    setBusy(`channel:models:${channelId}`)
    setModelErrors(current => omitRecord(current, channelId))
    void api.listChannelModels(channelId).then(
      (result) => { setModelLists(current => ({ ...current, [channelId]: result.models })) },
      (cause: unknown) => {
        setModelErrors(current => ({
          ...current,
          [channelId]: cause instanceof Error ? cause.message : t('admin.modelPool.error'),
        }))
      },
    ).finally(() => { setBusy(undefined) })
  }

  const addChannel = (): void => {
    const priority = parseInteger(newChannel.priority)
    if (newChannel.name.trim() === '' || newChannel.baseURL.trim() === '' || priority === undefined) {
      setError(t('admin.modelPool.channel.invalid'))
      return
    }
    const models = parseModels(newChannel.models)
    let contextWindows: Record<string, number>
    try { contextWindows = parseContextWindows(newChannel.contextWindows, models) } catch {
      setError(t('admin.modelPool.channel.invalidContextWindows'))
      return
    }
    let modelProfiles: ModelPoolProfiles
    try { modelProfiles = parseProfiles(newChannel.modelProfiles, models) } catch {
      setError(t('admin.modelPool.channel.invalidProfiles'))
      return
    }
    void execute('channel:new', () => api.createChannel({
      name: newChannel.name.trim(),
      baseURL: newChannel.baseURL.trim(),
      models,
      contextWindows,
      modelProfiles,
      routeRole: newChannel.routeRole,
      priority,
      enabled: newChannel.enabled,
    }), onModelCatalogChanged).then((ok) => { if (ok) setNewChannel(emptyChannel()) })
  }

  const addKey = (channelId: string): void => {
    const draft = newKeys[channelId] ?? emptyKey()
    const weight = parseInteger(draft.weight)
    if (draft.key.trim() === '' || weight === undefined || weight < 1 || weight > 1000) {
      setError(t('admin.modelPool.key.invalid'))
      return
    }
    void execute(`key:new:${channelId}`, () => api.addKey(channelId, {
      key: draft.key.trim(),
      weight,
      enabled: draft.enabled,
      ...(draft.label.trim() === '' ? {} : { label: draft.label.trim() }),
    }), onModelCatalogChanged).then((ok) => {
      if (ok) setNewKeys(current => ({ ...current, [channelId]: emptyKey() }))
    })
  }

  const saveKey = (key: ModelPoolKeyView): void => {
    const draft = keyEdits[key.id] ?? keyDraft(key)
    const weight = parseInteger(draft.weight)
    if (weight === undefined || weight < 1 || weight > 1000) {
      setError(t('admin.modelPool.key.invalid'))
      return
    }
    void execute(`key:edit:${key.id}`, () => api.updateKey(key.id, {
      label: draft.label.trim(),
      weight,
      enabled: draft.enabled,
      ...(draft.key.trim() === '' ? {} : { key: draft.key.trim() }),
    }), onModelCatalogChanged).then((ok) => {
      if (!ok) return
      setKeyEdits(current => omitRecord(current, key.id))
    })
  }

  const savePolicy = (): void => {
    if (policy === undefined) return
    const retryCount = parseInteger(policy.retryCount)
    const failureThreshold = parseInteger(policy.failureThreshold)
    const cooldownBaseMs = parseInteger(policy.cooldownBaseMs)
    const cooldownMaxMs = parseInteger(policy.cooldownMaxMs)
    if (retryCount === undefined || failureThreshold === undefined
      || cooldownBaseMs === undefined || cooldownMaxMs === undefined) {
      setError(t('admin.modelPool.settings.invalid'))
      return
    }
    void execute('settings', () => api.updateSettings({
      retryCount,
      failureThreshold,
      cooldownBaseMs,
      cooldownMaxMs,
      autoRecover: policy.autoRecover,
    }))
  }

  if (state === undefined || policy === undefined) {
    return error === undefined
      ? <AdminEmpty>{t('admin.loading')}</AdminEmpty>
      : <p className={css.error}>{error}</p>
  }

  return (
    <AdminSectionTabs label={t('admin.modelPool.title')} items={[{ id: 'channels', label: t('admin.modelPool.title') }, { id: 'policy', label: t('admin.modelPool.settings.title') }]} value={section} onChange={setSection}>
      <div className={css.poolHeader} data-admin-model-pool="">
        <div>
          <AdminCardTitle>{t('admin.modelPool.title')}</AdminCardTitle>
          <AdminCardMeta>{t('admin.modelPool.hint')}</AdminCardMeta>
        </div>
        <button type="button" className={css.ghost} disabled={busy !== undefined}
          onClick={() => { void load() }}>{t('admin.modelPool.refresh')}</button>
      </div>

      {!state.encryptionReady && <p className={css.error}>{t('admin.modelPool.encryptionOff')}</p>}
      {error !== undefined && <p className={css.error} role="alert">{error}</p>}
      {notice !== undefined && <p className={css.note} role="status">{notice}</p>}

      <AdminStats items={[
        { key: 'channels', value: state.stats.channels, label: t('admin.modelPool.stats.channels') },
        { key: 'keys', value: state.stats.keys, label: t('admin.modelPool.stats.keys') },
        { key: 'activeKeys', value: state.stats.activeKeys, label: t('admin.modelPool.stats.active') },
        {
          key: 'cooldownKeys',
          value: state.stats.cooldownKeys,
          label: t('admin.modelPool.stats.cooldown'),
          warn: state.stats.cooldownKeys > 0,
        },
        { key: 'disabledKeys', value: state.stats.disabledKeys, label: t('admin.modelPool.stats.disabled') },
      ]} />

      <div hidden={section !== 'policy'}>
        <AdminCard>
          <AdminCardHead>
            <div>
              <AdminCardTitle>{t('admin.modelPool.settings.title')}</AdminCardTitle>
              <AdminCardMeta>{t('admin.modelPool.settings.hint')}</AdminCardMeta>
            </div>
            <button type="button" className={css.primary} disabled={busy === 'settings'}
              onClick={savePolicy}>
              {busy === 'settings' ? t('admin.modelPool.saving') : t('admin.modelPool.settings.save')}
            </button>
          </AdminCardHead>
          <div className={css.poolFieldGrid}>
            <label className={css.field}>
              <span className={css.fieldLabel}>{t('admin.modelPool.settings.retryCount')}</span>
              <input className={css.input} type="number" min={0} max={5}
                value={policy.retryCount}
                onChange={(event) => { setPolicy({ ...policy, retryCount: event.target.value }) }} />
            </label>
            <label className={css.field}>
              <span className={css.fieldLabel}>{t('admin.modelPool.settings.failureThreshold')}</span>
              <input className={css.input} type="number" min={1} max={20}
                value={policy.failureThreshold}
                onChange={(event) => { setPolicy({ ...policy, failureThreshold: event.target.value }) }} />
            </label>
            <label className={css.field}>
              <span className={css.fieldLabel}>{t('admin.modelPool.settings.cooldownBase')}</span>
              <input className={css.input} type="number" min={1000}
                value={policy.cooldownBaseMs}
                onChange={(event) => { setPolicy({ ...policy, cooldownBaseMs: event.target.value }) }} />
            </label>
            <label className={css.field}>
              <span className={css.fieldLabel}>{t('admin.modelPool.settings.cooldownMax')}</span>
              <input className={css.input} type="number" min={1000}
                value={policy.cooldownMaxMs}
                onChange={(event) => { setPolicy({ ...policy, cooldownMaxMs: event.target.value }) }} />
            </label>
          </div>
          <label className={css.checkbox}>
            <input type="checkbox" checked={policy.autoRecover}
              onChange={(event) => { setPolicy({ ...policy, autoRecover: event.target.checked }) }} />
            {t('admin.modelPool.settings.autoRecover')}
          </label>
        </AdminCard>

      </div>
      <div hidden={section !== 'channels'} className={css.poolChannels}>
        <AdminCard>
          <AdminCardTitle>{t('admin.modelPool.channel.create')}</AdminCardTitle>
          <ChannelEditor
            draft={newChannel}
            busy={busy === 'channel:new'}
            fetching={false}
            canFetch={false}
            onFetchModels={() => {}}
            onChange={setNewChannel}
            onSave={addChannel}
            onCancel={() => { setNewChannel(emptyChannel()) }}
            t={t}
          />
        </AdminCard>

        {state.channels.length === 0 && <AdminEmpty>{t('admin.modelPool.channel.empty')}</AdminEmpty>}
        {state.channels.map((channel) => {
          const editing = channelEdits[channel.id]
          const draft = editing ?? channelDraft(channel)
          const adding = newKeys[channel.id] ?? emptyKey()
          return (
            <AdminCard key={channel.id} testId={`model-pool-channel-${channel.id}`}>
              <AdminCardHead>
                <div className={css.cardBody}>
                  <AdminCardTitle>{channel.name}</AdminCardTitle>
                  <AdminCardMeta>
                    {channel.baseURL} · {t('admin.modelPool.channel.priority')} {channel.priority}
                    {' · '}
                    <span className={channel.enabled ? css.poolBadgeActive : css.poolBadgeDisabled}>
                      {channel.enabled ? t('admin.modelPool.status.enabled') : t('admin.modelPool.status.disabled')}
                    </span>
                  </AdminCardMeta>
                  {channel.models.length === 0 && (
                    <AdminCardMeta>{t('admin.modelPool.channel.allModels')}</AdminCardMeta>
                  )}
                </div>
                <AdminCardActions>
                  <button type="button" className={css.ghost} disabled={busy !== undefined}
                    aria-label={`${t('admin.modelPool.edit')}: ${channel.name}`} aria-expanded={editing !== undefined}
                    onClick={() => {
                      setChannelEdits(current => ({
                        ...current,
                        [channel.id]: editing === undefined ? channelDraft(channel) : draft,
                      }))
                    }}>{t('admin.modelPool.edit')}</button>
                  <button type="button" className={css.danger} disabled={busy !== undefined}
                    onClick={() => {
                      if (!globalThis.confirm(t('admin.modelPool.channel.deleteConfirm').replace('{name}', channel.name))) return
                      void execute(`channel:delete:${channel.id}`, () => api.deleteChannel(channel.id), onModelCatalogChanged)
                    }}>{t('admin.modelPool.delete')}</button>
                </AdminCardActions>
              </AdminCardHead>
              {channel.models.length > 0 && (
                <div className={css.poolModelChips} role="list" aria-label={t('admin.modelPool.channel.contextWindows')}>
                  {channel.models.map(id => {
                    const tokens = channel.contextWindows?.[id]
                    return (
                      <span key={id} className={css.action} role="listitem" style={{ overflowWrap: 'anywhere' }}>
                        <code>{id}</code>{' · '}
                        {isContextWindow(tokens)
                          ? t('admin.modelPool.channel.contextWindowValue').replace('{tokens}', tokens.toLocaleString('en-US'))
                          : t('admin.modelPool.channel.contextWindowUnset')}
                      </span>
                    )
                  })}
                </div>
              )}
              {editing !== undefined && (
                <ChannelEditor
                  draft={draft}
                  roleLocked
                  busy={busy === `channel:edit:${channel.id}`}
                  models={modelLists[channel.id]}
                  modelError={modelErrors[channel.id]}
                  fetching={busy === `channel:models:${channel.id}`}
                  canFetch={channel.keys.length > 0}
                  onFetchModels={() => { fetchModels(channel.id) }}
                  onChange={(next) => { setChannelEdits(current => ({ ...current, [channel.id]: next })) }}
                  onSave={() => { saveChannel(channel.id, draft) }}
                  onCancel={() => {
                    setChannelEdits(current => omitRecord(current, channel.id))
                  }}
                  t={t}
                />
              )}

              <AdminTable className={css.poolKeyTable} minWidth={780}>
                <thead>
                  <tr>
                    <th>{t('admin.modelPool.key.name')}</th>
                    <th>{t('admin.modelPool.key.tail')}</th>
                    <th>{t('admin.modelPool.key.status')}</th>
                    <th>{t('admin.modelPool.key.weight')}</th>
                    <th>{t('admin.modelPool.key.requests')}</th>
                    <th>{t('admin.modelPool.key.failureRate')}</th>
                    <th>{t('admin.modelPool.key.actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {channel.keys.map((key) => {
                    const keyEdit = keyEdits[key.id]
                    const probe = probes[key.id]
                    return (
                      <tr key={key.id} data-testid={`model-pool-key-${key.id}`}>
                        <td>
                          {keyEdit === undefined
                            ? key.label
                            : (
                              <input className={css.input} value={keyEdit.label}
                                onChange={(event) => {
                                  setKeyEdits(current => ({ ...current, [key.id]: { ...keyEdit, label: event.target.value } }))
                                }} />
                            )}
                          <small className={css.poolKeyMeta}>
                            {t('admin.modelPool.key.lastUsed')} {fmtTime(key.lastUsedAt)}
                          </small>
                          {key.lastError !== null && <small className={css.poolKeyError}>{key.lastError}</small>}
                        </td>
                        <td><code>•••• {key.keyTail}</code></td>
                        <td><span className={statusClass(key)}>{t(statusKey(key))}</span></td>
                        <td>
                          {keyEdit === undefined
                            ? key.weight
                            : (
                              <input className={css.input} type="number" min={1} max={1000} value={keyEdit.weight}
                                onChange={(event) => {
                                  setKeyEdits(current => ({ ...current, [key.id]: { ...keyEdit, weight: event.target.value } }))
                                }} />
                            )}
                        </td>
                        <td>{key.requestCount}</td>
                        <td>{fmtPercent(key.failureRate)}</td>
                        <td>
                          <div className={css.poolKeyActions}>
                            <button type="button" className={css.ghost} disabled={busy !== undefined}
                              onClick={() => {
                                void execute(`key:reset:${key.id}`, () => api.resetKey(key.id), onModelCatalogChanged)
                              }}>{t('admin.modelPool.key.reset')}</button>
                            <button type="button" className={css.ghost} disabled={busy !== undefined}
                              onClick={() => {
                                setBusy(`key:test:${key.id}`)
                                setError(undefined)
                                void api.testKey(key.id).then(
                                  (result) => { setProbes(current => ({ ...current, [key.id]: result })) },
                                  (cause: unknown) => { setError(cause instanceof Error ? cause.message : String(cause)) },
                                ).finally(() => { setBusy(undefined) })
                              }}>{t('admin.modelPool.key.test')}</button>
                            <button type="button" className={css.ghost} disabled={busy !== undefined}
                              onClick={() => {
                                setKeyEdits(current => current[key.id] === undefined
                                  ? { ...current, [key.id]: keyDraft(key) }
                                  : current)
                              }}>{t('admin.modelPool.key.edit')}</button>
                            <button type="button" className={css.danger} disabled={busy !== undefined}
                              onClick={() => {
                                if (!globalThis.confirm(t('admin.modelPool.key.deleteConfirm').replace('{name}', key.label))) return
                                void execute(`key:delete:${key.id}`, () => api.deleteKey(key.id), onModelCatalogChanged)
                              }}>{t('admin.modelPool.delete')}</button>
                          </div>
                          {keyEdit !== undefined && (
                            <div className={css.poolKeyEdit}>
                              <input className={css.input} type="password" placeholder={t('admin.modelPool.key.replace')}
                                value={keyEdit.key}
                                onChange={(event) => {
                                  setKeyEdits(current => ({ ...current, [key.id]: { ...keyEdit, key: event.target.value } }))
                                }} />
                              <label className={css.checkbox}>
                                <input type="checkbox" checked={keyEdit.enabled}
                                  onChange={(event) => {
                                    setKeyEdits(current => ({ ...current, [key.id]: { ...keyEdit, enabled: event.target.checked } }))
                                  }} />
                                {t('admin.modelPool.status.enabled')}
                              </label>
                              <div className={css.actions}>
                                <button type="button" className={css.ghost}
                                  onClick={() => {
                                    setKeyEdits(current => omitRecord(current, key.id))
                                  }}>{t('admin.modelPool.cancel')}</button>
                                <button type="button" className={css.primary}
                                  onClick={() => { saveKey(key) }}>{t('admin.modelPool.save')}</button>
                              </div>
                            </div>
                          )}
                          {probe !== undefined && (
                            <small className={probe.ok ? css.poolProbeOk : css.poolKeyError}>
                              {probe.ok ? t('admin.modelPool.key.testOk') : t('admin.modelPool.key.testFailed')}
                              {' '}{probe.status} · {probe.latencyMs} ms · {probe.message}
                            </small>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                  {channel.keys.length === 0 && (
                    <tr>
                      <td colSpan={7}>
                        <AdminEmpty>{t('admin.modelPool.key.empty')}</AdminEmpty>
                      </td>
                    </tr>
                  )}
                </tbody>
              </AdminTable>

              <div className={css.poolAddKey}>
                <span className={css.fieldLabel}>{t('admin.modelPool.key.add')}</span>
                <div className={css.poolAddKeyRow}>
                  <input className={css.input} placeholder={t('admin.modelPool.key.name')}
                    value={adding.label}
                    onChange={(event) => {
                      setNewKeys(current => ({ ...current, [channel.id]: { ...adding, label: event.target.value } }))
                    }} />
                  <input className={css.input} type="password" placeholder={t('admin.modelPool.key.key')}
                    value={adding.key}
                    onChange={(event) => {
                      setNewKeys(current => ({ ...current, [channel.id]: { ...adding, key: event.target.value } }))
                    }} />
                  <input className={css.input} type="number" min={1} max={1000} placeholder={t('admin.modelPool.key.weight')}
                    value={adding.weight}
                    onChange={(event) => {
                      setNewKeys(current => ({ ...current, [channel.id]: { ...adding, weight: event.target.value } }))
                    }} />
                  <label className={css.checkbox}>
                    <input type="checkbox" checked={adding.enabled}
                      onChange={(event) => {
                        setNewKeys(current => ({ ...current, [channel.id]: { ...adding, enabled: event.target.checked } }))
                      }} />
                    {t('admin.modelPool.status.enabled')}
                  </label>
                  <button type="button" className={css.primary} disabled={busy === `key:new:${channel.id}`}
                    onClick={() => { addKey(channel.id) }}>{t('admin.modelPool.key.addButton')}</button>
                </div>
              </div>
            </AdminCard>
          )
        })}

        {state.audit.length > 0 && (
          <AdminCard>
            <AdminCardTitle>{t('admin.modelPool.audit')}</AdminCardTitle>
            <ul className={css.poolAudit}>
              {state.audit.map(row => (
                <li key={row.id}>
                  <span>{fmtTime(row.at)}</span>
                  <strong>{row.action}</strong>
                  <span>{row.target}</span>
                  <small>{row.actorKey}</small>
                </li>
              ))}
            </ul>
          </AdminCard>
        )}
      </div>
    </AdminSectionTabs>
  )
}
