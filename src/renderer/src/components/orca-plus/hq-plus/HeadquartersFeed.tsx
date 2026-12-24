// Custom build (headquarters)
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Activity,
  Bell,
  Bot,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  CircleDashed,
  CircleHelp,
  CircleStop,
  Clock3,
  FolderKanban,
  Inbox,
  Layers,
  Target,
  UserX,
  X
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { translate } from '@/i18n/i18n'
import { useSidebarResize } from '@/hooks/useSidebarResize'
import {
  HQ_SECTIONS,
  worksFor,
  type HeadquartersCard,
  type HeadquartersSection
} from '../../../../../shared/hq-headquarters'
import {
  overviewCounts,
  overviewFilter,
  type OverviewFilter
} from '../../../../../shared/hq-overview'
import { useNow } from '@/lib/window-activity/use-now'
import {
  HeadquartersFilters,
  type HeadquartersIcons
} from '../../../../../shared/hq-plus-views/HeadquartersFilters'
import { HeadquartersProjects } from '../../../../../shared/hq-plus-views/HeadquartersOverview'
import {
  HeadquartersEmpty,
  HeadquartersHeading,
  HeadquartersSections
} from '../../../../../shared/hq-plus-views/HeadquartersSections'
import { headquartersWords, updateTime } from './headquarters-overview-copy'
import { HQ_PLUS_PANEL, readHqPlusPanelWidth, saveHqPlusPanelWidth } from './hq-plus-panel-widths'

const icons: HeadquartersIcons = {
  Feed: Inbox,
  Decisions: CircleHelp,
  Goals: Target,
  Projects: FolderKanban,
  Agents: Bot,
  needs: CircleHelp,
  stopped: CircleStop,
  waiting: Clock3,
  going: Activity,
  unled: UserX,
  reminder: Bell,
  quiet: CircleDashed,
  done: CircleCheck,
  overview: Layers,
  opened: ChevronDown,
  folded: ChevronRight
}

export function useHeadquartersFocus(open: boolean) {
  const opener = useRef<HTMLButtonElement | null>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    const button = opener.current
    if (!button) {
      return
    }
    if (!open) {
      opener.current = null
      button.focus({ preventScroll: true })
    } else if (button.getClientRects().length === 0) {
      // Narrow panes hide the feed while the detail is open.
      closeButton.current?.focus({ preventScroll: true })
    }
  }, [open])
  return { opener, closeButton }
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
  onPick: (card: HeadquartersCard, trigger: HTMLButtonElement) => void
  collapsed: boolean
  onMenu?: () => void
  retry?: () => void
  notice: string | null
}) {
  const [section, setSection] = useState<HeadquartersSection>('Feed')
  const [activity, setActivity] = useState(false)
  const list = useRef<HTMLDivElement>(null)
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
  const narrowed = !!query.trim() || filter !== 'all'
  const search = (value: string) => {
    setQuery(value)
    list.current?.scrollTo(0, 0)
  }
  const filterBy = (value: OverviewFilter) => {
    setFilter(value)
    list.current?.scrollTo(0, 0)
  }
  const words = headquartersWords()
  const works = notice ? [] : shown
  const now = useNow(60_000, works.length > 0)
  const controls = (
    <HeadquartersSections
      groups={groups}
      section={section}
      counted={!notice}
      words={words}
      icons={icons}
      Button={Button}
      onPick={setSection}
    />
  )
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
          <p className="mb-2 text-2xs font-semibold tracking-wider uppercase">
            {translate('auto.headquartersOverview.sources', 'Sources')}
          </p>
          <p>Pulse · {translate('auto.headquartersOverview.plans', 'Local plans')}</p>
          <details className="mt-2" onToggle={(e) => setActivity(e.currentTarget.open)}>
            <summary className="cursor-pointer">
              {translate('auto.headquartersOverview.activity', 'Source activity')}
            </summary>
            {activity &&
              !notice &&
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
                        ? translate('auto.headquartersOverview.linked', 'Linked chats · {{n}}', {
                            n: linked
                          })
                        : provider === 'Jira'
                          ? translate('auto.headquartersOverview.adapter', 'Adapter only')
                          : translate('auto.headquartersOverview.noEvents', 'No linked events')}
                  </p>
                )
              })}
          </details>
        </div>
      </div>
      {!collapsed && (
        <Divider
          label={translate('auto.headquartersOverview.resizeNavigation', 'Resize navigation')}
          resize={nav}
        />
      )}
      <main className="flex min-w-0 flex-1 flex-col">
        {collapsed && (
          <nav aria-label="Headquarters" className="scrollbar-sleek flex overflow-x-auto p-1">
            {controls}
          </nav>
        )}
        <div className="flex flex-wrap items-center gap-2 px-4 pt-4 pb-3">
          {onMenu && (
            <Button variant="ghost" size="sm" aria-pressed={!collapsed} onClick={onMenu}>
              {translate('auto.headquartersOverview.menu', 'Menu')}
            </Button>
          )}
          <HeadquartersHeading section={section} words={words} icons={icons} />
          <div className="relative ml-auto max-w-sm min-w-0 flex-[1_1_10rem]">
            <Input
              className="h-8 pr-8"
              aria-label={translate('auto.headquartersOverview.search', 'Search work')}
              value={query}
              placeholder={translate(
                'auto.headquartersOverview.searchPlaceholder',
                'Find work or project'
              )}
              onChange={(e) => search(e.target.value)}
              onKeyDown={(e) => e.key === 'Escape' && search('')}
            />
            {query && (
              <Button
                variant="ghost"
                size="icon-xs"
                className="absolute top-1 right-1"
                aria-label={translate('auto.headquartersOverview.clearSearch', 'Clear search')}
                onClick={() => search('')}
              >
                <X />
              </Button>
            )}
          </div>
        </div>
        {!notice && (
          <HeadquartersFilters
            words={words}
            icons={icons}
            counts={counts}
            value={filter}
            onChange={filterBy}
          />
        )}
        <div
          key={section}
          ref={list}
          className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto px-4 pb-4"
        >
          {notice || !shown.length ? (
            <HeadquartersEmpty
              notice={notice}
              narrowed={narrowed}
              section={section}
              words={words}
              Button={Button}
              onReset={() => {
                search('')
                filterBy('all')
              }}
              retry={retry}
            />
          ) : null}
          <HeadquartersProjects
            cards={works}
            asks={section === 'Feed' && filter === 'all' && !notice ? matched : null}
            onAllAsks={() => filterBy('needs')}
            section={section}
            current={current}
            drafts={drafts}
            onPick={onPick}
            now={now}
            words={words}
            icons={icons}
          />
        </div>
      </main>
    </>
  )
}
