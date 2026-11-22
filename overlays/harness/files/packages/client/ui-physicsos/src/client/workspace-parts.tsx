/**
 * Workspace leaf components.
 *
 * Every part here is driven purely by {@link WorkspaceSnapshot} data, so the same
 * scene tree, inspector, chart and data table serve magnetic, mechanics and any
 * domain registered later. Nothing in this file knows a physics law; it renders
 * whatever the runtime reports and reports interactions back through callbacks.
 */

import { useCallback, useEffect, useState, type CSSProperties } from 'react'
import clsx from 'clsx'
import { IconCheckOutlineMedium, IconChevronDownOutlineMedium } from '@deepseek-ai/dsh-client-ui-primitives'

import { SCENE_TREE_ICONS } from './icons/physics-icons.tsx'
import { MathText } from './physics/MathText.tsx'
import type { ExperimentMeta } from './physics/experiment-summaries.ts'
import { formatTimeAt, timeAriaText } from './physics/time-format.ts'
import { presentDerived, presentVerification, typesetNumber } from './physics/verification-presentation.ts'
import type {
  ChartSeries,
  DataTableView,
  DerivationStepView,
  InspectorSection,
  ObservableKey,
  QuantityParameter,
  SceneTreeNode,
  TimelineEvent,
  VerificationCheckView,
} from './physics/scene-visual-model.ts'
import { GlassSelect } from './GlassSelect.tsx'
import css from './LabWorkspace.module.css'

/* ------------------------------------------------------------- scene tree -- */

export function SceneTreePanel({
  nodes,
  visible,
  selected,
  onSelect,
  onToggle,
  onHover,
}: {
  readonly nodes: readonly SceneTreeNode[]
  readonly visible: Readonly<Partial<Record<ObservableKey, boolean>>>
  readonly selected: string
  readonly onSelect: (id: string) => void
  readonly onToggle: (observable: ObservableKey, next: boolean) => void
  readonly onHover: (id: string | null) => void
}) {
  /* Group rows really fold: the chevron is an affordance, not decoration. The
     collapsed set lives at the root so recursion shares one fold state. */
  const [collapsedIds, setCollapsedIds] = useState<readonly string[]>([])
  const onToggleGroup = useCallback((id: string) => {
    setCollapsedIds(list => (list.includes(id) ? list.filter(item => item !== id) : [...list, id]))
  }, [])
  return (
    <SceneTreeNodes
      nodes={nodes}
      visible={visible}
      selected={selected}
      collapsedIds={collapsedIds}
      onSelect={onSelect}
      onToggle={onToggle}
      onToggleGroup={onToggleGroup}
      onHover={onHover}
    />
  )
}

