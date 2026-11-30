import { sceneRefOf } from './surface-store.ts'
/**
 * Experiment library home.
 *
 * The single chooser every entry point opens — sidebar "新建", the Home quick
 * action and the Lab empty state — so there is ONE template list, not three.
 *
 * Reading order is deliberately three beats, not seven:
 *
 *   1. Header — the mascot, title and available-experiment count.
 *   2. Focus row — continue the active/recent scene or open a recommendation.
 *   3. Browse — one filter bar (subject chips · search · 学段), then the grid
 *      grouped by subject, so the catalogue reads as a handful of short shelves
 *      rather than one wall. A subject chip or a search collapses it to a flat
 *      list.
 *
 * The number of templates is deliberately NOT written here: this comment said
 * "38 templates" long after the catalogue had grown past fifty, and a count in
 * prose is a fact that goes stale without anything failing.
 * {@link SELECTABLE_TEMPLATE_COUNT} is the runtime source, and
 * `experiment-summaries.client.spec.ts` is the parity gate.
 *
 * Every card carries scene artwork ({@link ExperimentArt}) on a consistent
 * plate; section fades respect prefers-reduced-motion. Picking one builds a real
 * PhysicsScene via the {@link ExperimentTemplateRegistry} and hands it to the
 * Lab.
 */

import { useMemo, useState, type CSSProperties } from 'react'
import clsx from 'clsx'
import type { SnapshotSelectorHook } from '../view-props.ts'
import { Button, IconSearchOutlineMedium, Menu } from '@physicsos/ui-kit'
import { knowledgeNodeOf } from '@physicsos/question-core'

import {
  createExperimentSceneRef,
  EXPERIMENT_TEMPLATES,
  EXPERIMENT_TEMPLATE_GROUPS,
  SELECTABLE_TEMPLATE_COUNT,
  type ExperimentDomain,
  type ExperimentStage,
  type ExperimentTemplate,
} from './physics/experiment-templates.ts'
import { ExperimentArt, artTemplateIdOfSceneId } from './physics/experiment-artwork.tsx'
import { experimentMetaOf } from './physics/experiment-summaries.ts'
import { recommendExperiments } from './physics/experiment-recommendations.ts'
import type { LearningRecordState } from './learning-record-store.ts'
import type { PhysicsosKey } from './locales.ts'
import { Mascot } from './Mascot.tsx'
import { LabStudySection, type LabStudySectionProps } from './LabStudySection.tsx'
import type { PhysicsSceneRef, PhysicsSurfaceId, RecentExperimentsState } from './surface-store.ts'
import { formatUpdatedAt } from './workspaceMeta.ts'
import { IconPhysicsPlay, IconCircuitSeries } from './icons/physics-icons.tsx'
import { EditionSwitcher } from './experiments/EditionSwitcher.tsx'
import { EXPERIMENT_EDITIONS, setExperimentEdition, useExperimentEdition } from './experiments/experiment-edition.ts'
import { EXPERIMENT_STUDIO_SPECS } from './experiments/gemini/experiment-guides.ts'
import css from './ExperimentPicker.module.css'
import catalogCss from './ExperimentCatalog.module.css'

/** Locale keys for the domain tabs. 'all' is the union tab, not a group id. */
type TabId = 'all' | ExperimentDomain

/* One tab per registered group, in registry order, so a domain added to the
   template registry shows up here without a second hand-kept list. */
const TABS: readonly { id: TabId; label: PhysicsosKey }[] = [
  { id: 'all', label: 'lab.template.group.all' },
  ...EXPERIMENT_TEMPLATE_GROUPS.map(group => ({ id: group.id, label: group.label })),
]

/** 学段 partition switch. 'all' unions both stages, mirroring the domain tabs. */
type StageId = 'all' | ExperimentStage

const STAGES: readonly { id: StageId; label: PhysicsosKey }[] = [
  { id: 'all', label: 'lab.template.stage.all' },
  { id: 'junior', label: 'lab.template.stage.junior' },
  { id: 'senior', label: 'lab.template.stage.senior' },
]

