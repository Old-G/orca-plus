// Custom build (headquarters)
import { useMemo, useState } from 'react'
import { Bot, CircleHelp, FolderKanban, Inbox, Target } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { getIntlLocale } from '@/i18n/i18n'
import { cn } from '@/lib/class-names'
import { useSidebarResize } from '@/hooks/useSidebarResize'
import {
  HQ_SECTIONS,
  nextStep,
  questionReading,
  workStatus,
  sourceLabel,
  worksFor,
  type HeadquartersCard,
  type HeadquartersSection
} from '../../../../../shared/hq-headquarters'
import { HQ_PLUS_PANEL, readHqPlusPanelWidth, saveHqPlusPanelWidth } from './hq-plus-panel-widths'

const icons = {
  Feed: Inbox,
  Decisions: CircleHelp,
  Goals: Target,
  Projects: FolderKanban,
  Agents: Bot
}

export function useHeadquartersResize(side: 'navigation' | 'session', open: boolean) {
  const [width, setWidth] = useState(() => readHqPlusPanelWidth(side))
  return useSidebarResize<HTMLDivElement>({
    isOpen: open,
    width,
    minWidth: HQ_PLUS_PANEL[side].min,
    maxWidth: HQ_PLUS_PANEL[side].max,
    deltaSign: side === 'navigation' ? 1 : -1,
    setWidth: (value) => {
      setWidth(value)
      saveHqPlusPanelWidth(side, value)
    }
  })
}

export function Divider({
  label,
  resize
}: {
  label: string
  resize: ReturnType<typeof useHeadquartersResize>
}) {
  return (
    <button
      type="button"
      className="hqp-resize shrink-0"
      aria-label={label}
      data-active={resize.isResizing || undefined}
      onMouseDown={resize.onResizeStart}
    >
      <i aria-hidden="true" />
    </button>
  )
}

function updateTime(at: number) {
  return new Date(at).toLocaleString(getIntlLocale(), {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  })
}

export function HeadquartersFeed({
  cards,
  current,
  drafts,
  onPick,
  collapsed,
  notice
}: {
  cards: HeadquartersCard[]
  current: string | null
  drafts: ReadonlyMap<string, string>
  onPick: (card: HeadquartersCard) => void
  collapsed: boolean
  notice: string | null
}) {
  const [section, setSection] = useState<HeadquartersSection>('Feed')
  const [activity, setActivity] = useState(false)
  const [query, setQuery] = useState('')
  const nav = useHeadquartersResize('navigation', !collapsed)
  const groups = useMemo(
    () => HQ_SECTIONS.map((name) => ({ name, rows: worksFor(cards, name, query) })),
    [cards, query]
  )
  const shown = groups.find((group) => group.name === section)?.rows ?? []
  const controls = groups.map(({ name, rows }) => {
    const Icon = icons[name]
    return (
      <Button
        key={name}
        size="sm"
        variant="ghost-inset"
        aria-pressed={name === section}
        data-current={name === section}
        className={cn('justify-start', name === section && 'bg-accent text-accent-foreground')}
        onClick={() => setSection(name)}
      >
        <Icon />
        {name}
        <span className="ml-auto text-xs text-muted-foreground tabular-nums">{rows.length}</span>
      </Button>
    )
  })
  return (
    <>
      <div
        ref={nav.containerRef}
        hidden={collapsed}
        className="scrollbar-sleek max-w-1/4 shrink-0 overflow-auto bg-muted/30"
      >
        <nav className="flex flex-col gap-1 p-3" aria-label="Headquarters">
          <h2 className="px-2 py-3 text-sm font-semibold">Headquarters</h2>
          {controls}
        </nav>
        <div className="mx-4 border-t py-4 text-xs text-muted-foreground">
          <p className="mb-2 text-2xs font-semibold tracking-wider uppercase">Sources</p>
          <p>Pulse · Local plans</p>
          <details className="mt-2" onToggle={(e) => setActivity(e.currentTarget.open)}>
            <summary className="cursor-pointer">Source activity</summary>
            {activity &&
              [
                'Slack',
                'ClickUp',
                'GitLab',
                'Gmail',
                'GitHub',
                'Jira',
                'Telegram',
                'Linear',
                'Discord',
                'Lark'
              ].map((provider) => {
                const key = provider.toLowerCase()
                const linked = cards.filter((card) =>
                  card.connectors?.some((c) => c === key)
                ).length
                const recent = cards.reduce(
                  (at, c) =>
                    Math.max(
                      at,
                      ...c.questions
                        .filter((q) => q.source.toLowerCase() === key)
                        .map((q) => q.observedAt ?? 0),
                      ...(c.sources ?? []).filter((s) => s.provider === key).map((s) => s.last ?? 0)
                    ),
                  0
                )
                return (
                  <p key={provider} className="mt-2">
                    <span>{provider}</span> ·{' '}
                    {recent
                      ? updateTime(recent)
                      : linked
                        ? `${linked} linked chats`
                        : provider === 'Jira'
                          ? 'Adapter only'
                          : 'No linked events'}
                  </p>
                )
              })}
          </details>
          <p className="mt-2">Brain · Not connected</p>
        </div>
      </div>
      {!collapsed && <Divider label="Resize navigation" resize={nav} />}
      <main className="flex min-w-0 flex-1 flex-col">
        {collapsed && (
          <nav aria-label="Headquarters" className="scrollbar-sleek flex overflow-x-auto p-1">
            {controls}
          </nav>
        )}
        <div className="flex items-center gap-3 px-4 py-3">
          <h2 className="text-sm font-semibold">{section}</h2>
          <Input
            className="h-8 min-w-0"
            aria-label="Search work"
            value={query}
            placeholder="Find work or project"
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <div key={section} className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto px-2 pb-2">
          {notice || !shown.length ? (
            <p className="p-3 text-sm text-muted-foreground">
              {notice ||
                (query
                  ? 'No matching work.'
                  : section === 'Decisions'
                    ? 'No open decisions.'
                    : 'No work here yet.')}
            </p>
          ) : null}
          {shown.map((card, i) => {
            const selected = card.workId === current
            return (
              <div key={card.workId}>
                {section === 'Projects' && shown[i - 1]?.project !== card.project && (
                  <h3 className="px-3 pt-4 pb-1 text-xs font-semibold">{card.project}</h3>
                )}
                <Button
                  type="button"
                  variant="ghost-inset"
                  aria-pressed={selected}
                  data-current={selected}
                  onClick={() => onPick(card)}
                  className={cn(
                    'h-auto w-full flex-col items-stretch gap-1 px-3 py-3 text-left font-normal whitespace-normal',
                    selected && 'bg-accent text-accent-foreground'
                  )}
                >
                  <span className="flex items-center gap-2 text-xs text-muted-foreground">
                    <span className="truncate">
                      {workStatus(card)} · {sourceLabel(card) || card.project || card.origin}
                    </span>
                    {card.lead && drafts.has(card.lead) && <span>Draft</span>}
                    <span className="ml-auto shrink-0 text-2xs">{updateTime(card.at)}</span>
                  </span>
                  <span className="line-clamp-2 font-semibold wrap-anywhere">
                    {section === 'Goals' ? card.goal : card.title}
                  </span>
                  <span className="line-clamp-2 text-xs wrap-anywhere text-muted-foreground">
                    {section === 'Agents' ? card.address || card.lead : nextStep(card)}
                  </span>
                  {card.total > 0 && (
                    <span className="mt-1 flex items-center gap-2 text-2xs text-muted-foreground">
                      <span className="h-1 flex-1 rounded-full bg-muted">
                        <span
                          className="block h-full rounded-full bg-foreground/50"
                          style={{ width: `${(100 * card.finished) / card.total}%` }}
                        />
                      </span>
                      {card.finished}/{card.total} steps closed
                    </span>
                  )}
                </Button>
              </div>
            )
          })}
        </div>
      </main>
    </>
  )
}