function SceneTreeNodes({
  nodes,
  visible,
  selected,
  collapsedIds,
  depth = 0,
  onSelect,
  onToggle,
  onToggleGroup,
  onHover,
}: {
  readonly nodes: readonly SceneTreeNode[]
  readonly visible: Readonly<Partial<Record<ObservableKey, boolean>>>
  readonly selected: string
  readonly collapsedIds: readonly string[]
  readonly depth?: number
  readonly onSelect: (id: string) => void
  readonly onToggle: (observable: ObservableKey, next: boolean) => void
  readonly onToggleGroup: (id: string) => void
  readonly onHover: (id: string | null) => void
}) {
  return (
    <ul className={depth === 0 ? css.tree : css.treeChildren}>
      {nodes.map((node) => {
        const Icon = SCENE_TREE_ICONS[node.icon]
        const observable = node.observable
        const on = observable === undefined ? false : visible[observable] === true
        const collapsed = collapsedIds.includes(node.id)
        return (
          <li key={node.id}>
            <div className={css.treeRowWrap}>
              <button
                type="button"
                className={clsx(
                  css.treeRow,
                  node.kind === 'group' && css.treeGroup,
                  collapsed && css.treeCollapsed,
                  node.id === selected && css.treeSelected,
                )}
                aria-current={node.id === selected ? 'true' : undefined}
                aria-pressed={observable === undefined ? undefined : on}
                aria-expanded={node.kind === 'group' ? !collapsed : undefined}
                onClick={() => {
                  onSelect(node.id)
                  if (node.kind === 'group') onToggleGroup(node.id)
                  /* An observable row is a real state change, not a CSS hide: the
                     toggle goes back to the runtime and through the scene. */
                  if (observable !== undefined) onToggle(observable, !on)
                }}
                onMouseEnter={() => { onHover(node.id) }}
                onMouseLeave={() => { onHover(null) }}
                onFocus={() => { onHover(node.id) }}
                onBlur={() => { onHover(null) }}
              >
                <span className={css.treeIcon}>
                  {observable !== undefined ? (
                    <span className={clsx(css.checkbox, on && css.checkboxOn)}>
                      <IconCheckOutlineMedium size={10} />
                    </span>
                  ) : node.kind === 'group' ? (
                    <IconChevronDownOutlineMedium size={12} />
                  ) : (
                    <Icon size={13} />
                  )}
                </span>
                <span className={css.treeLabel}>{node.label}</span>
                {node.secondary === undefined ? null : (
                  <span className={css.treeValue}>{node.secondary}</span>
                )}
              </button>
            </div>
            {node.children === undefined || collapsed ? null : (
              <SceneTreeNodes
                nodes={node.children}
                visible={visible}
                selected={selected}
                collapsedIds={collapsedIds}
                depth={depth + 1}
                onSelect={onSelect}
                onToggle={onToggle}
                onToggleGroup={onToggleGroup}
                onHover={onHover}
              />
            )}
          </li>
        )
      })}
    </ul>
  )
}

/* -------------------------------------------------------------- inspector -- */

/**
 * Editable quantity row.
 *
 * Commits on blur and on Enter, reverts on Escape, and shows an invalid state
 * without dispatching — a half-typed number must never reach the scene, because
 * every commit is a real scene command that bumps the revision.
 */
export function QuantityField({
  parameter,
  onCommit,
  onFocusChange,
}: {
  readonly parameter: QuantityParameter
  readonly onCommit: (value: number) => void
  readonly onFocusChange: (highlight: string | undefined) => void
}) {
  const [draft, setDraft] = useState(() => formatValue(parameter.value))
  const [dirty, setDirty] = useState(false)
  useEffect(() => {
    if (!dirty) setDraft(formatValue(parameter.value))
  }, [dirty, parameter.value])

  const parsed = Number(draft)
  const outOfRange =
    (parameter.min !== undefined && parsed < parameter.min) ||
    (parameter.max !== undefined && parsed > parameter.max)
  const invalid = draft.trim().length === 0 || !Number.isFinite(parsed) || outOfRange

  const commit = () => {
    setDirty(false)
    if (invalid) {
      setDraft(formatValue(parameter.value))
      return
    }
    if (parsed !== parameter.value) onCommit(parsed)
  }

  return (
    <label className={css.field}>
      <span className={css.fieldLabel}>
        <span>{parameter.label}</span>
        <span className={css.fieldSymbol}>
          <MathText expression={parameter.symbol} />
        </span>
      </span>
      <span className={clsx(css.quantity, invalid && css.quantityInvalid)}>
        <input
          className={css.quantityInput}
          value={draft}
          inputMode={parameter.id.startsWith('force-angle:') ? 'text' : 'decimal'}
          aria-invalid={invalid}
          aria-label={parameter.label}
          onChange={(event) => {
            setDirty(true)
            setDraft(event.target.value)
          }}
          onFocus={() => { onFocusChange(parameter.highlights) }}
          onBlur={() => {
            onFocusChange(undefined)
            commit()
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              commit()
            }
            if (event.key === 'Escape') {
              event.stopPropagation()
              setDirty(false)
              setDraft(formatValue(parameter.value))
            }
          }}
        />
        {parameter.unit.length === 0 ? null : (
          <span className={css.quantityUnit}>{parameter.unit}</span>
        )}
      </span>
    </label>
  )
}

