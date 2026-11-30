import { useEffect, useRef, useState } from 'react'
import { LoadingState } from '../LoadingState.tsx'
import type { PhysicsWorkspaceProps } from '../PhysicsWorkspace.tsx'
import { AgentDrawer } from '../AgentDrawer.tsx'
import { Menu } from '@physicsos/ui-kit'
import { ExperimentGuidePanel } from '../ExperimentGuidePanel.tsx'
import { ExperimentReportPanel } from '../ExperimentReportPanel.tsx'
import { experimentMetaOf } from '../physics/experiment-summaries.ts'
import { ContributionPanel, ContributionAuthorBadge } from './ContributionPanel.tsx'
import { CommunityExperimentFrame } from './CommunityExperimentFrame.tsx'
import {
  contributionApi,
  contributionReleaseIdentity,
  selectContributionRelease,
  type ExperimentPackageView,
} from './contribution-api.ts'
import { LensControls } from './LensControls.tsx'
import { ExperimentNotebook } from './ExperimentNotebook.tsx'
import { OptionalLensBench } from './OptionalLensBench.tsx'
import { lensBounds, lensParameter, lensReading } from './lens-bench.ts'
import { useExperimentSession } from './use-experiment-session.ts'
import { useExperimentAppearance } from './use-experiment-appearance.ts'
import { experimentHref } from './experiment-navigation.ts'
import css from './ExperimentPage.module.css'
import lensCss from './LensWorkspace.module.css'
import { WorkbenchFloatPanel, useWorkbenchSafeRect } from '../WorkbenchFloatPanel.tsx'
import { layoutWorkbenchPanels, type WorkbenchPanelRequest } from '../workbench-geometry.ts'
import { EditionSwitcher } from './EditionSwitcher.tsx'

const ZONES = [
  { factor: 3, title: '照相机', condition: 'u = 3f', hint: '倒立 · 缩小' },
  { factor: 2, title: '等大成像', condition: 'u = 2f', hint: '倒立 · 等大' },
  { factor: 1.5, title: '投影仪', condition: 'u = 1.5f', hint: '倒立 · 放大' },
  { factor: 1, title: '焦点', condition: 'u = f', hint: '出射光平行' },
  { factor: 0.5, title: '放大镜', condition: 'u = 0.5f', hint: '正立 · 虚像' },
] as const
const TASKS = [
  ['调整物距', '拖动物体，观察它经过 2F 与 F 时，像的位置和大小怎样变化。'],
  ['寻找清晰像', '拖动光屏，直到清晰的实像落在屏上。虚像能用光屏接到吗？'],
  ['记录与比较', '分别记录几组物距、像距与像的性质，用你的数据归纳成像规律。'],
] as const

