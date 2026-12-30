// Custom build (hq-plus-views): the Headquarters overview — the asks, then the projects with their works — as
// plain markup in Tailwind classes. The Mac and the phone page draw this same file.
import { Fragment, useMemo, useState, type JSX, type ReactNode } from 'react'
import type { HeadquartersCard, HeadquartersSection } from '../hq-headquarters'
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
} from '../hq-overview'
import { hqPlusWorkTopic } from '../hq-work-topic'
import { HeadquartersAsks } from './HeadquartersAsks'
import { headquartersFocus, headquartersTones, type HeadquartersIcons } from './HeadquartersFilters'
import {
  ageLabel,
  headquartersTime,
  quietLabel,
  stoppedLabel,
  summaryLine,
  type HeadquartersWords
} from './headquarters-copy'
import { HeadquartersSubagents, type HeadquartersSubagentsView } from './HeadquartersSubagents'
import { hqPlusClasses } from './hq-plus-look'

const marks = [
  'bg-teal-500/15 text-teal-800 dark:text-teal-200',
  'bg-sky-500/15 text-sky-800 dark:text-sky-200',
  'bg-indigo-500/15 text-indigo-800 dark:text-indigo-200',
  'bg-violet-500/15 text-violet-800 dark:text-violet-200',
  'bg-rose-500/15 text-rose-800 dark:text-rose-200',
  'bg-orange-500/15 text-orange-800 dark:text-orange-200',
  'bg-lime-500/15 text-lime-800 dark:text-lime-200',
  'bg-slate-500/15 text-slate-800 dark:text-slate-200'
]

type Props = {
  current: string | null
  section: HeadquartersSection
  drafts: { has: (session: string) => boolean }
  onPick: (card: HeadquartersCard, trigger: HTMLButtonElement) => void
  now: number
  words: HeadquartersWords
  icons: HeadquartersIcons
  /** Custom build (feed-subagents): absent on the phone. */
  subagents?: HeadquartersSubagentsView
}
type Shown = Props & { visibleAsks: OverviewAsk[] }