/** The editable rows of one section: quantity fields plus enumerated choices. */
const SectionFields = ({
  section,
  onEdit,
  onChoice,
  onHighlight,
}: {
  readonly section: InspectorSection
  readonly onEdit: (id: string, value: number) => void
  readonly onChoice: (id: string, value: string) => void
  readonly onHighlight: (highlight: string | undefined) => void
}) => (
  <>
    {section.parameters?.map(parameter => (
      <QuantityField
        key={parameter.id}
        parameter={parameter}
        onCommit={(value) => { onEdit(parameter.id, value) }}
        onFocusChange={onHighlight}
      />
    ))}
    {section.choices?.map(choice => (
      <div key={choice.id} className={css.field}>
        <span className={css.fieldLabel}>{choice.label}</span>
        <GlassSelect
          className={css.select}
          value={choice.value}
          ariaLabel={choice.label}
          options={choice.options.map(option => ({ value: option.value, label: option.label }))}
          onChange={(next) => { onChoice(choice.id, next) }}
        />
      </div>
    ))}
  </>
)

/** The engine-computed readings of one section. */
const SectionDerived = ({
  section,
  onHighlight,
}: {
  readonly section: InspectorSection
  readonly onHighlight: (highlight: string | undefined) => void
}) => (
  <>
    {presentDerived(section.derived ?? []).map(item => (
      <div
        key={item.id}
        className={css.derived}
        onMouseEnter={() => { onHighlight(item.highlights) }}
        onMouseLeave={() => { onHighlight(undefined) }}
      >
        <span className={css.derivedName}>
          {item.label} <MathText expression={item.symbol} />
        </span>
        <span className={css.derivedReading}>
          <span>
            <span className={css.derivedValue}>{typesetNumber(item.value)}</span>{' '}
            <span className={css.derivedUnit}>{item.unit}</span>
          </span>
          {item.components === undefined ? null : (
            <span className={css.derivedComponents}>{typesetNumber(item.components)}</span>
          )}
        </span>
      </div>
    ))}
  </>
)

/* Inspector tabs: the prototype's right column splits the inspector into
   属性 (editable parameters + choices), 读数 (engine-computed values) and
   校验 (verification checks) instead of one undifferentiated column — a
   student editing a plate gap never has to scroll past the readings to find
   the input. */
export type InspectorTabId = 'properties' | 'readings' | 'checks'

export function InspectorTabs({
  sections,
  checks,
  note,
  emptyLabel,
  label,
  labels,
  onEdit,
  onChoice,
  onHighlight,
}: {
  readonly sections: readonly InspectorSection[]
  readonly checks: readonly VerificationCheckView[]
  readonly note: string
  readonly emptyLabel: string
  readonly label: string
  readonly labels: { readonly properties: string; readonly readings: string; readonly checks: string }
  readonly onEdit: (id: string, value: number) => void
  readonly onChoice: (id: string, value: string) => void
  readonly onHighlight: (highlight: string | undefined) => void
}) {
  const [tab, setTab] = useState<InspectorTabId>('properties')
  const tabs: readonly (readonly [InspectorTabId, string])[] = [
    ['properties', labels.properties],
    ['readings', labels.readings],
    ['checks', labels.checks],
  ]
  return (
    <>
      <div className={css.inspectorTabBar} role="tablist" aria-label={label}>
        {tabs.map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            className={clsx(css.inspectorTab, tab === id && css.inspectorTabActive)}
            onClick={() => { setTab(id) }}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === 'properties' ? (
        <div role="tabpanel">
          {sections.map((section) => {
            const fields = (section.parameters?.length ?? 0) + (section.choices?.length ?? 0)
            /* Skip sections with nothing to show at all; a readings-only
               section (e.g. 派生量) still earns its title — its rows tick live
               while the scene runs, which is the feedback the bench needs. */
            if (fields === 0 && (section.derived?.length ?? 0) === 0) return null
            return (
              <div key={section.id}>
                <p className={css.sectionLabel}>{section.title}</p>
                <SectionFields
                  section={section}
                  onEdit={onEdit}
                  onChoice={onChoice}
                  onHighlight={onHighlight}
                />
                <SectionDerived section={section} onHighlight={onHighlight} />
              </div>
            )
          })}
        </div>
      ) : null}
      {tab === 'readings' ? (
        <div role="tabpanel">
          {sections.map(section => (
            <div key={section.id}>
              {(section.derived?.length ?? 0) === 0 ? null : (
                <p className={css.sectionLabel}>{section.title}</p>
              )}
              <SectionDerived section={section} onHighlight={onHighlight} />
            </div>
          ))}
          <p className={css.readonlyNote}>{note}</p>
        </div>
      ) : null}
      {tab === 'checks' ? (
        <div role="tabpanel">
          <VerificationList checks={checks} emptyLabel={emptyLabel} />
        </div>
      ) : null}
    </>
  )
}