const RECENT_STORAGE_KEY = 'physicsos.recent-experiments'
const RECENT_LIMIT = 3

const DOMAIN_IDS: readonly ExperimentDomain[] = EXPERIMENT_TEMPLATE_GROUPS.map(group => group.id)

/** Narrow a stored domain string to a subject-coloured domain, if it is one. */
const asDomain = (value: string): ExperimentDomain | undefined =>
  DOMAIN_IDS.find(domain => domain === value)

/** Entrance order of a section; each step adds one beat of stagger. */
const revealAt = (step: number): CSSProperties =>
  ({ '--physics-reveal-delay': `${step * 55}ms` }) as CSSProperties

/** Per-card stagger inside a rail or grid. */
const cardAt = (index: number): CSSProperties =>
  ({ '--physics-card-index': String(Math.min(index, 14)) }) as CSSProperties

/** Read the recent template ids, newest first. The try guards non-browser tests. */
function readRecent(): string[] {
  try {
    const raw = globalThis.localStorage.getItem(RECENT_STORAGE_KEY)
    if (raw === null) return []
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string').slice(0, RECENT_LIMIT)
      : []
  } catch {
    return []
  }
}

/** Prepend a template id, dedup, cap to the limit. The try guards absent storage. */
function pushRecent(id: string): string[] {
  const next = [id, ...readRecent().filter(existing => existing !== id)].slice(0, RECENT_LIMIT)
  try {
    globalThis.localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(next))
  } catch {
    /* storage unavailable (private mode / test) — the picker still works, just
       without persistence across reloads. */
  }
  return next
}

export interface ExperimentPickerProps {
  readonly t: (key: PhysicsosKey) => string
  readonly openSurface: (
    id: PhysicsSurfaceId,
    sceneRef?: PhysicsSceneRef,
  ) => void
  /** Persisted recent scenes; the newest one powers 继续上次实验. */
  readonly useRecentExperiments: SnapshotSelectorHook<RecentExperimentsState>
  /** The student's self-check history; powers the 为你推荐 rail. */
  readonly useLearningRecord: SnapshotSelectorHook<LearningRecordState>
  /** Present when the chooser was opened over a running experiment. */
  readonly resume?: {
    readonly title: string
    /** Lab domain of the running scene, for the subject colour. */
    readonly domain?: string
    /** Scene id of the running scene, so the card shows its template's artwork. */
    readonly sceneId?: string
    readonly onResume: () => void
  }
  /**
   * Open the Lab assembling a circuit from scratch. Optional so the chooser can
   * still be mounted without a builder host (tests, embeds).
   */
  readonly onFreeBuild?: () => void
  /** An existing workbench adds an independent instance rather than switching the global lab. */
  readonly mode?: 'open' | 'add'
  readonly onPick?: (template: ExperimentTemplate, ref: PhysicsSceneRef) => void
  readonly onAddScene?: (ref: PhysicsSceneRef) => void
  readonly onAddTemplate?: (template: ExperimentTemplate, ref: PhysicsSceneRef) => void
  readonly onNewCanvas?: () => void
  /** Read-only study disclosures are omitted from the workbench's add-mode chooser. */
  readonly practiceQuestion?: LabStudySectionProps['practiceQuestion']
  readonly paperApi?: LabStudySectionProps['paperApi']
}

/** One shelf of the browse grid: a subject heading and its templates. */
interface Shelf {
  readonly id: ExperimentDomain | 'results'
  readonly label: string
  readonly templates: readonly ExperimentTemplate[]
}

