import clsx from 'clsx'
import {
  EXPERIMENT_EDITIONS,
  useExperimentEdition,
  type ExperimentEdition,
} from './experiment-edition.ts'
import css from './EditionSwitcher.module.css'

export interface EditionSwitcherProps {
  /** Compact fits cleanly inside workspace toolbars; standard fits inside ExperimentPicker. */
  readonly variant?: 'compact' | 'standard'
  readonly className?: string
  readonly onChange?: (edition: ExperimentEdition) => void
}

const ORDER: readonly ExperimentEdition[] = ['gpt-v1', 'gemini-v2']

export function EditionSwitcher({
  variant = 'compact',
  className,
  onChange,
}: EditionSwitcherProps) {
  const [edition, setEdition] = useExperimentEdition()

  const handleSelect = (next: ExperimentEdition) => {
    setEdition(next)
    onChange?.(next)
  }

  return (
    <div
      className={clsx(css.switcher, variant === 'standard' ? css.standard : css.compact, className)}
      role="tablist"
      aria-label="实验版本切换"
      data-experiment-edition={edition}
    >
      {ORDER.map((id) => {
        const meta = EXPERIMENT_EDITIONS[id]
        const active = edition === id
        return (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={active}
            className={clsx(css.tab, active && css.tabActive, id === 'gemini-v2' && css.tabGemini)}
            data-edition-option={id}
            onClick={() => {
              handleSelect(id)
            }}
            title={`${meta.title} — ${meta.tagline}`}
          >
            <span className={clsx(css.dot, id === 'gemini-v2' ? css.dotGemini : css.dotGpt)} aria-hidden="true" />
            <span className={css.label}>
              {variant === 'compact' ? meta.shortLabel : meta.title}
            </span>
          </button>
        )
      })}
    </div>
  )
}