/* ------------------------------------------------------------ verification -- */

/** Verification list. Students see named physical checks, never raw JSON. */
export function VerificationList({
  checks,
  emptyLabel,
}: {
  readonly checks: readonly VerificationCheckView[]
  readonly emptyLabel: string
}) {
  if (checks.length === 0) return <p className={css.dataStub}>{emptyLabel}</p>
  /* Physical laws one per row; the structural preconditions (schema, ids,
     dimensions) fold into a single count so the panel reads as physics, not
     as a validator log. Failed structural checks are the only ones that
     still list themselves — a student must see what broke. */
  const { laws, structure } = presentVerification(checks)
  const structureStatus: VerificationCheckView['status'] =
    structure.failed.length === 0 ? 'passed' : 'failed'
  return (
    <ul className={css.verificationList}>
      {laws.map((check, index) => (
        <li
          key={check.id}
          className={css.verificationItem}
          data-status={check.status}
          style={{ '--physics-row-index': String(Math.min(index, 8)) } as CSSProperties}
        >
          <span className={clsx(css.verificationMark, css[`verification_${check.status}`])}>
            <IconCheckOutlineMedium size={11} />
          </span>
          <span className={css.verificationLabel}>{check.label}</span>
          <span className={css.verificationStatus}>
            {check.status === 'passed' ? '通过' : check.status === 'warning' ? '警告' : '未通过'}
          </span>
        </li>
      ))}
      {structure.total === 0 ? null : (
        <li
          key="scene-structure-summary"
          className={clsx(css.verificationItem, css.verificationStructure)}
          data-status={structureStatus}
          data-physicsos-structure-checks={structure.total}
          style={{ '--physics-row-index': String(Math.min(laws.length, 8)) } as CSSProperties}
        >
          <span className={clsx(css.verificationMark, css[`verification_${structureStatus}`])}>
            <IconCheckOutlineMedium size={11} />
          </span>
          <span className={css.verificationLabel}>
            场景结构
            <span className={css.verificationCount}>{structure.passed}/{structure.total}</span>
          </span>
          <span className={css.verificationStatus}>{structureStatus === 'passed' ? '通过' : '未通过'}</span>
        </li>
      )}
      {structure.failed.map(check => (
        <li key={check.id} className={clsx(css.verificationItem, css.verificationStructureDetail)} data-status={check.status}>
          <span className={clsx(css.verificationMark, css[`verification_${check.status}`])}>
            <IconCheckOutlineMedium size={11} />
          </span>
          <span className={css.verificationLabel}>{check.label}</span>
          <span className={css.verificationStatus}>未通过</span>
        </li>
      ))}
    </ul>
  )
}

/* ------------------------------------------------------------------ charts -- */

/**
 * Single series plot with named axes and a time cursor.
 *
 * Deliberately not a decorative sparkline: axis captions, a zero line when the
 * data crosses it, and a cursor synchronised to the scene clock are what make the
 * curve readable as physics. Hovering reports a time back so the canvas and the
 * chart share one cursor.
 */