/** A dedicated learning page; all facts, tools and persistence still use the shared runtime. */
export function ConvexLensPage({
  runtime,
  onSceneChange,
  t,
  onSwitchExperiment,
  onReturnToChat,
  onAddToCanvas,
  recordAttempt,
  experimentMeta,
}: PhysicsWorkspaceProps) {
  const { session, snapshot, commit } = useExperimentSession(runtime, onSceneChange)
  const [savedRelease, setRelease] = useState<ExperimentPackageView | null>()
  const appearance = useExperimentAppearance(session, 'convex-lens')
  const offerAppearance = appearance.offer
  const release = appearance.pending ?? appearance.applied ?? savedRelease
  const [releaseError, setReleaseError] = useState('')
  const [releaseAttempt, setReleaseAttempt] = useState(0)
  const [frameFailedId, setFrameFailedId] = useState<string | null>(null)
  const [contributing, setContributing] = useState(false)
  useEffect(() => {
    let alive = true
    setReleaseError('')
    const pinned = session.getScene()?.metadata.experimentRelease
    void contributionApi
      .catalog()
      .then((catalog) => {
        if (!alive) return
        const selected = selectContributionRelease(catalog, pinned)
        if (selected === undefined || (selected !== null && !selected.entryUrl)) {
          setReleaseError('该记录使用的实验版本暂时无法载入。参数和记录已保留。')
          return
        }
        setRelease(selected)
        if (pinned === undefined) session.setRelease(contributionReleaseIdentity(selected))
        offerAppearance(catalog.active)
      })
      .catch(() => {
        if (alive) setReleaseError('暂时无法读取实验版本，请检查网络后重试。')
      })
    return () => {
      alive = false
    }
  }, [session, releaseAttempt, offerAppearance])
  const [task, setTask] = useState(0)
  const [controlsOpen, setControlsOpen] = useState(() => window.innerWidth >= 1080)
  const [notebookOpen, setNotebookOpen] = useState(false)
  const [panel, setPanel] = useState<'guide' | 'report' | 'agent' | undefined>(undefined)
  const [message, setMessage] = useState('')
  const root = useRef<HTMLDivElement>(null)
  const [activePanel, setActivePanel] = useState('controls')
  const [moreOpen, setMoreOpen] = useState(false)
  const safeRect = useWorkbenchSafeRect(root, `${release?.id ?? 'native'}:${message !== ''}:${snapshot.branch !== undefined}:${appearance.available}`)
  const requests: WorkbenchPanelRequest[] = []
  if (notebookOpen) requests.push({ id: 'notebook', placement: 'top-right', width: 380, height: 480 })
  if (controlsOpen && panel !== 'agent') requests.push({ id: 'controls', placement: 'bottom-right', width: 310, height: 370 })
  if (panel === 'agent') requests.push({ id: 'agent', placement: 'bottom-right', width: 350, height: 430 })
  const panelLayout = layoutWorkbenchPanels(safeRect, requests, activePanel)
  const showPanel = (id: string) => panelLayout.panels[id]?.visible === true
  const share = () => {
    const url = new URL(window.location.href)
    url.hash = experimentHref('convex-lens')
    const clipboard = navigator.clipboard as Clipboard | undefined
    if (clipboard === undefined) { setMessage('请从地址栏复制实验链接。'); return }
    void clipboard.writeText(url.toString()).then(
      () => { setMessage('实验链接已复制，可分享给同学。') },
      () => { setMessage('暂时无法复制，请从地址栏复制实验链接。') },
    )
  }
  const initial = useRef(
    snapshot.inspector
      .flatMap(section => section.parameters ?? [])
      .map(parameter => ({ id: parameter.id, value: parameter.value })),
  )
  const f = lensParameter(snapshot, 'focal-length')
  const u = lensParameter(snapshot, 'object-distance')
  const image = snapshot.view.opticalImages?.[0]
  const screenLit = snapshot.view.opticalScreens?.[0]?.lit === true
  const nature = lensReading(snapshot, 'image-nature')
  const meta = experimentMeta ?? experimentMetaOf('convex-lens')
  const benchProps = {
    snapshot,
    preview: session.previewParameter,
    commit: session.commitParameter,
    cancel: session.cancelPreview,
  }
  const bounds = lensBounds(snapshot)
  const outside = image !== undefined && (image.at.x < bounds.min || image.at.x > bounds.max)
  const reset = (): void => {
    session.cancelPreview()
    for (const parameter of initial.current) session.commitParameter(parameter.id, parameter.value)
    setMessage('装置已复位，实验记录已保留。')
  }
  return (
    <div
      ref={root}
      className={`${css.page} ${lensCss.workspace}`}
      data-physicsos-surface="lab"
      data-physicsos-domain="optics"
      data-experiment-page="convex-lens"
      data-scene-revision={snapshot.sceneRevision}
      data-verification-status={snapshot.status}
      data-image-kind={image?.nature ?? 'none'}
      data-screen-lit={String(screenLit)}
    >
      <div className={lensCss.topChrome} data-workbench-chrome="top"><header className={`${css.header} ${lensCss.header}`}>
        <div>
          <button
            type="button"
            className={css.breadcrumb}
            onClick={onSwitchExperiment ?? onReturnToChat}
          >
            ← 实验中心 <span>/ 光学</span>
          </button>
          <div className={css.titleLine}>
            <h1>凸透镜成像规律</h1>
            <span className={css.subjectTag}>初中物理</span>
          </div>
          <p className={css.subtitle}>移动物体与光屏，让成像的规律自己浮现。</p>
        </div>
        <div className={`${css.headerActions} ${lensCss.headerActions}`}>
          <EditionSwitcher variant="compact" />
          <button type="button" className={css.subtleButton} aria-pressed={showPanel('controls')} onClick={() => {
            if (showPanel('controls')) { setControlsOpen(false); return }
            setControlsOpen(true); setPanel(undefined); setActivePanel('controls')
          }}>{t('lab.inspectorPanel')}</button>
          <button type="button" className={css.subtleButton} aria-pressed={showPanel('notebook')} onClick={() => {
            if (showPanel('notebook')) { setNotebookOpen(false); return }
            setNotebookOpen(true); setActivePanel('notebook')
          }}>{t('lab.tab.data')}</button>
          <Menu open={moreOpen} portal autoFocus side="bottom" align="end" onClose={() => { setMoreOpen(false) }}
            anchor={<button type="button" className={css.subtleButton} aria-expanded={moreOpen} onClick={() => { setMoreOpen(value => !value) }}>{t('lab.more')}</button>}
            items={[
              ...(onAddToCanvas === undefined ? [] : [{ id: 'add', label: t('canvas.addToCanvas') }]),
              { id: 'contribute', label: '贡献实验' }, { id: 'guide', label: '实验指南' },
              { id: 'report', label: '实验报告' }, { id: 'share', label: '分享实验' },
              ...(onReturnToChat === undefined ? [] : [{ id: 'chat', label: t('lab.backToChat') }]),
            ]}
            onSelect={id => {
              setMoreOpen(false)
              if (id === 'add') onAddToCanvas?.()
              if (id === 'contribute') setContributing(true)
              if (id === 'guide') setPanel('guide')
              if (id === 'report') setPanel('report')
              if (id === 'share') share()
              if (id === 'chat') onReturnToChat?.()
            }} />
          <button
            type="button"
            className={css.tutorButton}
            aria-pressed={showPanel('agent')}
            onClick={() => {
              if (showPanel('agent')) { setPanel(undefined); return }
              setPanel('agent'); setActivePanel('agent')
            }}
          >
            <span>✧</span> AI 助教
          </button>
        </div>
      </header>
      {release ? (
        <ContributionAuthorBadge author={release.author} version={release.version} />
      ) : null}
      {appearance.available || appearance.error ? <div className={css.appearanceUpdate}>
        {appearance.available ? <button type="button" className={css.subtleButton} disabled={appearance.busy}
          onClick={() => { void appearance.start() }}>{appearance.busy ? '正在载入新版外观…' : '使用新版实验外观'}</button> : null}
        {appearance.error ? <span role="alert">{appearance.error}</span> : null}
      </div> : null}
      {message ? (
        <div className={css.notice} role="status">
          {message}
          <button
            type="button"
            aria-label="关闭提示"
            onClick={() => {
              setMessage('')
            }}
          >
            ×
          </button>
        </div>
      ) : null}
      {snapshot.branch ? (
        <div className={css.notice}>
          正在探索原题的实验分支。
          <button
            type="button"
            onClick={() => {
              session.cancelPreview()
              if (runtime.restoreOrigin) commit(runtime.restoreOrigin())
            }}
          >
            恢复原题条件
          </button>
        </div>
      ) : null}
      <nav className={`${css.steps} ${lensCss.steps}`} aria-label="实验步骤">
        {TASKS.map(([title], index) => (
          <button
            type="button"
            key={title}
            className={task === index ? css.stepActive : css.step}
            aria-current={task === index ? 'step' : undefined}
            onClick={() => {
              setTask(index)
            }}
          >
            <span>{String(index + 1).padStart(2, '0')}</span>
            {title}
            <i>→</i>
          </button>
        ))}
      </nav></div>
      <div className={`${css.experimentGrid} ${lensCss.grid}`}>
        <section className={`${css.stageCard} ${lensCss.stageCard}`} aria-label="光学实验台">
          <div className={`${css.stageToolbar} ${lensCss.stageToolbar}`} data-workbench-chrome="top">
            <div className={css.viewSwitch}>
              <span>三维实验台{release ? ` · v${release.version}` : ''}</span>
            </div>
            <div className={css.stageActions}>
              <button
                type="button"
                className={css.iconButton}
                aria-label="复位装置"
                title="复位装置"
                onClick={reset}
              >
                ↺
              </button>
              <button
                type="button"
                className={css.iconButton}
                aria-label="全屏实验"
                title="全屏实验"
                onClick={() => {
                  const action = document.fullscreenElement
                    ? document.exitFullscreen()
                    : root.current?.requestFullscreen()
                  void action?.catch(() => {
                    setMessage('当前浏览器不支持全屏，可旋转手机获得更大视野。')
                  })
                }}
              >
                ⛶
              </button>
            </div>
          </div>
          <div className={`${css.stage} ${lensCss.stage}`}>
            <div className={`${css.stageCaption} ${lensCss.stageCaption}`} data-workbench-chrome="top">
              <span className={css.eyebrow}>OPTICAL BENCH</span>
              <span className={css.liveBadge}>
                {snapshot.status === 'verified'
                  ? '● 物理校验通过'
                  : snapshot.status === 'failed'
                    ? '求解失败'
                    : '检查实验条件'}
              </span>
            </div>
            <div className={lensCss.viewport} data-workbench-viewport>{releaseError ? (
              <div className={css.threeStatus} role="alert">
                <strong>{releaseError}</strong>
                <button
                  type="button"
                  className={css.subtleButton}
                  onClick={() => {
                    setReleaseAttempt(value => value + 1)
                  }}
                >
                  重新读取版本
                </button>
              </div>
            ) : release === undefined ? (
              <div className={css.threeStatus}>
                <LoadingState inline>正在读取实验版本…</LoadingState>
              </div>
            ) : release?.entryUrl && frameFailedId !== release.id ? (
              <CommunityExperimentFrame
                key={release.id}
                experimentId="convex-lens"
                entryUrl={release.entryUrl}
                protocolVersion={release.protocolVersion ?? 1}
                {...(release.protocolVersion === 3 ? { presentation: { mode: 'embedded' as const } } : {})}
                onStatusChange={(status) => {
                  appearance.onStatus(release.id, status)
                  if (appearance.pending === null) {
                    if (status === 'failed') setFrameFailedId(release.id)
                    else if (status === 'ready') setFrameFailedId(prev => prev === release.id ? null : prev)
                  }
                }}
                session={session}
              />
            ) : (
              <OptionalLensBench {...benchProps} />
            )}</div>
            <div className={`${css.stageFoot} ${lensCss.stageFoot}`} data-workbench-chrome="bottom">
              <span>拖动空白处旋转视角 · 右侧调节实验条件</span>
              <span>长度单位 cm</span>
            </div>
          </div>
          <div className={lensCss.bottomChrome} data-workbench-chrome="bottom"><div className={`${css.resultStrip} ${lensCss.resultStrip}`} aria-live="polite">
            <div>
              <span>
                像距 <i>v</i>
              </span>
              <strong>
                {lensReading(snapshot, 'image_distance')}
                <small>{image ? ' cm' : ''}</small>
              </strong>
            </div>
            <div>
              <span>
                放大率 <i>m</i>
              </span>
              <strong>
                {lensReading(snapshot, 'magnification')}
                <small>{image ? ' 倍' : ''}</small>
              </strong>
            </div>
            <div className={css.imageResult}>
              <span>像的性质</span>
              <strong>{nature}</strong>
            </div>
          </div>
          <div className={`${screenLit ? css.screenSuccess : css.screenHint} ${lensCss.screenHint}`}>
            <span>{screenLit ? '✓' : '◎'}</span>
            <div>
              <strong>
                {screenLit
                  ? '光屏上出现清晰的实像'
                  : image?.nature === 'virtual'
                    ? '虚像不能用光屏承接'
                    : image === undefined
                      ? '物体在焦点上，没有有限位置的像'
                      : '移动光屏，寻找清晰的像'}
              </strong>
              <p>
                {outside ? '像位于当前视野之外，像距读数仍显示真实计算结果。' : TASKS[task]?.[1]}
              </p>
            </div>
          </div></div>
        </section>
        {controlsOpen && panel !== 'agent' ? <WorkbenchFloatPanel role="complementary" title={t('lab.inspectorPanel')} closeLabel={t('lab.closeInspector')} onClose={() => { setControlsOpen(false) }} placement="bottom-right" width={310} height={370} expanded desktopDefault={false}
          layout={panelLayout.panels.controls} storageKey="convex-lens:controls" onActivate={() => { setActivePanel('controls') }}>
          <div className={`${css.controlCard} ${lensCss.controls}`}>
            <LensControls {...benchProps} />
            <div className={css.layers}>
              <label>
                <input
                  type="checkbox"
                  checked={snapshot.view.visible.rays === true}
                  onChange={(event) => {
                    session.cancelPreview()
                    commit(runtime.setObservable('rays', event.target.checked))
                  }}
                />
                主光线光路
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={snapshot.view.visible.image === true}
                  onChange={(event) => {
                    session.cancelPreview()
                    commit(runtime.setObservable('image', event.target.checked))
                  }}
                />
                显示像的位置
              </label>
            </div>
            <div className={css.law}>
              <span>薄透镜成像公式</span>
              <strong>1/u + 1/v = 1/f</strong>
              <p>理想薄透镜模型 · 忽略像差</p>
            </div>
          </div></WorkbenchFloatPanel> : null}
      </div>
      {notebookOpen ? <WorkbenchFloatPanel title={t('lab.tab.data')} closeLabel={t('lab.collapse')} onClose={() => { setNotebookOpen(false) }} placement="top-right" width={380} height={480} expanded desktopDefault={false}
        layout={panelLayout.panels.notebook} storageKey="convex-lens:notebook" onActivate={() => { setActivePanel('notebook') }}><div className={lensCss.notebook}>
        <section className={`${css.presets} ${lensCss.presets}`} aria-label="典型成像条件">
          <div className={css.presetHeading}>
            <h2>从五种条件中发现规律</h2>
            <span>保持焦距不变，只改变物距</span>
          </div>
          <div className={`${css.zoneGrid} ${lensCss.zoneGrid}`}>
            {ZONES.map(zone => (
              <button
                type="button"
                key={zone.factor}
                className={Math.abs(u / f - zone.factor) < 0.001 ? css.zoneActive : css.zone}
                onClick={() => {
                  session.commitParameter('object-distance', f * zone.factor)
                  setTask(1)
                }}
              >
                <span>{zone.title}</span>
                <strong>{zone.condition}</strong>
                <small>{zone.hint}</small>
              </button>
            ))}
          </div>
        </section>
        <ExperimentNotebook session={session} embedded />
      </div></WorkbenchFloatPanel> : null}

      {contributing ? (
        <ContributionPanel
          onClose={() => {
            setContributing(false)
          }}
        />
      ) : null}
      {panel === 'guide' && meta ? (
        <ExperimentGuidePanel
          meta={meta}
          title={snapshot.title}
          t={t}
          onClose={() => {
            setPanel(undefined)
          }}
        />
      ) : null}
      {panel === 'report' ? (
        <ExperimentReportPanel
          snapshot={snapshot}
          observations={session.getNotebook()}
          t={t}
          onClose={() => {
            setPanel(undefined)
          }}
        />
      ) : null}
      {panel === 'agent' ? (
        <WorkbenchFloatPanel role="complementary" title={t('lab.agent')} closeLabel={t('lab.collapse')} onClose={() => { setPanel(undefined) }} placement="bottom-right" width={350} height={430} expanded desktopDefault={false}
          layout={panelLayout.panels.agent} storageKey="convex-lens:agent" onActivate={() => { setActivePanel('agent') }}>
          <AgentDrawer embedded
            snapshot={snapshot}
            runtime={runtime}
            onSnapshot={commit}
            t={t}
            {...(recordAttempt === undefined ? {} : { recordAttempt })}
          /></WorkbenchFloatPanel>
      ) : null}
    </div>
  )
}
