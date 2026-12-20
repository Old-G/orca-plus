// Custom build (headquarters)
import { useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, CircleCheck } from 'lucide-react'
import { getIntlLocale, translate } from '@/i18n/i18n'
import { cn } from '@/lib/class-names'
import {
  type HeadquartersCard,
  type HeadquartersSection,
  workStatus
} from '../../../../../shared/hq-headquarters'
import {
  OVERVIEW_STATUSES,
  overviewAge,
  overviewHue,
  overviewInitials,
  overviewLine,
  overviewProgress,
  overviewProjects,
  overviewStatus,
  overviewWaitingOn,
  type OverviewProject
} from '../../../../../shared/hq-overview'
import {
  Asks,
  fills,
  focus,
  icons,
  marks,
  overviewLabel,
  projectName,
  tones
} from './HeadquartersOverviewParts'
import { hqPlusWorkTopic } from './hq-plus-work-view'

type Props = {
  current: string | null
  section: HeadquartersSection
  drafts: ReadonlyMap<string, string>
  onPick: (card: HeadquartersCard) => void
  updateTime: (at: number) => string
}
type Timed = Props & { now: number }

function WorkRow({
  card,
  current,
  section,
  drafts,
  onPick,
  updateTime,
  open,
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
    status === 'quiet'
      ? workStatus(card)
      : status === 'waiting' && who
        ? `${translate('auto.hqPlus.overview.waitingOn', 'Waiting on')} ${who}`
        : overviewLabel(status)
  const title =
    section === 'Goals'
      ? card.goal
      : card.origin === 'Chat'
        ? hqPlusWorkTopic(card.title)
        : card.title
  const line = section === 'Agents' ? card.address || '' : overviewLine(card, title)
  const progress = overviewProgress(card)
  return (
    <button
      type="button"
      aria-pressed={selected}
      data-current={selected}
      onClick={() => onPick(card)}
      className={cn(
        'flex w-full min-w-0 items-start gap-2 rounded-md py-1.5 pr-2 pl-11 text-left transition-colors hover:bg-accent/60',
        focus,
        selected && 'bg-accent text-accent-foreground'
      )}
    >
      <Icon aria-hidden="true" className={cn('mt-0.5 size-3.5 shrink-0', tones[status])} />
      <span className="min-w-0 flex-1">
        <span
          className={cn(
            'text-sm font-medium wrap-anywhere',
            open ? 'line-clamp-2' : 'line-clamp-1'
          )}
        >
          {title}
        </span>
        <span className="flex min-w-0 gap-1.5 text-xs text-muted-foreground">
          <span className={cn('shrink-0 font-medium', tones[status])}>{label}</span>
          {card.lead && drafts.has(card.lead) && (
            <span className="shrink-0">· {translate('auto.hqPlus.overview.draft', 'Draft')}</span>
          )}
          {line && <span className="truncate">· {line}</span>}
        </span>
      </span>
      <span className="flex shrink-0 flex-col items-end gap-1 text-2xs text-muted-foreground tabular-nums">
        <span title={updateTime(card.at)}>{overviewAge(card.at, now, getIntlLocale())}</span>
        {progress && (
          <span
            className="flex items-center gap-1"
            aria-label={`${progress.finished} ${translate('auto.hqPlus.overview.of', 'of')} ${progress.total} ${translate('auto.hqPlus.overview.steps', 'steps closed')}`}
          >
            <span
              aria-hidden="true"
              className="h-1 w-8 overflow-hidden rounded-full bg-foreground/10"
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
  return (
    <section className="min-w-0 border-b py-1.5 last:border-b-0">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className={cn(
          'flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-accent/60',
          focus
        )}
      >
        <span
          aria-hidden="true"
          className={cn(
            'flex size-7 shrink-0 items-center justify-center rounded-md text-2xs font-semibold',
            marks[overviewHue(project.key, marks.length)]
          )}
        >
          {overviewInitials(name)}
        </span>
        <span className="flex min-w-0 flex-1 items-baseline gap-2">
          <span className="truncate text-sm font-semibold">{name}</span>
          {project.area && (
            <span className="shrink-0 text-xs text-muted-foreground">{project.area}</span>
          )}
        </span>
        <span
          role="img"
          aria-label={legend}
          title={legend}
          className="flex shrink-0 items-center gap-2"
        >
          {present.map((id) => {
            const Icon = icons[id]
            return (
              <span
                key={id}
                className={cn('flex items-center gap-0.5 text-xs tabular-nums', tones[id])}
              >
                <Icon className="size-3.5" />
                {counts[id]}
              </span>
            )
          })}
          <span aria-hidden="true" className="flex h-1 w-12 overflow-hidden rounded-full">
            {present.map((id) => (
              <span key={id} className={fills[id]} style={{ flexGrow: counts[id] }} />
            ))}
          </span>
        </span>
        {open ? (
          <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
        ) : (
          <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
        )}
      </button>
      {shown.map((card) => (
        <WorkRow key={card.workId} card={card} open={open} {...props} />
      ))}
      {!open && rows.length > shown.length && (
        <p className="pl-11 text-2xs text-muted-foreground" aria-hidden="true">
          +{rows.length - shown.length} {translate('auto.hqPlus.overview.more', 'more')}
        </p>
      )}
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
  // Ages are read once per mount: the list is rebuilt whenever its section opens.
  const [now] = useState(() => Date.now())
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
          now={now}
        />
      ))}
    </div>
  )
  return (
    <div className="@container">
      {asks && (
        <Asks
          cards={asks}
          current={props.current}
          onPick={props.onPick}
          onAll={onAllAsks}
          now={now}
        />
      )}
      {!!projects.length && (
        <h3 className="mb-1 px-1 text-xs font-semibold tracking-wide uppercase">
          {translate('auto.hqPlus.overview.projects', 'Projects')}
          <span className="ml-1.5 font-normal text-muted-foreground tabular-nums">
            {projects.length}
          </span>
        </h3>
      )}
      {/* Two fixed halves: opening a project only moves its own column. */}
      <div className="grid gap-x-8 @3xl:grid-cols-2">
        {column(projects.slice(0, half))}
        {projects.length > 1 && column(projects.slice(half))}
      </div>
    </div>
  )
}
