// Custom build (headquarters)
import { useMemo, useState } from 'react'
import { Bot, CircleHelp, FolderKanban, Inbox, Layers, Target, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { getIntlLocale, translate } from '@/i18n/i18n'
import { cn } from '@/lib/class-names'
import { useSidebarResize } from '@/hooks/useSidebarResize'
import {
  HQ_SECTIONS,
  questionReading,
  sourceLabel,
  worksFor,
  type HeadquartersCard,
  type HeadquartersSection
} from '../../../../../shared/hq-headquarters'
import {
  overviewCounts,
  overviewFilter,
  type OverviewFilter
} from '../../../../../shared/hq-overview'
import { OverviewFilters } from './HeadquartersOverviewParts'
import { HeadquartersProjects } from './HeadquartersProjects'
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
  onMenu,
  retry,
  notice
}: {
  cards: HeadquartersCard[]
  current: string | null
  drafts: ReadonlyMap<string, string>
  onPick: (card: HeadquartersCard) => void
  collapsed: boolean
  onMenu?: () => void
  retry?: () => void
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
  const [filter, setFilter] = useState<OverviewFilter>('all')
  const matched = useMemo(
    () => groups.find((group) => group.name === section)?.rows ?? [],
    [groups, section]
  )
  const counts = useMemo(() => overviewCounts(matched), [matched])
  const shown = useMemo(() => overviewFilter(matched, filter), [matched, filter])
  const narrowed = !!query || filter !== 'all'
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
        {name === 'Feed' ? 'Overview' : name}
        <span className="ml-auto text-xs text-muted-foreground tabular-nums">{rows.length}</span>
      </Button>
    )
  })
  return (
    <>
      <div
        ref={nav.containerRef}
        hidden={collapsed}
        className="scrollbar-sleek max-w-1/4 min-w-40 shrink-0 overflow-auto bg-muted/30"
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
        </div>
      </div>
      {!collapsed && <Divider label="Resize navigation" resize={nav} />}
      <main className="flex min-w-0 flex-1 flex-col">
        {collapsed && (
          <nav aria-label="Headquarters" className="scrollbar-sleek flex overflow-x-auto p-1">
            {controls}
          </nav>
        )}
        <div className="flex flex-wrap items-center gap-2 px-3 py-3">
          {onMenu && (
            <Button variant="ghost" size="sm" aria-pressed={!collapsed} onClick={onMenu}>
              Menu
            </Button>
          )}
          <Layers aria-hidden="true" className="size-4 text-teal-700 dark:text-teal-300" />
          <h2 className="text-sm font-semibold">{section === 'Feed' ? 'Overview' : section}</h2>
          <div className="relative ml-auto max-w-sm min-w-0 flex-[1_1_10rem]">
            <Input
              className="h-8 pr-8"
              aria-label="Search work"
              value={query}
              placeholder="Find work or project"
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.key === 'Escape' && setQuery('')}
            />
            {query && (
              <Button
                variant="ghost"
                size="icon-xs"
                className="absolute top-1 right-1"
                aria-label={translate('auto.hqPlus.overview.clearSearch', 'Clear search')}
                onClick={() => setQuery('')}
              >
                <X />
              </Button>
            )}
          </div>
        </div>
        <OverviewFilters counts={counts} value={filter} onChange={setFilter} />
        <div key={section} className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto px-3 pb-3">
          {notice || !shown.length ? (
            <p className="p-3 text-sm text-muted-foreground">
              {notice ||
                (narrowed
                  ? 'No matching work.'
                  : section === 'Decisions'
                    ? 'No open decisions.'
                    : 'No work here yet.')}{' '}
              {!notice && narrowed && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setQuery('')
                    setFilter('all')
                  }}
                >
                  {translate('auto.hqPlus.overview.reset', 'Show all work')}
                </Button>
              )}
              {retry && (
                <Button variant="outline" onClick={retry}>
                  Retry
                </Button>
              )}
            </p>
          ) : null}
          <HeadquartersProjects
            cards={shown}
            asks={section === 'Feed' && filter === 'all' && !notice ? matched : null}
            onAllAsks={() => setFilter('needs')}
            section={section}
            current={current}
            drafts={drafts}
            onPick={onPick}
            updateTime={updateTime}
          />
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
      <h3 className="font-semibold">{card.title}</h3>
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
            {q.source}
            {q.waitingOn && ` · ${q.waitingOn}`}{' '}
            {q.observedAt ? ` · thread activity ${updateTime(q.observedAt)}` : ''} ·{' '}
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
