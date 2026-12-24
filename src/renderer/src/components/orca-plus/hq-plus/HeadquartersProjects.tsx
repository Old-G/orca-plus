// Custom build (headquarters)
import { useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, CircleCheck } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { useNow } from '@/lib/window-activity/use-now'
import { ageLabel, quietLabel, stoppedLabel, summaryLine } from './headquarters-overview-copy'
import { cn } from '@/lib/class-names'
import type { HeadquartersCard, HeadquartersSection } from '../../../../../shared/hq-headquarters'
import {
  OVERVIEW_STATUSES,
  overviewAsks,
  overviewHue,
  overviewInitials,
  overviewProgress,
  overviewProjects,
  overviewStatus,
  overviewWaitingOn,
  type OverviewAsk,
  type OverviewProject
} from '../../../../../shared/hq-overview'
import {
  headquartersFocus as focus,
  headquartersTones as tones
} from '../../../../../shared/hq-plus-views/HeadquartersFilters'
import { Asks, icons, marks, overviewLabel, projectName } from './HeadquartersOverviewParts'
import { hqPlusWorkTopic } from './hq-plus-work-view'

type Props = {
  current: string | null
  section: HeadquartersSection
  drafts: ReadonlyMap<string, string>
  onPick: (card: HeadquartersCard, trigger: HTMLButtonElement) => void
  updateTime: (at: number) => string
}
type Timed = Props & { now: number; visibleAsks: OverviewAsk[] }

function WorkRow({
  card,
  current,
  section,
  drafts,
  onPick,
  updateTime,
  open,
  visibleAsks,
  now
}: Timed & {
  card: HeadquartersCard
  open: boolean
}) {
  const selected = current === card.workId
  const status = overviewStatus(card)
  const Icon = status === 'quiet' && card.state === 'done' ? CircleCheck : icons[status]
  const who = overviewWaitingOn(card)
  const label =
    status === 'stopped' && card.stopped
      ? stoppedLabel(card.stopped)
      : status === 'quiet'
        ? quietLabel(card)
        : status === 'waiting' && who
          ? `${translate('auto.headquartersOverview.waitingOn', 'Waiting on')} ${who}`
          : overviewLabel(status)
  const title =
    section === 'Goals'
      ? card.goal
      : card.origin === 'Chat'
        ? hqPlusWorkTopic(card.title)
        : card.title
  const agent = section === 'Agents' ? card.address || card.lead : null
  const summary = summaryLine(card, title)
  const line = visibleAsks.some((ask) => ask.card === card && ask.text === summary) ? '' : summary
  const progress = overviewProgress(card)
  return (
    <button
      type="button"
      aria-pressed={selected}
      data-current={selected}
      onClick={(event) => onPick(card, event.currentTarget)}
      className={cn(
        'flex w-full min-w-0 items-start gap-2 rounded-md p-2 text-left transition-colors hover:bg-accent @sm:pl-12',
        focus,
        selected && 'bg-teal-500/10 ring-1 ring-teal-700/35 ring-inset dark:ring-teal-300/40'
      )}
    >
      <Icon aria-hidden="true" className={cn('mt-0.5 size-4 shrink-0', tones[status])} />
      <span className="min-w-0 flex-1">
        <span
          className={cn(
            'text-sm font-medium wrap-anywhere',
            open ? 'block' : 'line-clamp-2 @md:line-clamp-1'
          )}
        >
          {title}
        </span>
        {agent && agent !== title && (
          <span className="mt-0.5 block font-mono text-xs wrap-anywhere text-muted-foreground">
            {agent}
          </span>
        )}
        <span className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
          <span className={cn('max-w-full truncate font-medium', tones[status])}>{label}</span>
          {card.lead && drafts.has(card.lead) && (
            <span className="shrink-0">
              · {translate('auto.headquartersOverview.draft', 'Draft')}
            </span>
          )}
          {line && <span className="min-w-0 flex-1 truncate">· {line}</span>}
        </span>
      </span>
      <span className="flex shrink-0 flex-col items-end gap-1 text-xs text-muted-foreground tabular-nums">
        <span title={updateTime(card.at)}>{ageLabel(card.at, now)}</span>
        {progress && (
          <span
            className="flex items-center gap-1"
            role="img"
            aria-label={translate(
              'auto.headquartersOverview.progress',
              '{{finished}} of {{total}} steps closed',
              progress
            )}
          >
            <span
              aria-hidden="true"
              className="hidden h-1 w-8 overflow-hidden rounded-full bg-foreground/10 @sm:block"
            >
              <span
                className="block h-full bg-teal-600"
                style={{ width: `${(progress.finished / progress.total) * 100}%` }}
              />
            </span>
            <span aria-hidden="true">
              {progress.finished}/{progress.total}
            </span>
          </span>
        )}
      </span>
    </button>
  )
}