function WorkRow({
  card,
  current,
  section,
  drafts,
  onPick,
  open,
  visibleAsks,
  now,
  words,
  icons
}: Shown & {
  card: HeadquartersCard
  open: boolean
}): JSX.Element {
  const selected = current === card.workId
  const status = overviewStatus(card)
  const Icon = status === 'quiet' && card.state === 'done' ? icons.done : icons[status]
  const who = overviewWaitingOn(card)
  const label =
    status === 'stopped' && card.stopped
      ? stoppedLabel(card.stopped, words)
      : status === 'quiet'
        ? quietLabel(card, words)
        : status === 'waiting' && who
          ? `${words.waitingOn} ${who}`
          : words.statuses[status]
  const title =
    section === 'Goals'
      ? card.goal
      : card.origin === 'Chat'
        ? hqPlusWorkTopic(card.title)
        : card.title
  const agent = section === 'Agents' ? card.address || card.lead : null
  const summary = summaryLine(card, title, words)
  const line = visibleAsks.some((ask) => ask.card === card && ask.text === summary) ? '' : summary
  const progress = overviewProgress(card)
  return (
    <button
      type="button"
      aria-pressed={selected}
      data-current={selected}
      onClick={(event) => onPick(card, event.currentTarget)}
      className={hqPlusClasses(
        'flex w-full min-w-0 items-start gap-2 rounded-md p-2 text-left transition-colors hover:bg-accent @sm:pl-12',
        headquartersFocus,
        selected && 'bg-teal-500/10 ring-1 ring-teal-700/35 ring-inset dark:ring-teal-300/40'
      )}
    >
      <Icon
        aria-hidden="true"
        className={hqPlusClasses('mt-0.5 size-4 shrink-0', headquartersTones[status])}
      />
      <span className="min-w-0 flex-1">
        <span
          className={hqPlusClasses(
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
          <span
            className={hqPlusClasses('max-w-full truncate font-medium', headquartersTones[status])}
          >
            {label}
          </span>
          {card.lead && drafts.has(card.lead) && <span className="shrink-0">· {words.draft}</span>}
          {line && <span className="min-w-0 flex-1 truncate">· {line}</span>}
        </span>
      </span>
      <span className="flex shrink-0 flex-col items-end gap-1 text-xs text-muted-foreground tabular-nums">
        <span title={headquartersTime(card.at, words.locale)}>{ageLabel(card.at, now, words)}</span>
        {progress && (
          <span
            className="flex items-center gap-1"
            role="img"
            aria-label={words.progress(progress)}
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
}: Shown & {
  project: OverviewProject
  open: boolean
  onToggle: () => void
}): JSX.Element {
  const { words, icons } = props
  const { rows, counts } = project
  const picked = rows.find((card) => card.workId === props.current)
  const shown = open ? rows : picked && picked !== rows[0] ? [rows[0], picked] : [rows[0]]
  const name = project.name || words.noProject
  const present = OVERVIEW_STATUSES.filter((id) => counts[id] > 0)
  const legend = present.map((id) => `${words.statuses[id]} ${counts[id]}`).join(', ')
  const highlights = present.filter((id) => id === 'needs' || id === 'stopped' || id === 'waiting')
  return (
    <section className="@container min-w-0 border-b py-2 last:border-b-0">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        title={legend}
        className={hqPlusClasses(
          'group flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-accent',
          open && '@max-xs:grid @max-xs:grid-cols-[auto_minmax(0,1fr)]',
          headquartersFocus
        )}
      >
        <span
          aria-hidden="true"
          className={hqPlusClasses(
            'flex size-8 shrink-0 items-center justify-center rounded-md text-xs font-semibold',
            marks[overviewHue(project.key, marks.length)]
          )}
        >
          {overviewInitials(name)}
        </span>
        <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
          <span
            className={hqPlusClasses('text-sm font-semibold', open ? 'wrap-anywhere' : 'truncate')}
          >
            {name}
          </span>
          {project.area && (
            <span
              className={hqPlusClasses(
                'text-xs text-muted-foreground',
                open ? 'wrap-anywhere' : 'truncate'
              )}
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
                className={hqPlusClasses(
                  'hidden items-center gap-1 text-sm font-medium tabular-nums @sm:flex',
                  headquartersTones[id]
                )}
              >
                <Icon aria-hidden="true" className="size-4" />
                {counts[id]}
              </span>
            )
          })}
        </span>
        <span className="col-start-2 flex w-fit shrink-0 items-center gap-1 rounded-md bg-muted px-2 py-1 text-xs font-medium tabular-nums group-hover:bg-background">
          {words.total(rows.length)}
          {open ? (
            <icons.opened aria-hidden="true" className="size-4" />
          ) : (
            <icons.folded aria-hidden="true" className="size-4" />
          )}
        </span>
      </button>
      {shown.map((card) => (
        <Fragment key={card.workId}>
          <WorkRow card={card} open={open} {...props} />
          {props.subagents && (
            <HeadquartersSubagents
              card={card}
              view={props.subagents}
              onPick={props.onPick}
              now={props.now}
              words={words}
              icons={icons}
            />
          )}
        </Fragment>
      ))}
    </section>
  )
}

export function HeadquartersProjects({
  cards,
  asks,
  onAllAsks,
  between,
  ...props
}: Props & {
  cards: HeadquartersCard[]
  /** The unfiltered works of the section, when the decision zone is shown. */
  asks: HeadquartersCard[] | null
  onAllAsks: () => void
  /** After the asks: the phone's own cards. */
  between?: ReactNode
}): JSX.Element {
  const projects = useMemo(
    () => overviewProjects(cards, props.section === 'Projects'),
    [cards, props.section]
  )
  // Open projects are kept by key, so a filter, a search or fresh data never folds them.
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  const [section, setSection] = useState(props.section)
  if (section !== props.section) {
    // Why not a key: `between` holds a review being read, which another section must not fold.
    setSection(props.section)
    setOpen(new Set())
  }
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
        />
      ))}
    </div>
  )
  return (
    <div className="@container">
      {asks && (
        <HeadquartersAsks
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
          now={props.now}
          words={props.words}
          icons={props.icons}
        />
      )}
      {between}
      {!!projects.length && (
        <h3 className="mb-1 px-1 text-sm font-semibold">
          {props.words.sections.Projects}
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