export function Chart({
  series,
  time,
  total,
  onHoverTime,
  width = 232,
  height = 96,
  zeroBased = false,
}: {
  readonly series: ChartSeries
  readonly time: number
  readonly total: number
  readonly onHoverTime?: (time: number | null) => void
  readonly width?: number
  readonly height?: number
  readonly zeroBased?: boolean
}) {
  const [hoverTime, setHoverTime] = useState<number | null>(null)
  const pad = { left: 34, right: 10, top: 20, bottom: 20 }
  const plotW = width - pad.left - pad.right
  const plotH = height - pad.top - pad.bottom
  const values = series.points.map(point => point.value)
  const finite = values.filter(value => Number.isFinite(value))
  const rawMin = finite.length === 0 ? 0 : Math.min(...finite)
  const rawMax = finite.length === 0 ? 1 : Math.max(...finite)
  /* Keep numerical roundoff in a constant quantity from looking like an
     oscillation. This only widens the display domain; samples stay unchanged. */
  const magnitude = Math.max(Math.abs(rawMin), Math.abs(rawMax))
  const variation = rawMax - rawMin
  const span = variation <= magnitude * 1e-9 ? magnitude || 1 : variation
  const min = zeroBased && rawMin >= 0 ? 0 : rawMin - span * 0.12
  const max = zeroBased && rawMin >= 0 ? Math.max(rawMax * 1.1, 1) : rawMax + span * 0.12
  const tEnd = series.points.at(-1)?.t ?? 1
  const tSpan = tEnd || 1
  const px = (t: number) => pad.left + (t / tSpan) * plotW
  const py = (value: number) => pad.top + plotH - ((value - min) / (max - min)) * plotH
  const path = series.points
    .filter(point => Number.isFinite(point.value))
    .map((point, index) => `${index === 0 ? 'M' : 'L'}${px(point.t).toFixed(1)} ${py(point.value).toFixed(1)}`)
    .join(' ')
  const cursorX = px(Math.min(Math.max(hoverTime ?? time, 0), tSpan))
  const hoverPoint = hoverTime === null ? undefined : series.points.filter(point => Number.isFinite(point.value))
    .reduce<ChartSeries['points'][number] | undefined>((nearest, point) => nearest === undefined || Math.abs(point.t - hoverTime) < Math.abs(nearest.t - hoverTime) ? point : nearest, undefined)
  const tooltipText = hoverPoint === undefined ? '' : `${formatValue(hoverPoint.value)} · ${series.yLabel}`
  const tooltipWidth = Math.min(width - pad.left - pad.right, Math.max(64, tooltipText.length * 6 + 16))
  const tooltipX = Math.min(Math.max(pad.left, cursorX - tooltipWidth / 2), width - pad.right - tooltipWidth)
  const showZero = min < 0 && max > 0

  return (
    <svg
      className={css.chart}
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={`${series.title}（${series.xLabel} / ${series.yLabel}）`}
      onMouseMove={(event) => {
        const box = event.currentTarget.getBoundingClientRect()
        if (box.width <= 0) return
        const viewX = ((event.clientX - box.left) / box.width) * width
        const next = viewX < pad.left || viewX > width - pad.right ? null : ((viewX - pad.left) / plotW) * tSpan
        setHoverTime(next)
        onHoverTime?.(next)
      }}
      onMouseLeave={() => { setHoverTime(null); onHoverTime?.(null) }}
    >
      <line className={css.chartAxis} x1={pad.left} y1={pad.top} x2={pad.left} y2={pad.top + plotH} />
      <line
        className={css.chartAxis}
        x1={pad.left}
        y1={pad.top + plotH}
        x2={pad.left + plotW}
        y2={pad.top + plotH}
      />
      {showZero ? (
        <line
          className={css.chartZero}
          x1={pad.left}
          y1={py(0)}
          x2={pad.left + plotW}
          y2={py(0)}
        />
      ) : null}
      <text className={css.chartTick} x={pad.left - 4} y={pad.top + 5} textAnchor="end">
        {formatTick(max)}
      </text>
      <text className={css.chartTick} x={pad.left - 4} y={pad.top + plotH} textAnchor="end">
        {formatTick(min)}
      </text>
      <text className={css.chartAxisLabel} x={pad.left + plotW} y={height - 5} textAnchor="end">
        {series.xLabel}
      </text>
      {/* The vertical caption sits in its own band above the plot: sharing the
          baseline with the max tick value made the two overlap at this size. */}
      <text className={css.chartAxisLabel} x={2} y={10}>
        {series.yLabel}
      </text>
      <path className={clsx(css.chartLine, css[`chartRole_${series.role}`])} d={path} />
      {hoverPoint === undefined ? null : <g aria-hidden="true">
        <circle className={css.chartHoverPoint} cx={px(hoverPoint.t)} cy={py(hoverPoint.value)} r={3} />
        <rect className={css.chartTooltip} x={tooltipX} y={pad.top} width={tooltipWidth} height={20} rx={5} />
        <text className={css.chartTooltipText} x={tooltipX + 8} y={pad.top + 13}>{tooltipText}</text>
      </g>}
      {total > 0 || hoverTime !== null ? (
        <line className={css.chartCursor} x1={cursorX} y1={pad.top} x2={cursorX} y2={pad.top + plotH} />
      ) : null}
    </svg>
  )
}