function Project({
  project,
  open,
  onToggle,
  ...props
}: Timed & {
  project: OverviewProject
  open: boolean
  onToggle: () => void
}) {
  const { rows, counts } = project
  const picked = rows.find((card) => card.workId === props.current)
  const shown = open ? rows : picked && picked !== rows[0] ? [rows[0], picked] : [rows[0]]
  const name = projectName(project.name)
  const present = OVERVIEW_STATUSES.filter((id) => counts[id] > 0)
  const legend = present.map((id) => `${overviewLabel(id)} ${counts[id]}`).join(', ')
  const highlights = present.filter((id) => id === 'needs' || id === 'stopped' || id === 'waiting')
  return (
    <section className="@container min-w-0 border-b py-2 last:border-b-0">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        title={legend}
        className={cn(
          'group flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-accent',
          open && '@max-xs:grid @max-xs:grid-cols-[auto_minmax(0,1fr)]',
          focus
        )}
      >
        <span
          aria-hidden="true"
          className={cn(
            'flex size-8 shrink-0 items-center justify-center rounded-md text-xs font-semibold',
            marks[overviewHue(project.key, marks.length)]
          )}
        >
          {overviewInitials(name)}
        </span>
        <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
          <span className={cn('text-sm font-semibold', open ? 'wrap-anywhere' : 'truncate')}>
            {name}
          </span>
          {project.area && (
            <span
              className={cn('text-xs text-muted-foreground', open ? 'wrap-anywhere' : 'truncate')}
            >
              {project.area}
            </span>
          )}
        </span>
        <span role="img" aria-label={legend} className="flex shrink-0 items-center gap-2">
          {highlights.map((id) => {
            const Icon = icons[id]
            return (
              <span
                key={id}
                className={cn(
                  'hidden items-center gap-1 text-sm font-medium tabular-nums @sm:flex',
                  tones[id]
                )}
              >
                <Icon aria-hidden="true" className="size-4" />
                {counts[id]}
              </span>
            )
          })}
        </span>
        <span className="col-start-2 flex w-fit shrink-0 items-center gap-1 rounded-md bg-muted px-2 py-1 text-xs font-medium tabular-nums group-hover:bg-background">
          {translate('auto.headquartersOverview.total', '{{n}} total', { n: rows.length })}
          {open ? (
            <ChevronDown aria-hidden="true" className="size-4" />
          ) : (
            <ChevronRight aria-hidden="true" className="size-4" />
          )}
        </span>
      </button>
      {shown.map((card) => (
        <WorkRow key={card.workId} card={card} open={open} {...props} />
      ))}
    </section>
  )
}

export function HeadquartersProjects({
  cards,
  asks,
  onAllAsks,
  ...props
}: Props & {
  cards: HeadquartersCard[]
  /** The unfiltered works of the section, when the decision zone is shown. */
  asks: HeadquartersCard[] | null
  onAllAsks: () => void
}) {
  const projects = useMemo(
    () => overviewProjects(cards, props.section === 'Projects'),
    [cards, props.section]
  )
  // Open projects are kept by key, so a filter, a search or fresh data never folds them.
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  const now = useNow(60_000, cards.length > 0)
  const decisions = useMemo(() => overviewAsks(asks ?? []), [asks])
  const half = Math.ceil(projects.length / 2)
  const column = (items: OverviewProject[]) => (
    <div className="min-w-0">
      {items.map((project) => (
        <Project
          key={project.key}
          project={project}
          open={open.has(project.key)}
          onToggle={() => {
            const next = new Set(open)
            if (!next.delete(project.key)) {
              next.add(project.key)
            }
            setOpen(next)
          }}
          {...props}
          visibleAsks={decisions.asks}
          now={now}
        />
      ))}
    </div>
  )
  return (
    <div className="@container">
      {asks && (
        <Asks
          asks={decisions.asks}
          total={decisions.total}
          projects={projects}
          current={props.current}
          onPick={props.onPick}
          onAll={() => {
            const needed = projects
              .filter((project) => project.counts.needs > 0)
              .map((project) => project.key)
            setOpen((previous) => new Set([...previous, ...needed]))
            onAllAsks()
          }}
          now={now}
        />
      )}
      {!!projects.length && (
        <h3 className="mb-1 px-1 text-sm font-semibold">
          {translate('auto.headquartersOverview.projects', 'Projects')}
          <span className="ml-1.5 font-normal text-muted-foreground tabular-nums">
            {projects.length}
          </span>
        </h3>
      )}
      {/* Two fixed halves: opening a project only moves its own column. */}
      <div className="grid gap-x-8 @4xl:grid-cols-2">
        {column(projects.slice(0, half))}
        {projects.length > 1 && column(projects.slice(half))}
      </div>
    </div>
  )
}
