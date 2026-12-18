// Custom build (headquarters)
import { useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, Clock3, Folder, MessageCircleQuestion } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { cn } from '@/lib/class-names'
import {
  type HeadquartersCard,
  type HeadquartersSection,
  nextStep,
  sourceLabel,
  workStatus
} from '../../../../../shared/hq-headquarters'
import { hqPlusWorkTopic } from './hq-plus-work-view'

type Props = {
  current: string | null
  section: HeadquartersSection
  drafts: ReadonlyMap<string, string>
  onPick: (card: HeadquartersCard) => void
  updateTime: (at: number) => string
}

function priority(card: HeadquartersCard) {
  if (
    card.decisions.length ||
    card.result?.stale ||
    card.result?.phase === 'reported' ||
    card.questions.some((q) => q.pending)
  ) {
    return 0
  }
  if (card.questions.some((q) => q.open) || card.state === 'waiting') {
    return 1
  }
  if (card.review) {
    return 3
  }
  return card.state === 'going' ? 2 : 4
}

function byProject(cards: HeadquartersCard[], section: HeadquartersSection) {
  const groups = new Map<string, HeadquartersCard[]>()
  for (const card of cards) {
    const key = JSON.stringify([card.room, card.project?.toLowerCase(), card.projectLabel])
    const rows = groups.get(key) ?? []
    rows.push(card)
    groups.set(key, rows)
  }
  const compare = (a: HeadquartersCard, b: HeadquartersCard) =>
    priority(a) - priority(b) || b.at - a.at
  const projects = Array.from(groups, ([key, rows]) => ({ key, rows: rows.sort(compare) }))
  return section === 'Projects' ? projects : projects.sort((a, b) => compare(a.rows[0], b.rows[0]))
}

function WorkRow({
  card,
  current,
  section,
  drafts,
  onPick,
  updateTime
}: Props & { card: HeadquartersCard }) {
  const selected = current === card.workId
  const waiting = card.questions.find((q) => q.open && !q.pending)
  const rank = priority(card)
  const status =
    rank === 0
      ? 'Needs you'
      : rank === 1
        ? waiting?.waitingOn
          ? `Waiting on ${waiting.waitingOn}`
          : 'Waiting'
        : card.review
          ? 'No confirmed lead'
          : workStatus(card)
  const title =
    section === 'Goals'
      ? card.goal
      : card.origin === 'Chat'
        ? hqPlusWorkTopic(card.title)
        : card.title
  const lead = card.address || (section === 'Agents' ? card.lead : null)
  const summary =
    rank === 1
      ? waiting?.title || card.next
      : card.review
        ? card.decisions[0]?.title || card.questions.find((q) => q.pending)?.title
        : nextStep(card)
  const source = sourceLabel(card)
  return (
    <Button
      variant="ghost-inset"
      aria-pressed={selected}
      data-current={selected}
      onClick={() => onPick(card)}
      className={cn(
        'h-auto w-full min-w-0 flex-col items-stretch gap-1 px-2 py-2 text-left font-normal whitespace-normal',
        selected && 'bg-accent text-accent-foreground'
      )}
    >
      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
        {rank === 0 && <MessageCircleQuestion className="size-3.5 text-foreground" />}
        {rank === 1 && <Clock3 className="size-3.5" />}
        <span className={cn('truncate', rank === 0 && 'font-semibold text-foreground')}>
          {status}
        </span>
        {card.lead && drafts.has(card.lead) && <span>· Draft</span>}
        <span className="ml-auto hidden shrink-0 text-2xs tabular-nums @xs:inline">
          {updateTime(card.at)}
        </span>
      </span>
      <span className="line-clamp-2 font-medium wrap-anywhere">{title}</span>
      {summary && summary !== title && summary !== card.title && summary !== status && (
        <span className="line-clamp-2 text-xs wrap-anywhere">{summary}</span>
      )}
      {(lead || source || !!card.total || (card.review && rank < 2)) && (
        <span className="flex items-center gap-2 text-xs text-muted-foreground">
          <span className="truncate">
            {[
              lead && (card.plan ? `Lead · ${lead}` : lead),
              source,
              card.review && rank < 2 && 'No confirmed lead'
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
          {!!card.total && (
            <span className="ml-auto shrink-0 tabular-nums">
              {card.finished}/{card.total} steps
            </span>
          )}
        </span>
      )}
    </Button>
  )
}

function Project({
  rows,
  showRoom,
  ...props
}: Props & { rows: HeadquartersCard[]; showRoom: boolean }) {
  const [expanded, setExpanded] = useState(false)
  const first = rows[0]
  const needs = rows.filter((c) => priority(c) === 0).length
  const waits = rows.filter((c) => priority(c) === 1).length
  const preview = rows.slice(0, rows[1] && priority(rows[1]) === 3 ? 1 : 2)
  if (needs > 1 && waits) {
    preview[1] = rows[needs]
  }
  const selected = rows.find((c) => c.workId === props.current)
  if (selected && !preview.includes(selected)) {
    preview.push(selected)
  }
  const hidden = rows.filter((c) => !preview.includes(c))
  const more = hidden.length
  const hiddenNeeds = hidden.filter((c) => priority(c) === 0).length
  const hiddenWaits = hidden.filter((c) => priority(c) === 1).length
  const unassigned = hidden.filter((c) => priority(c) === 3).length
  return (
    <Card size="sm" className="@container min-w-0 gap-0 border-border p-1.5 shadow-none">
      <div className="mx-2 flex items-center gap-2 border-b pt-1 pb-2">
        <Folder className="size-4 shrink-0 text-muted-foreground" />
        <h3 className="min-w-0 flex-1 truncate text-sm font-semibold">
          {first.projectLabel || first.project || 'No project'}
          {showRoom && first.room && (
            <span className="ml-2 text-xs font-normal text-muted-foreground">{first.room}</span>
          )}
        </h3>
        <span className="text-xs text-muted-foreground tabular-nums">{rows.length}</span>
      </div>
      {(expanded ? rows : preview).map((card) => (
        <WorkRow key={card.workId} card={card} {...props} />
      ))}
      {(more > 0 || expanded) && (
        <Button
          variant="ghost-muted-inset"
          size="sm"
          aria-expanded={expanded}
          className="h-auto justify-start gap-1.5 px-2 py-1.5 text-xs whitespace-normal"
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? <ChevronDown /> : <ChevronRight />}
          {expanded
            ? 'Show less'
            : [
                `${more} more`,
                hiddenNeeds > 0 && `${hiddenNeeds} ${hiddenNeeds === 1 ? 'needs' : 'need'} you`,
                hiddenWaits > 0 && `${hiddenWaits} waiting`,
                unassigned > 0 && `${unassigned} unassigned`
              ]
                .filter(Boolean)
                .join(' · ')}
        </Button>
      )}
    </Card>
  )
}

export function HeadquartersProjects({ cards, ...props }: Props & { cards: HeadquartersCard[] }) {
  const projects = useMemo(() => byProject(cards, props.section), [cards, props.section])
  const showRoom = new Set(cards.map((card) => card.room)).size > 1
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,22rem),1fr))] items-start gap-3">
      {projects.map(({ key, rows }) => (
        <Project key={key} rows={rows} showRoom={showRoom} {...props} />
      ))}
    </div>
  )
}
