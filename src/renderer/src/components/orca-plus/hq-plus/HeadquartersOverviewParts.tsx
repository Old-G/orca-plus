// Custom build (headquarters)
import { useMemo } from 'react'
import { Activity, ChevronRight, CircleDashed, CircleHelp, Clock3, UserX } from 'lucide-react'
import { getIntlLocale, translate } from '@/i18n/i18n'
import { cn } from '@/lib/class-names'
import type { HeadquartersCard } from '../../../../../shared/hq-headquarters'
import {
  OVERVIEW_FILTERS,
  overviewAge,
  overviewAsks,
  overviewProjectName,
  type OverviewAskReason,
  type OverviewCounts,
  type OverviewFilter,
  type OverviewStatus
} from '../../../../../shared/hq-overview'

export const icons = {
  needs: CircleHelp,
  waiting: Clock3,
  going: Activity,
  unled: UserX,
  quiet: CircleDashed
}
export const tones: Record<OverviewStatus, string> = {
  needs: 'text-amber-700 dark:text-amber-300',
  waiting: 'text-blue-700 dark:text-blue-300',
  going: 'text-teal-700 dark:text-teal-300',
  unled: 'text-foreground/70',
  quiet: 'text-muted-foreground'
}
export const fills: Record<OverviewStatus, string> = {
  needs: 'bg-amber-500',
  waiting: 'bg-blue-500',
  going: 'bg-teal-600',
  unled: 'bg-foreground/40',
  quiet: 'bg-foreground/15'
}
export const marks = [
  'bg-teal-500/15 text-teal-800 dark:text-teal-200',
  'bg-sky-500/15 text-sky-800 dark:text-sky-200',
  'bg-indigo-500/15 text-indigo-800 dark:text-indigo-200',
  'bg-violet-500/15 text-violet-800 dark:text-violet-200',
  'bg-rose-500/15 text-rose-800 dark:text-rose-200',
  'bg-orange-500/15 text-orange-800 dark:text-orange-200',
  'bg-lime-500/15 text-lime-800 dark:text-lime-200',
  'bg-slate-500/15 text-slate-800 dark:text-slate-200'
]
export const focus = 'outline-none focus-visible:ring-2 focus-visible:ring-ring'

export function overviewLabel(filter: OverviewFilter): string {
  switch (filter) {
    case 'all':
      return translate('auto.hqPlus.overview.all', 'All')
    case 'needs':
      return translate('auto.hqPlus.overview.needs', 'Needs you')
    case 'waiting':
      return translate('auto.hqPlus.overview.waiting', 'Waiting')
    case 'going':
      return translate('auto.hqPlus.overview.going', 'In progress')
    case 'unled':
      return translate('auto.hqPlus.overview.unled', 'No lead')
    default:
      return translate('auto.hqPlus.overview.quiet', 'Quiet')
  }
}

function reasonLabel(reason: OverviewAskReason): string {
  switch (reason) {
    case 'decision':
      return translate('auto.hqPlus.overview.askDecision', 'Decision needed')
    case 'answer':
      return translate('auto.hqPlus.overview.askAnswer', 'Unread answer')
    case 'changed':
      return translate('auto.hqPlus.overview.askChanged', 'Changed since your decision')
    case 'reported':
      return translate('auto.hqPlus.overview.askReported', 'Result to check')
    default:
      return translate('auto.hqPlus.overview.askChat', 'Chat waits for your reply')
  }
}

export function projectName(name: string) {
  return name || translate('auto.hqPlus.overview.noProject', 'No project')
}

/** Filter chips: every status keeps its sign, words and number; colour only adds to them. */
export function OverviewFilters({
  counts,
  value,
  onChange
}: {
  counts: OverviewCounts
  value: OverviewFilter
  onChange: (filter: OverviewFilter) => void
}) {
  const main: OverviewFilter[] = ['all', 'needs', 'waiting', 'going']
  return (
    <div
      role="group"
      aria-label={translate('auto.hqPlus.overview.filters', 'Filter by status')}
      className="scrollbar-sleek flex gap-1 overflow-x-auto px-3 pb-2"
    >
      {OVERVIEW_FILTERS.filter((id) => main.includes(id) || counts[id] > 0 || id === value).map(
        (id) => {
          const Icon = id === 'all' ? null : icons[id]
          return (
            <button
              key={id}
              type="button"
              aria-pressed={id === value}
              onClick={() => onChange(id)}
              className={cn(
                'flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-xs transition-colors hover:bg-accent',
                focus,
                id === value ? 'border-foreground/30 bg-accent font-medium' : 'border-border'
              )}
            >
              {Icon && <Icon className={cn('size-3.5', tones[id as OverviewStatus])} />}
              {overviewLabel(id)}
              <span className="text-muted-foreground tabular-nums">{counts[id]}</span>
            </button>
          )
        }
      )}
    </div>
  )
}

export function Asks({
  cards,
  current,
  onPick,
  onAll,
  now
}: { current: string | null; onPick: (card: HeadquartersCard) => void; now: number } & {
  cards: HeadquartersCard[]
  onAll: () => void
}) {
  const { asks, total } = useMemo(() => overviewAsks(cards), [cards])
  if (!asks.length) {
    return null
  }
  return (
    <section aria-labelledby="hq-overview-asks" className="mb-4">
      <div className="mb-2 flex items-center gap-2 px-1">
        <h3 id="hq-overview-asks" className="text-xs font-semibold tracking-wide uppercase">
          {translate('auto.hqPlus.overview.asks', 'Needs a decision')}
        </h3>
        {total > asks.length && (
          <button
            type="button"
            onClick={onAll}
            className={cn(
              'ml-auto rounded px-1 text-xs text-muted-foreground hover:text-foreground',
              focus
            )}
          >
            {translate('auto.hqPlus.overview.allAsks', 'All')} {total}
            <ChevronRight className="inline size-3.5" />
          </button>
        )}
      </div>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,16rem),1fr))] gap-2">
        {asks.map(({ card, text, reason, person, at }) => (
          <button
            key={card.workId}
            type="button"
            aria-pressed={current === card.workId}
            data-current={current === card.workId}
            title={text}
            onClick={() => onPick(card)}
            className={cn(
              'flex min-w-0 flex-col gap-1.5 rounded-lg border border-amber-500/35 bg-amber-500/5 p-3 text-left transition-colors hover:bg-amber-500/10',
              focus,
              current === card.workId && 'border-amber-500 bg-amber-500/10'
            )}
          >
            <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <CircleHelp className={cn('size-3.5 shrink-0', tones.needs)} />
              <span className="truncate">
                {[projectName(overviewProjectName(card)), person].filter(Boolean).join(' · ')}
              </span>
              <span className="ml-auto shrink-0 tabular-nums">
                {overviewAge(at, now, getIntlLocale())}
              </span>
            </span>
            <span className="line-clamp-4 text-base leading-snug font-semibold wrap-anywhere">
              {text}
            </span>
            <span className="text-xs text-muted-foreground">{reasonLabel(reason)}</span>
          </button>
        ))}
      </div>
    </section>
  )
}