const formatTick = (value: number): string => {
  if (!Number.isFinite(value)) return '—'
  const absolute = Math.abs(value)
  if (absolute !== 0 && (absolute < 0.01 || absolute >= 1e4)) return value.toExponential(1)
  return absolute >= 100 ? value.toFixed(0) : value.toFixed(1)
}

const formatValue = (value: number): string => {
  if (!Number.isFinite(value)) return ''
  const absolute = Math.abs(value)
  if (absolute !== 0 && (absolute < 1e-3 || absolute >= 1e4)) return value.toExponential(2)
  return String(Number(value.toFixed(4)))
}

/* -------------------------------------------------------------- data panel -- */

export type DataTab = 'data' | 'charts' | 'derivation' | 'events' | 'summary'

/** Bottom panel: sampled table, charts, derivation steps, timeline events. */
export function DataPanelBody({
  tab,
  table,
  charts,
  derivation,
  events,
  clock,
  emptyLabel,
  experimentMeta,
  summaryLabels,
  onHoverTime,
  onSeek,
}: {
  readonly tab: DataTab
  readonly table: DataTableView
  readonly charts: readonly ChartSeries[]
  readonly derivation: readonly DerivationStepView[]
  readonly events: readonly TimelineEvent[]
  readonly clock: { readonly time: number; readonly total: number }
  readonly emptyLabel: string
  readonly experimentMeta?: ExperimentMeta | undefined
  readonly summaryLabels?: {
    readonly coreModel: string
    readonly parameters: string
    readonly feedback: string
    readonly errors: string
    readonly textbook: string
  } | undefined
  readonly onHoverTime?: (time: number | null) => void
  readonly onSeek?: (time: number) => void
}) {
  if (tab === 'summary') {
    if (experimentMeta === undefined || summaryLabels === undefined) {
      return <p className={css.dataStub}>{emptyLabel}</p>
    }
    const { summary, textbook } = experimentMeta
    return (
      <div className={css.summaryGrid}>
        <article className={css.summaryCard}>
          <h4 className={css.summaryHeading}>{summaryLabels.coreModel}</h4>
          <p className={css.summaryCore}>{summary.coreModel}</p>
        </article>
        <article className={css.summaryCard}>
          <h4 className={css.summaryHeading}>{summaryLabels.parameters}</h4>
          <ul className={css.summaryList}>
            {summary.parameters.map(item => <li key={item}>{item}</li>)}
          </ul>
        </article>
        <article className={css.summaryCard}>
          <h4 className={css.summaryHeading}>{summaryLabels.feedback}</h4>
          <ul className={css.summaryList}>
            {summary.feedback.map(item => <li key={item}>{item}</li>)}
          </ul>
        </article>
        <article className={css.summaryCard}>
          <h4 className={css.summaryHeading}>{summaryLabels.errors}</h4>
          <ul className={css.summaryList}>
            {summary.errors.map(item => <li key={item}>{item}</li>)}
          </ul>
        </article>
        {textbook === undefined || textbook.length === 0 ? null : (
          <p className={css.summaryTextbook}>
            {summaryLabels.textbook}：
            {textbook
              .map(entry => `${entry.edition} · ${entry.volume} · ${entry.chapter}`)
              .join('；')}
          </p>
        )}
      </div>
    )
  }

  if (tab === 'charts') {
    if (charts.length === 0) return <p className={css.dataStub}>{emptyLabel}</p>
    return (
      <div className={css.chartRow}>
        {charts.map(series => (
          <article key={series.id} className={css.chartCard}>
            <p className={css.chartTitle}>
              <MathText expression={series.title} />
            </p>
            <Chart
              series={series}
              time={clock.time}
              total={clock.total}
              {...onHoverTime === undefined ? {} : { onHoverTime }}
            />
          </article>
        ))}
      </div>
    )
  }

  if (tab === 'data') {
    if (table.rows.length === 0) return <p className={css.dataStub}>{emptyLabel}</p>
    /* Rows are uniform time samples, so the row nearest the playhead is the
       one the canvas is showing right now — highlight it like the chart cursor
       does. */
    const activeRow =
      clock.total > 0 && table.rows.length > 1
        ? Math.round((clock.time / clock.total) * (table.rows.length - 1))
        : -1
    return (
      <table className={css.dataTable}>
        <thead>
          <tr>{table.columns.map(column => <th key={column}>{column}</th>)}</tr>
        </thead>
        <tbody>
          {table.rows.map((row, index) => (
            <tr
              key={row.step}
              className={index === activeRow ? css.dataRowCurrent : undefined}
            >
              {row.values.map((value, cellIndex) => (
                <td key={`${row.step}-${table.columns[cellIndex] ?? cellIndex}`}>{value}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    )
  }

  if (tab === 'derivation') {
    if (derivation.length === 0) return <p className={css.dataStub}>{emptyLabel}</p>
    return (
      <ol className={css.derivationList}>
        {derivation.map((step, index) => (
          <li key={step.id} className={css.derivationStep}>
            <span className={css.derivationIndex}>{String(index + 1).padStart(2, '0')}</span>
            <div className={css.derivationBody}>
              <strong className={css.derivationTitle}>{step.title}</strong>
              <span className={css.derivationFormula}>
                <MathText expression={step.expression} />
              </span>
              {step.detail === undefined ? null : (
                <span className={css.derivationDetail}>{step.detail}</span>
              )}
              {step.result === undefined ? null : (
                <output className={css.derivationResult}>
                  <MathText expression={step.result.symbol} /> = {step.result.value} {step.result.unit}
                </output>
              )}
            </div>
          </li>
        ))}
      </ol>
    )
  }

  if (events.length === 0) return <p className={css.dataStub}>{emptyLabel}</p>
  return (
    <ul className={css.eventList}>
      {events.map(event => (
        <li key={event.id}>
          <button
            type="button"
            className={css.eventRow}
            onClick={onSeek === undefined ? undefined : () => { onSeek(event.time) }}
          >
            <span className={clsx(css.eventMark, css[`eventMark_${event.kind}`])} aria-hidden="true" />
            <span className={css.eventLabel}>{event.label}</span>
            <span className={css.eventTime}>{formatTimeAt(event.time, clock.total)}</span>
          </button>
        </li>
      ))}
    </ul>
  )
}

/* ------------------------------------------------------- timeline markers -- */

/**
 * Event markers over the scrubber.
 *
 * Physically meaningful instants (launch, apex, impact) are the times a student
 * actually wants to inspect, so each marker seeks the clock exactly there rather
 * than requiring a pixel-accurate drag.
 */
export function TimelineMarkers({
  events,
  total,
  onSeek,
}: {
  readonly events: readonly TimelineEvent[]
  readonly total: number
  readonly onSeek: (time: number) => void
}) {
  if (total <= 0 || events.length === 0) return null
  return (
    <div className={css.markerLayer} aria-hidden={false}>
      {events.map(event => (
        <button
          key={event.id}
          type="button"
          className={clsx(css.marker, css[`eventMark_${event.kind}`])}
          style={{ left: `${Math.min(100, Math.max(0, (event.time / total) * 100))}%` }}
          title={`${event.label} · ${formatTimeAt(event.time, total)}`}
          aria-label={`${event.label} ${timeAriaText(event.time, total)}`}
          onClick={() => { onSeek(event.time) }}
        />
      ))}
    </div>
  )
}

