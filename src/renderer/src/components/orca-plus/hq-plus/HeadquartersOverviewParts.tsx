// Custom build (headquarters)
import {
  Activity,
  Bell,
  ChevronRight,
  CircleDashed,
  CircleHelp,
  CircleStop,
  Clock3,
  UserX
} from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/class-names'
import { ageLabel } from './headquarters-overview-copy'
import type { HeadquartersCard } from '../../../../../shared/hq-headquarters'
import {
  OVERVIEW_FILTERS,
  type OverviewAsk,
  overviewProjectName,
  type OverviewAskReason,
  type OverviewCounts,
  type OverviewFilter,
  type OverviewProject,
  type OverviewStatus
} from '../../../../../shared/hq-overview'

export const icons = {
  needs: CircleHelp,
  stopped: CircleStop,
  waiting: Clock3,
  going: Activity,
  unled: UserX,
  reminder: Bell,
  quiet: CircleDashed
}
export const tones: Record<OverviewStatus, string> = {
  needs: 'text-amber-800 dark:text-amber-300',
  stopped: 'text-foreground',
  waiting: 'text-blue-700 dark:text-blue-300',
  going: 'text-teal-700 dark:text-teal-300',
  unled: 'text-foreground/70',
  reminder: 'text-foreground/70',
  quiet: 'text-muted-foreground'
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
export const focus = 'focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-teal-600'

export function overviewLabel(filter: OverviewFilter): string {
  switch (filter) {
    case 'all':
      return translate('auto.headquartersOverview.all', 'All')
    case 'needs':
      return translate('auto.headquartersOverview.needs', 'Needs you')
    case 'stopped':
      return translate('auto.headquartersOverview.stopped', 'Chat ended')
    case 'waiting':
      return translate('auto.headquartersOverview.waiting', 'Waiting')
    case 'going':
      return translate('auto.headquartersOverview.going', 'In progress')
    case 'unled':
      return translate('auto.headquartersOverview.unled', 'No lead')
    case 'reminder':
      return translate('auto.headquartersOverview.reminder', 'Reminder')
    default:
      return translate('auto.headquartersOverview.quiet', 'Quiet')
  }
}

function reasonLabel(reason: Exclude<OverviewAskReason, 'decision'>): string {
  switch (reason) {
    case 'answer':
      return translate('auto.headquartersOverview.askAnswer', 'Unread answer')
    case 'changed':
      return translate('auto.headquartersOverview.askChanged', 'Changed since your decision')
    default:
      return translate('auto.headquartersOverview.askChat', 'Chat waits for your reply')
  }
}

export function projectName(name: string) {
  return name || translate('auto.headquartersOverview.noProject', 'No project')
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
      aria-label={translate('auto.headquartersOverview.filters', 'Filter by status')}
      className="scrollbar-sleek flex gap-1.5 overflow-x-auto px-4 pb-3"
    >
      {OVERVIEW_FILTERS.filter((id) => main.includes(id) || counts[id] > 0 || id === value).map(
        (id) => {
          const Icon = id === 'all' ? null : icons[id]
          const active = id === value
          return (
            <button
              key={id}
              type="button"
              aria-pressed={active}
              onClick={() => onChange(id)}
              className={cn('shrink-0 rounded-full', focus)}
            >
              <span
                className={cn(
                  'flex h-8 items-center gap-1.5 rounded-full border px-3 text-sm transition-colors',
                  active
                    ? 'border-transparent bg-teal-800 font-medium text-white dark:bg-teal-300 dark:text-teal-950'
                    : 'border-border hover:bg-accent'
                )}
              >
                {Icon && id !== 'all' && (
                  <Icon aria-hidden="true" className={cn('size-4', !active && tones[id])} />
                )}
                {overviewLabel(id)}
                <span className={cn('tabular-nums', !active && 'text-muted-foreground')}>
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

export function Asks({
  asks,
  total,
  projects,
  current,
  onPick,
  onAll,
  now
}: {
  current: string | null
  onPick: (card: HeadquartersCard, trigger: HTMLButtonElement) => void
  now: number
} & {
  asks: OverviewAsk[]
  total: number
  projects: OverviewProject[]
  onAll: () => void
}) {
  if (!asks.length) {
    return null
  }
  return (
    <section aria-labelledby="hq-overview-asks" className="mb-5">
      <div className="mb-2 flex items-center gap-2 px-1">
        <h3 id="hq-overview-asks" className="text-sm font-semibold">
          {translate('auto.headquartersOverview.asks', 'Needs a decision')}
        </h3>
        {total > asks.length && (
          <button
            type="button"
            onClick={onAll}
            className={cn('ml-auto shrink-0 rounded px-1 hover:bg-accent', focus)}
          >
            <span className="inline-flex items-center gap-1 text-sm font-medium text-teal-800 dark:text-teal-300">
              {translate('auto.headquartersOverview.allAsks', 'All')} {total}
              <ChevronRight aria-hidden="true" className="size-4" />
            </span>
          </button>
        )}
      </div>
      <div
        className={cn(
          'grid gap-2',
          asks.length === 3 ? '@2xl:grid-cols-3' : asks.length === 2 && '@xl:grid-cols-2'
        )}
      >
        {asks.map(({ card, text, reason, at }) => {
          const project = projects.find((item) => item.rows.includes(card))
          // The optional asker is a chat session id. Only waitingOn names a person.
          const person =
            reason === 'answer' ? card.questions.find((q) => q.pending)?.waitingOn : null
          return (
            <button
              key={card.workId}
              type="button"
              aria-pressed={current === card.workId}
              data-current={current === card.workId}
              title={text}
              onClick={(event) => onPick(card, event.currentTarget)}
              className={cn(
                'flex min-w-0 flex-col gap-1.5 rounded-lg border border-amber-500/35 bg-amber-500/5 p-3 text-left transition-colors hover:bg-amber-500/10',
                focus,
                current === card.workId && 'border-amber-500 bg-amber-500/10'
              )}
            >
              <span className="flex w-full min-w-0 items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <CircleHelp aria-hidden="true" className={cn('size-4 shrink-0', tones.needs)} />
                <span className="truncate">{projectName(overviewProjectName(card))}</span>
                {project?.area && (
                  <span className="max-w-[45%] shrink-0 wrap-anywhere">{project.area}</span>
                )}
                <span className="ml-auto shrink-0 tabular-nums">{ageLabel(at, now)}</span>
              </span>
              <span className="text-base leading-snug font-semibold wrap-anywhere">{text}</span>
              {reason !== 'decision' && (
                <span className="mt-auto w-full truncate text-xs text-muted-foreground">
                  {[reasonLabel(reason), person].filter(Boolean).join(' · ')}
                </span>
              )}
            </button>
          )
        })}
      </div>
    </section>
  )
}