export function WorkCheckpoint({
  card,
  children
}: {
  card: HeadquartersCard
  children?: React.ReactNode
}) {
  return (
    <div className="space-y-3 p-4 text-sm wrap-anywhere">
      <p className="text-xs text-muted-foreground">
        {card.plan || card.origin} · {updateTime(card.at)}{' '}
        {card.revision > 0 && ` · v${card.revision}`}
      </p>
      {!!card.total && (
        <div className="text-xs text-muted-foreground">
          Plan · {card.finished}/{card.total} steps closed
          {card.measuredAt && ` · changed ${updateTime(card.measuredAt)}`}
          {card.previous && (
            <p>
              Previous · {card.previous.finished}/{card.previous.total} ·{' '}
              {updateTime(card.previous.at)}
            </p>
          )}
        </div>
      )}
      {card.goal && card.goal !== card.title && (
        <p>
          <strong>Goal · {card.origin}</strong>
          <br />
          {card.goal}
        </p>
      )}
      {card.next && (
        <p>
          <strong>Next step</strong>
          <br />
          {card.next}
        </p>
      )}
      {card.decision && (
        <p>
          <strong>Last decision</strong>
          <br />
          {card.decision}
        </p>
      )}
      {sourceLabel(card) && <p>Linked chat · {sourceLabel(card)}</p>}
      {card.address && (
        <p>
          {card.plan ? 'Lead chat' : 'Linked chat'} · {card.address}
        </p>
      )}
      {card.review && <p>No confirmed lead. Check the assignment before passing work.</p>}
      {card.decisions.map((d) => (
        <p key={d.id}>
          <strong>{d.source}</strong> · {d.title}
        </p>
      ))}
      {card.questions.map((q) => (
        <div key={q.id} className="space-y-2 border-t pt-3">
          <p className="text-xs text-muted-foreground">
            {q.source} {q.observedAt ? ` · thread activity ${updateTime(q.observedAt)}` : ''} ·{' '}
            {q.pending ? 'Unread answer' : q.open ? 'Waiting' : 'Closed'}
          </p>
          {q.reading && (
            <p className="text-xs text-muted-foreground">
              {questionReading(q.reading, updateTime)}
            </p>
          )}
          <p className="font-medium">{q.title}</p>
          {q.answers.map((answer) => (
            <blockquote key={answer.id} className="border-l-2 pl-3">
              <div className="text-xs text-muted-foreground">
                {answer.correction ? 'Correction' : 'Answer'} · {updateTime(answer.at)}
              </div>
              {answer.text}
            </blockquote>
          ))}
        </div>
      ))}
      {children}
    </div>
  )
}
