/**
 * The 实验工作台 page, assembled for the film from the product's own leaf components and stylesheet.
 *
 * The product's shell (PhysicsWorkspace.tsx) owns playback and panel state with React hooks; a film frame has to be a pure
 * function of time, so this file restates the shell's markup (same elements, same class names, same order) with every piece
 * of state passed in, and lets the product's own parts — scene tree, inspector, charts, checks, scrubber — draw the data of
 * a real runtime snapshot.
 */
import clsx from 'clsx'
import {
  IconChevronDownOutlineMedium, IconChevronLeftOutlineMedium, IconChevronRightOutlineMedium, IconFullscreenOutlineMedium,
  IconListPenOutlineMedium, IconPauseOutlineMedium, IconPlayOutlineMedium, IconQuestionOutlineMedium, IconRefreshOutlineMedium,
  IconSparkleMedium,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { PLAYBACK_RATES } from '@client/animation-clock.ts'
import { formatTimeIn, timeScaleOf } from '@client/physics/time-format.ts'
import { ResponsiveInspector, ResponsiveInspectorToggle, type ResponsiveInspectorController } from '@client/ResponsiveInspector.tsx'
import { TimelineScrubber } from '@client/TimelineScrubber.tsx'
import { WorkspaceScenePanel } from '@client/WorkspaceScenePanel.tsx'
import { IconChatBubble, IconScene, IconVerified } from '@client/icons/physics-icons.tsx'
import { Mascot } from '@client/Mascot.tsx'
import { WorkbenchAction } from '@client/WorkbenchAction.tsx'
import { workspaceCapabilities } from '@client/physics/experiment-capabilities.ts'
import type { WorkspaceSnapshot } from '@client/physics/workspace-runtime.ts'
import type { ExperimentMeta } from '@client/physics/experiment-summaries.ts'
import { DataPanelBody, InspectorTabs, SceneTreePanel, TimelineMarkers, type DataTab } from '@client/workspace-parts.tsx'
import { GlassSelect } from '@client/GlassSelect.tsx'
import type { PhysicsosKey } from '@client/locales.ts'
import css from '@client/LabWorkspace.module.css'
import community from '@client/experiments/CommunityWorkspaceCanvas.module.css'

const noop = () => {}
const still: ResponsiveInspectorController = { id: 'film-panel', open: false, close: noop, toggle: noop, reveal: noop, triggerRef: { current: null } }

export interface WorkspaceProps {
  readonly snapshot: WorkspaceSnapshot
  readonly t: (key: PhysicsosKey) => string
  /** The transport shows "running" while the film plays the clock forward. */
  readonly running: boolean
  readonly dataTab: DataTab
  readonly dataOpen: boolean
  readonly selected: string
  /** 专注实验: the side panels fold away and the bench takes the width. */
  readonly focused?: boolean
  readonly experimentMeta?: ExperimentMeta | undefined
  /** Footer under the 3D canvas: who drew this renderer, and which version. */
  readonly credit: string
}

export function Workspace({ snapshot, t, running, dataTab, dataOpen, selected, focused = false, experimentMeta, credit }: WorkspaceProps) {
  const clock = snapshot.clock
  const capabilities = workspaceCapabilities(snapshot)
  const ended = clock.total > 0 && !running && clock.time >= clock.total
  const clockScale = timeScaleOf(clock.total)
  const verifiedByEvidence = snapshot.status === 'verified' && snapshot.verification.some(check => check.status === 'passed')
  const displayedStatus = verifiedByEvidence ? 'verified' : snapshot.status === 'failed' ? 'failed' : 'warning'
  const statusLabel = verifiedByEvidence ? t('lab.mechanics.verified') : snapshot.status === 'failed' ? t('lab.status.failed') : t('lab.status.warning')
  const readerSubtitle = /[\u4e00-\u9fff]/.test(snapshot.subtitle) && !/\bRuntime\b/i.test(snapshot.subtitle) ? snapshot.subtitle : undefined

  return (
    <div
      className={css.cover}
      data-physicsos-surface="lab"
      data-physicsos-domain={snapshot.domain}
      data-physicsos-running={running ? 'true' : 'false'}
      data-scene-revision={snapshot.sceneRevision}
      data-verification-status={displayedStatus}
      data-physicsos-timeline={capabilities.timeline ? 'true' : 'false'}
    >
      <header className={css.toolbar}>
        <div className={css.sceneIdentity}>
          <button type="button" className={css.crumb}>
            <IconChevronLeftOutlineMedium size={13} />
            {t('lab.backToCenter')}
            <span className={css.crumbTrail}>/ {t(`lab.template.group.${snapshot.domain}` as PhysicsosKey)}</span>
          </button>
          <h1 className={clsx(css.title, css.titleClickable)}>{snapshot.title}</h1>
          <button type="button" className={css.titleSwitch} title={t('lab.toolbar.switch')} aria-label={t('lab.toolbar.switch')}>
            <IconChevronDownOutlineMedium size={13} />
          </button>
          {readerSubtitle === undefined ? null : <span className={css.saveState} title={readerSubtitle}>{readerSubtitle}</span>}
        </div>
        <div className={css.toolGroup}>
          <span className={css.verifiedState} data-status={displayedStatus} data-film="verified">
            <IconVerified size={13} />
            {statusLabel}
          </span>
          <WorkbenchAction label={t('canvas.addToCanvas')} onClick={noop} />
          {experimentMeta === undefined ? null : (
            <button type="button" className={css.tool}>
              <IconQuestionOutlineMedium size={13} />
              {t('lab.guide')}
            </button>
          )}
          <button type="button" className={css.tool}>
            <IconListPenOutlineMedium size={13} />
            {t('lab.report.open')}
          </button>
          <button type="button" className={clsx(css.tool, focused && css.toolActive)} aria-pressed={focused} data-film="focus">
            <IconFullscreenOutlineMedium size={13} />
            {focused ? t('lab.focus.exit') : t('lab.focus.enter')}
          </button>
          {focused ? null : (
            <>
              <button type="button" className={clsx(css.tool, css.sceneToggle)} aria-expanded={false}>
                <IconScene size={14} />
                {t('lab.scene.toggle')}
              </button>
              <ResponsiveInspectorToggle controller={still} label={t('lab.inspectorPanel')} />
            </>
          )}
          <button type="button" className={css.agentDock}>
            <Mascot pose="think" variant="avatar" size={26} className={css.agentDockMascot} />
            <IconSparkleMedium size={12} className={css.agentDockSpark} />
            {t('lab.agent')}
          </button>
          <button type="button" className={css.tool}>
            <IconChatBubble size={13} />
            {t('lab.backToChat')}
          </button>
        </div>
      </header>

      <div className={clsx(css.body, focused && css.bodyFocused)}>
        {focused ? null : (
          <WorkspaceScenePanel controller={still} label={t('lab.scene')} closeLabel={t('lab.scene.close')} collapseLabel={t('lab.scene.collapse')} onCollapse={noop}>
            <SceneTreePanel nodes={snapshot.tree} visible={snapshot.view.visible} selected={selected} onSelect={noop} onToggle={noop} onHover={noop} />
          </WorkspaceScenePanel>
        )}

        <div className={css.stage}>
          <section className={css.canvas} aria-label={t('lab.canvas')}>
            {/* the product embeds the 3D experiment package here, with its credit line underneath */}
            <div className={community.community}>
              <div data-film-stage-slot="" style={{ minHeight: 0, overflow: 'hidden' }} />
              <div className={community.credit}><span className={community.creditLabel}>{credit}</span></div>
            </div>
          </section>

          {capabilities.timeline ? (
            <div className={css.timeline} aria-label={t('lab.timeline')}>
              <button type="button" className={clsx(css.transport, css.transportPrimary)} aria-pressed={running} data-film="play">
                {running ? <IconPauseOutlineMedium size={14} /> : ended ? <IconRefreshOutlineMedium size={14} /> : <IconPlayOutlineMedium size={14} />}
              </button>
              <button type="button" className={css.transport}><IconChevronLeftOutlineMedium size={13} /></button>
              <button type="button" className={css.transport}><IconChevronRightOutlineMedium size={13} /></button>
              <button type="button" className={css.transport}><IconRefreshOutlineMedium size={13} /></button>
              <span className={css.clock}>{formatTimeIn(clock.time, clockScale)}</span>
              <div className={css.trackWrap}>
                <TimelineScrubber label={t('lab.timeline')} min={0} max={clock.total} value={clock.time}
                  valueText={`${formatTimeIn(clock.time, clockScale)} / ${formatTimeIn(clock.total, clockScale)}`} onChange={noop} />
                <TimelineMarkers events={snapshot.events} total={clock.total} onSeek={noop} />
              </div>
              <span className={clsx(css.clock, css.clockEnd)}>{formatTimeIn(clock.total, clockScale)}</span>
              <GlassSelect className={css.rate} ariaLabel={t('lab.rate')} testId="playback-rate" value={String(clock.rate)}
                options={PLAYBACK_RATES.map(rate => ({ value: String(rate), label: `${rate}x` }))} onChange={noop} />
            </div>
          ) : null}

          <section className={clsx(css.dataPanel, dataOpen && css.dataPanelOpen)}>
            <div className={css.dataHead}>
              {([
                ['summary', t('lab.tab.summary')],
                ['data', t('lab.tab.data')],
                ['charts', t('lab.tab.charts')],
                ['derivation', t('lab.tab.derivation')],
                ['events', t('lab.tab.events')],
              ] as const).map(([id, label]) => (
                <button key={id} type="button" className={clsx(css.tab, dataOpen && dataTab === id && css.tabActive)} data-film-tab={id}>{label}</button>
              ))}
              <span className={css.dataSpacer} />
              <button type="button" className={css.tab} aria-expanded={dataOpen}>{dataOpen ? t('lab.collapse') : t('lab.expand')}</button>
            </div>
            {dataOpen ? (
              <div className={css.dataBody}>
                <DataPanelBody tab={dataTab} table={snapshot.table} charts={snapshot.charts} derivation={snapshot.derivation} events={snapshot.events}
                  clock={clock} emptyLabel={t('lab.dataStub')} {...(experimentMeta === undefined ? {} : { experimentMeta })}
                  summaryLabels={{ coreModel: t('lab.summary.coreModel'), parameters: t('lab.summary.parameters'), feedback: t('lab.summary.feedback'), errors: t('lab.summary.errors'), textbook: t('lab.summary.textbook') }}
                  onSeek={noop} />
              </div>
            ) : null}
          </section>
        </div>

        {focused ? null : (
          <ResponsiveInspector controller={still} label={t('lab.inspectorPanel')} closeLabel={t('lab.closeInspector')} collapseLabel={t('lab.inspector.collapse')} onCollapse={noop}>
            <InspectorTabs sections={snapshot.inspector} checks={snapshot.verification} note={t('lab.derivedNote')} emptyLabel={t('lab.dataStub')}
              label={t('lab.inspectorPanel')}
              labels={{ properties: t('lab.inspectorTab.properties'), readings: t('lab.inspectorTab.readings'), checks: t('lab.inspectorTab.checks') }}
              onEdit={noop} onChoice={noop} onHighlight={noop} />
          </ResponsiveInspector>
        )}
      </div>
    </div>
  )
}

export const workspaceClasses = css
