// Custom build (hq-plus-views): the Headquarters overview's status signs and its filter chips, as plain
// markup in Tailwind classes. The Mac and the phone page draw this same file; the phone's build makes the
// CSS from the words written here (hq-plus-styles-plugin.mjs), so a class is always written whole.
import type { ComponentType, JSX } from 'react'
import type { HeadquartersSection } from '../hq-headquarters'
import {
  OVERVIEW_FILTERS,
  type OverviewCounts,
  type OverviewFilter,
  type OverviewStatus
} from '../hq-overview'
import type { HeadquartersWords } from './headquarters-copy'
import { hqPlusClasses } from './hq-plus-look'

export type HeadquartersIcon = ComponentType<{ className?: string; 'aria-hidden'?: 'true' }>

/** Every sign the overview draws; each side brings its own icon set. */
export type HeadquartersIcons = Record<
  OverviewStatus | HeadquartersSection | 'done' | 'overview' | 'opened' | 'folded' | 'clear',
  HeadquartersIcon
>

export const headquartersTones: Record<OverviewStatus, string> = {
  needs: 'text-amber-800 dark:text-amber-300',
  stopped: 'text-foreground',
  waiting: 'text-blue-700 dark:text-blue-300',
  going: 'text-teal-700 dark:text-teal-300',
  unled: 'text-foreground/70',
  reminder: 'text-foreground/70',
  quiet: 'text-muted-foreground'
}
export const headquartersFocus =
  'focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-teal-600'

const ALWAYS: readonly OverviewFilter[] = ['all', 'needs', 'waiting', 'going']

/** Filter chips: every status keeps its sign, words and number; colour only adds to them. */
export function HeadquartersFilters({
  words,
  icons,
  counts,
  value,
  onChange
}: {
  words: HeadquartersWords
  icons: HeadquartersIcons
  counts: OverviewCounts
  value: OverviewFilter
  onChange: (filter: OverviewFilter) => void
}): JSX.Element {
  return (
    <div
      role="group"
      aria-label={words.filters}
      className="scrollbar-sleek flex gap-1.5 overflow-x-auto px-4 pb-3"
    >
      {OVERVIEW_FILTERS.filter((id) => ALWAYS.includes(id) || counts[id] > 0 || id === value).map(
        (id) => {
          const Icon = id === 'all' ? null : icons[id]
          const active = id === value
          return (
            <button
              key={id}
              type="button"
              aria-pressed={active}
              onClick={() => onChange(id)}
              className={hqPlusClasses('shrink-0 rounded-full', headquartersFocus)}
            >
              <span
                className={hqPlusClasses(
                  'flex h-8 items-center gap-1.5 rounded-full border px-3 text-sm transition-colors',
                  active
                    ? 'border-transparent bg-teal-800 font-medium text-white dark:bg-teal-300 dark:text-teal-950'
                    : 'border-border hover:bg-accent'
                )}
              >
                {Icon && id !== 'all' && (
                  <Icon
                    aria-hidden="true"
                    className={hqPlusClasses('size-4', !active && headquartersTones[id])}
                  />
                )}
                {words.statuses[id]}
                <span className={hqPlusClasses('tabular-nums', !active && 'text-muted-foreground')}>
                  {counts[id]}
                </span>
              </span>
            </button>
          )
        }
      )}
    </div>
  )
}