export function ExperimentPicker({
  t,
  openSurface,
  useRecentExperiments,
  useLearningRecord,
  resume,
  onFreeBuild,
  mode = 'open',
  onPick,
  onAddScene,
  onAddTemplate,
  onNewCanvas,
  practiceQuestion,
  paperApi,
}: ExperimentPickerProps) {
  const [query, setQuery] = useState('')
  const [tab, setTab] = useState<TabId>('all')
  const [stage, setStage] = useState<StageId>('all')
  const [recent, setRecent] = useState<string[]>(() => readRecent())
  const [addMenuOpen, setAddMenuOpen] = useState(false)
  const [edition] = useExperimentEdition()
  const editionMeta = EXPERIMENT_EDITIONS[edition]
  const lastScene = useRecentExperiments(state => state.items[0])
  const attempts = useLearningRecord(state => state.attempts)

  const openPendulumFlagship = (): void => {
    const pendulumTemplate = EXPERIMENT_TEMPLATES.find(item => item.id === 'simple-pendulum')
    if (pendulumTemplate === undefined) return
    setExperimentEdition('gemini-v2')
    pick(pendulumTemplate)
  }

  const pick = (template: ExperimentTemplate): void => {
    if (template.comingSoon === true) return
    const title = t(template.label)
    const ref: PhysicsSceneRef = { ...createExperimentSceneRef(template, title), canvasTemplateId: template.id,
      canvasSource: { kind: 'template', id: template.id, title } }
    if (onPick === undefined) openSurface('lab', ref)
    else onPick(template, ref)
    setRecent(pushRecent(template.id))
  }

  const trimmedQuery = query.trim()
  const searching = trimmedQuery !== ''

  /* Grouped shelves while browsing 全部; a flat result list once a subject chip
     or a search narrows the set — grouping a filtered list would just repeat
     the filter as a heading. */
  const shelves = useMemo<readonly Shelf[]>(() => {
    const byStage = (templates: readonly ExperimentTemplate[]) =>
      stage === 'all' ? templates : templates.filter(template => template.stage === stage)
    const q = trimmedQuery.toLowerCase()
    const byQuery = (templates: readonly ExperimentTemplate[]) =>
      q === ''
        ? templates
        : templates.filter((template) => {
          const name = t(template.label).toLowerCase()
          const hint = t(template.hint).toLowerCase()
          const tags = template.tags.join(' ').toLowerCase()
          /* Aliases carry exam keywords and synonyms (斜上抛、伏安法…) that
             never appear in the visible name — same role as the reference
             lab's searchAliases. */
          const aliases = (experimentMetaOf(template.id)?.aliases ?? []).join(' ').toLowerCase()
          return (
            name.includes(q) ||
            hint.includes(q) ||
            tags.includes(q) ||
            aliases.includes(q) ||
            template.id.includes(q)
          )
        })

    if (tab === 'all' && q === '') {
      return EXPERIMENT_TEMPLATE_GROUPS.map(group => ({
        id: group.id,
        label: t(group.label),
        templates: byStage(group.templates),
      })).filter(shelf => shelf.templates.length > 0)
    }
    const source =
      tab === 'all'
        ? EXPERIMENT_TEMPLATES
        : (EXPERIMENT_TEMPLATE_GROUPS.find(group => group.id === tab)?.templates ?? [])
    const templates = byQuery(byStage(source))
    return templates.length === 0
      ? []
      : [
        {
          id: tab === 'all' ? 'results' : tab,
          label:
              tab === 'all'
                ? t('lab.template.picker.allTemplates')
                : t(`lab.template.group.${tab}`),
          templates,
        },
      ]
  }, [tab, stage, trimmedQuery, t])

  const grouped = tab === 'all' && !searching
  const resultCount = shelves.reduce((sum, shelf) => sum + shelf.templates.length, 0)

  /* Weakness-targeted picks first, curated classics as fill; the student's own
     最近使用 stays off the classic fill so discovery never repeats it. */
  const recommendations = useMemo(
    () => recommendExperiments({ attempts, excludeClassicIds: recent }),
    [attempts, recent],
  )

  /* One continue card: the scene the chooser covers when there is one (切换实验
     over a running experiment), else the newest persisted scene — restorable
     across reloads exactly as created. */
  const lastDomain = lastScene === undefined ? undefined : asDomain(lastScene.domain)
  const continueCard =
    resume !== undefined
      ? {
        eyebrow: t('lab.template.picker.resume'),
        title: resume.title,
        meta: t('lab.picker.continue.running'),
        domain: resume.domain === undefined ? undefined : asDomain(resume.domain),
        templateId:
            resume.sceneId === undefined ? undefined : artTemplateIdOfSceneId(resume.sceneId),
        kind: 'experiment' as const,
        state: 'running',
        onOpen: resume.onResume,
      }
      : lastScene !== undefined
        ? {
          eyebrow: t('lab.picker.continue.title'),
          title: lastScene.title,
          meta: [
            lastDomain === undefined ? undefined : t(`lab.template.group.${lastDomain}`),
            t(lastScene.kind === 'question' ? 'recent.kind.question' : 'recent.kind.experiment'),
            formatUpdatedAt(lastScene.updatedAt),
          ]
            .filter((part): part is string => part !== undefined && part !== '')
            .join(' · '),
          domain: lastDomain,
          templateId: artTemplateIdOfSceneId(lastScene.sceneId),
          kind: lastScene.kind,
          state: 'stored',
          onOpen: () => {
            if (mode === 'add' && onAddScene !== undefined) onAddScene(sceneRefOf(lastScene))
            else openSurface('lab', sceneRefOf(lastScene))
          },
        }
        : undefined

  const hasFocusRow = continueCard !== undefined || recommendations.length > 0

  return (
    <div className={clsx(css.root, catalogCss.root)} data-physicsos-surface="lab" data-physicsos-state="picker" data-physicsos-picker-mode={mode}>
      <div className={clsx(css.panel, catalogCss.panel)}>
        {/* ---------------------------------------------------------- header */}
        <header className={clsx(css.header, catalogCss.header, css.reveal)} style={revealAt(0)}>
          <Mascot pose="search" size={40} className={css.mascot} />
          <div className={clsx(css.headerCopy, catalogCss.headerCopy)}>
            <h2 className={clsx(css.title, catalogCss.title)}>{t(mode === 'add' ? 'canvas.selectExperiment' : 'lab.template.empty.title')}</h2>
            <p className={css.body}>{t(mode === 'add' ? 'canvas.inspectorNote' : 'lab.template.empty.body')}</p>
            {onNewCanvas === undefined ? null : <button className={css.uploadEntry} type="button" onClick={onNewCanvas}>{t('canvas.new')}</button>}
            {mode !== 'open' || onAddTemplate === undefined ? null : <Menu open={addMenuOpen} portal autoFocus
              onClose={() => { setAddMenuOpen(false) }}
              anchor={<Button variant="outline" onClick={() => { setAddMenuOpen(!addMenuOpen) }}>{t('canvas.addToCanvas')}</Button>}
              items={EXPERIMENT_TEMPLATES.filter(template => template.comingSoon !== true).map(template => ({ id: template.id, label: t(template.label) }))}
              onSelect={id => {
                setAddMenuOpen(false)
                const template = EXPERIMENT_TEMPLATES.find(item => item.id === id)
                if (template !== undefined) onAddTemplate(template, createExperimentSceneRef(template, t(template.label)))
              }} />}
            {mode === 'open' ? <button className={css.uploadEntry} type="button" onClick={() => { openSurface('contribute') }}>
              {t('nav.contribute')} ↑
            </button> : null}
            <a className={css.developerLink} href="/physicsos/developers/index.html" target="_blank" rel="noopener noreferrer">
              开发者文档与贡献规范 ↗
            </a>
          </div>
          <span className={clsx(css.headerCount, catalogCss.headerCount)}>
            {/* The badge numbers what a student can actually open; the grid
                below also renders the coming-soon card, so labelling this
                "所有实验" made 43 sit next to 44 cards. */}
            <strong className={clsx(css.headerCountValue, catalogCss.headerCountValue)}>{SELECTABLE_TEMPLATE_COUNT}</strong>
            <span>{t('lab.template.picker.availableTemplates')}</span>
          </span>
        </header>

        {/* --------------------------------------------------- edition showcase */}
        <section
          className={clsx(css.editionBanner, css.reveal)}
          style={revealAt(0.5)}
          aria-label="实验版本展示切换"
          data-physicsos-edition-banner={edition}
        >
          <div className={css.editionCopy}>
            <div className={css.editionTop}>
              <span className={css.editionChip}>
                {edition === 'gemini-v2' ? '全新升级 · 第二版' : '经典版本 · 第一版'}
              </span>
              <strong className={css.editionTitle}>{editionMeta.title}</strong>
            </div>
            <p className={css.editionDesc}>
              {editionMeta.tagline} 全部 {SELECTABLE_TEMPLATE_COUNT} 个物理实验均支持在两版之间随时无缝切换，实时保留当前参数与实验记录。
            </p>
          </div>
          <div className={css.editionActions}>
            <EditionSwitcher variant="standard" />
            {mode === 'open' ? (
              <button
                type="button"
                className={css.flagshipBtn}
                data-open-pendulum-flagship=""
                onClick={openPendulumFlagship}
              >
                <span>体验单摆 3D 样板</span>
                <IconPhysicsPlay size={13} />
              </button>
            ) : null}
          </div>
        </section>

        {/* ------------------------------------------------------- focus row */}
        {hasFocusRow ? (
          <div className={clsx(css.focusRow, catalogCss.focusRow,
            continueCard === undefined && css.focusRowNoContinue,
            continueCard === undefined && catalogCss.focusRowNoContinue)}>
            {continueCard === undefined ? null : (
              <button
                type="button"
                className={clsx(
                  css.continueCard, catalogCss.continueCard,
                  css.reveal,
                  continueCard.domain !== undefined && css[`subject-${continueCard.domain}`],
                )}
                style={revealAt(1)}
                data-physicsos-continue={continueCard.state}
                onClick={continueCard.onOpen}
              >
                <span className={clsx(css.continueArt, catalogCss.continueArt)} aria-hidden="true">
                  <ExperimentArt templateId={continueCard.templateId} kind={continueCard.kind} />
                </span>
                <span className={clsx(css.continueBody, catalogCss.continueBody)}>
                  <span className={css.continueEyebrow}>
                    {continueCard.state === 'running' ? (
                      <span className={css.liveDot} aria-hidden="true" />
                    ) : null}
                    {continueCard.eyebrow}
                  </span>
                  <span className={clsx(css.continueTitle, catalogCss.continueTitle)}>{continueCard.title}</span>
                  <span className={clsx(css.continueMeta, catalogCss.continueMeta)}>{continueCard.meta}</span>
                  <span className={css.continueCta}>
                    {t(mode === 'add' ? 'canvas.addToCanvas' : 'lab.picker.continue.cta')}
                    <IconPhysicsPlay size={13} />
                  </span>
                </span>
              </button>
            )}

            {recommendations.length > 0 ? (
              <section
                className={clsx(css.recommendSection, catalogCss.recommendSection, css.reveal)}
                style={revealAt(2)}
                aria-label={t('lab.picker.recommend.title')}
                data-physicsos-recommend=""
              >
                <h3 className={css.sectionLabel}>{t('lab.picker.recommend.title')}</h3>
                <div className={clsx(css.recommendGrid, catalogCss.recommendGrid)}>
                  {recommendations.map(({ template, reason, nodeId }, index) => {
                    const node = nodeId === undefined ? undefined : knowledgeNodeOf(nodeId)
                    return (
                      <button
                        key={`recommend-${template.id}`}
                        type="button"
                        className={clsx(
                          css.recommendCard, catalogCss.recommendCard,
                          css.card,
                          css[`subject-${template.domain}`],
                        )}
                        style={cardAt(index)}
                        data-template-id={template.id}
                        data-reason={reason}
                        onClick={() => {
                          pick(template)
                        }}
                      >
                        <span className={clsx(css.art, catalogCss.art, css.artThumb)}>
                          <ExperimentArt templateId={template.id} />
                        </span>
                        <span className={css.recommendText}>
                          <span className={css.recommendReason}>
                            {reason === 'weakness'
                              ? `${t('lab.picker.recommend.weakness')}${node === undefined ? '' : ` · ${node.label}`}`
                              : t('lab.picker.recommend.classic')}
                          </span>
                          <span className={clsx(css.recommendName, catalogCss.recommendName)}>{t(template.label)}</span>
                          <span className={clsx(css.recommendHint, catalogCss.recommendHint)}>{t(template.hint)}</span>
                        </span>
                      </button>
                    )
                  })}
                </div>
              </section>
            ) : null}
          </div>
        ) : null}

        {/* ------------------------------------------------------ free build */}
        {onFreeBuild === undefined ? null : (
          <button
            type="button"
            className={clsx(css.freeBuild, catalogCss.freeBuild, css.reveal)}
            style={revealAt(2)}
            onClick={onFreeBuild}
          >
            <span className={css.freeBuildIcon} aria-hidden="true">
              <IconCircuitSeries size={20} />
            </span>
            <span className={css.freeBuildText}>
              <span className={css.freeBuildTitle}>{t('lab.picker.freeBuild.title')}</span>
              <span className={css.freeBuildHint}>{t('lab.picker.freeBuild.hint')}</span>
            </span>
            <span className={css.freeBuildCta}>{t('lab.picker.freeBuild.cta')}</span>
          </button>
        )}

        {/* ------------------------------------------------------ filter bar */}
        <div className={clsx(css.browseHead, catalogCss.browseHead, css.reveal)} style={revealAt(3)}>
          <div className={css.browseTitle}>
            <h3 className={css.browseHeading}>{t('lab.template.picker.allTemplates')}</h3>
            <span className={css.browseHint}>{t('lab.picker.browse.hint')}</span>
          </div>
          <div className={css.browseControls}>
            <div className={css.searchField}>
              <IconSearchOutlineMedium size={16} />
              <input
                type="search"
                className={css.search}
                placeholder={t('lab.template.picker.search')}
                aria-label={t('lab.template.picker.search')}
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value)
                }}
              />
            </div>
            {/* 学段 partition: the coarse 初中/高中 cut, so a junior student
                never wades through 复合场 to find 伏安法. */}
            <div
              className={css.stageTabs}
              role="tablist"
              aria-label={t('lab.template.picker.stage')}
              data-physicsos-stage={stage}
            >
              {STAGES.map(entry => (
                <button
                  key={entry.id}
                  type="button"
                  role="tab"
                  aria-selected={stage === entry.id}
                  className={clsx(css.stageTab, stage === entry.id && css.stageTabActive)}
                  onClick={() => {
                    setStage(entry.id)
                  }}
                >
                  {t(entry.label)}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div
          className={clsx(css.tabs, catalogCss.tabs, css.reveal)}
          style={revealAt(4)}
          role="tablist"
          aria-label={t('lab.template.picker.allTemplates')}
        >
          {TABS.map(entry => (
            <button
              key={entry.id}
              type="button"
              role="tab"
              aria-selected={tab === entry.id}
              className={clsx(
                css.tab,
                tab === entry.id && css.tabActive,
                entry.id !== 'all' && css[`subject-${entry.id}`],
              )}
              onClick={() => {
                setTab(entry.id)
              }}
            >
              {entry.id === 'all' ? null : <span className={css.tabDot} aria-hidden="true" />}
              {t(entry.label)}
            </button>
          ))}
        </div>

        {/* ---------------------------------------------------------- shelves */}
        {shelves.length === 0 ? (
          <div className={css.empty}>
            <p>{t('lab.template.picker.empty')}</p>
          </div>
        ) : (
          /* Keyed by the filters so switching re-runs the shelf entrance stagger. */
          <div className={css.shelves} key={`${tab}:${stage}:${trimmedQuery}`}>
            {shelves.map((shelf, shelfIndex) => (
              <section
                key={shelf.id}
                className={clsx(
                  css.shelf,
                  css.reveal,
                  shelf.id !== 'results' && css[`subject-${shelf.id}`],
                )}
                style={revealAt(5 + Math.min(shelfIndex, 6))}
                aria-label={shelf.label}
                data-physicsos-shelf={shelf.id}
              >
                {grouped ? (
                  <h4 className={css.shelfHead}>
                    <span className={css.shelfDot} aria-hidden="true" />
                    {shelf.label}
                    <span className={css.shelfCount}>{shelf.templates.length}</span>
                  </h4>
                ) : null}
                <div className={clsx(css.grid, catalogCss.grid)}>
                  {shelf.templates.map((template, index) => (
                    <button
                      key={template.id}
                      type="button"
                      className={clsx(
                        css.entry, catalogCss.entry,
                        css.card,
                        css[`subject-${template.domain}`],
                        template.comingSoon === true && css.entrySoon,
                      )}
                      style={cardAt(index)}
                      disabled={template.comingSoon === true}
                      data-stage={template.stage}
                      data-template-id={template.id}
                      onClick={() => {
                        pick(template)
                      }}
                    >
                      <span className={clsx(css.art, catalogCss.art, css.artThumb)}>
                        <ExperimentArt templateId={template.id} />
                      </span>
                      <span className={clsx(css.entryText, catalogCss.entryText)}>
                        <span className={clsx(css.entryName, catalogCss.entryName)}>
                          <span>{t(template.label)}</span>
                          {template.comingSoon === true ? (
                            <span className={css.soonBadge}>
                              {t('lab.template.picker.comingSoon')}
                            </span>
                          ) : recent.includes(template.id) ? (
                            <span className={css.recentBadge}>{t('lab.picker.recentBadge')}</span>
                          ) : null}
                        </span>
                        <span className={clsx(css.entryHint, catalogCss.entryHint)}>{t(template.hint)}</span>
                        {EXPERIMENT_STUDIO_SPECS[template.id]?.formula !== undefined ? (
                          <span className={css.formulaTag}>
                            {EXPERIMENT_STUDIO_SPECS[template.id]?.formula}
                          </span>
                        ) : null}
                      </span>
                      <span className={clsx(css.tagColumn, catalogCss.tagColumn)}>
                        {/* The subject is redundant under a subject shelf heading;
                            it earns its place only on a flat cross-subject list. */}
                        {grouped ? null : (
                          <span className={css.domainTag}>
                            {t(`lab.template.group.${template.domain}`)}
                          </span>
                        )}
                        {edition === 'gemini-v2' && template.comingSoon !== true ? (
                          <span className={css.edition3dTag}>3D</span>
                        ) : null}
                        <span className={css.stageTag}>
                          {t(`lab.template.stage.${template.stage}`)}
                        </span>
                        {template.comingSoon === true ? null : (
                          <span className={clsx(css.entryPlay, catalogCss.entryPlay)} aria-hidden="true">
                            <IconPhysicsPlay size={15} />
                          </span>
                        )}
                      </span>
                    </button>
                  ))}
                </div>
              </section>
            ))}
          </div>
        )}

        {mode === 'open' && <LabStudySection t={t}
          {...(practiceQuestion === undefined ? {} : { practiceQuestion })}
          {...(paperApi === undefined ? {} : { paperApi })} />}

        <footer className={clsx(css.footer, css.reveal)} style={revealAt(7)}>
          <span className={css.count}>
            {grouped
              ? `${t('lab.template.picker.allTemplates')} · ${SELECTABLE_TEMPLATE_COUNT}`
              : `${resultCount} / ${SELECTABLE_TEMPLATE_COUNT}`}
          </span>
        </footer>
      </div>
    </div>
  )
}
