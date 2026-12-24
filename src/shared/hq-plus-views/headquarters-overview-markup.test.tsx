import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { HQ_SECTIONS, type HeadquartersCard } from '../hq-headquarters'
import { overviewCounts } from '../hq-overview'
import { HeadquartersFilters, type HeadquartersIcons } from './HeadquartersFilters'
import { HeadquartersProjects } from './HeadquartersOverview'
import {
  HeadquartersEmpty,
  HeadquartersHeading,
  HeadquartersSections,
  type HeadquartersButton
} from './HeadquartersSections'
import { headquartersTime, type HeadquartersWords } from './headquarters-copy'

const NOW = Date.UTC(2026, 0, 10, 12)
const AT = NOW - 5 * 60_000

// Every word is its own name, so the markup says which one was asked for.
const named = <T extends object>(prefix = ''): T =>
  new Proxy({} as T, { get: (_, key) => `${prefix}${String(key)}` })
const words: HeadquartersWords = {
  ...Object.fromEntries(
    [
      'now chatStopped projectLead reviewLead reviewChat reviewChanges checkEvidence confirmLead',
      'waitingOn draft noProject filters asks allAsks noMatch noDecisions empty reset retry',
      'search searchPlaceholder clearSearch'
    ]
      .join(' ')
      .split(' ')
      .map((key) => [key, key])
  ),
  locale: 'en',
  statuses: named('status:'),
  sections: named('section:'),
  quiet: named('quiet:'),
  reasons: named('reason:'),
  minutes: (n) => `${n}m`,
  hours: (n) => `${n}h`,
  days: (n) => `${n}d`,
  updates: (provider, n) => `${provider} ${n}`,
  progress: ({ finished, total }) => `${finished} of ${total}`,
  total: (n) => `${n} total`
} as HeadquartersWords

const icons = new Proxy({} as HeadquartersIcons, {
  get: (_, key) =>
    function Icon({ className }: { className?: string }) {
      return <svg data-icon={String(key)} className={className} />
    }
})
const Button: HeadquartersButton = ({ size, variant, onClick: _onClick, ...rest }) => (
  <button type="button" data-look={[variant, size].join(' ')} {...rest} />
)

const work = (workId: string, more: Partial<HeadquartersCard>): HeadquartersCard => ({
  workId,
  plan: workId,
  title: `Title of ${workId}`,
  room: 'work',
  project: 'Store',
  revision: 1,
  lead: workId,
  worktreeId: null,
  address: `store/${workId}`,
  members: [workId],
  state: 'going',
  closed: false,
  review: false,
  goal: '',
  origin: 'lead',
  at: AT,
  next: `Next of ${workId}`,
  decision: '',
  total: 0,
  finished: 0,
  decisions: [],
  questions: [],
  ...more
})
const cards = [
  work('picked', {
    chatOpen: true,
    total: 4,
    finished: 1,
    decisions: [{ id: 'd', source: 'Plan', title: 'Keep the old button?' }]
  }),
  work('asked', {
    chatOpen: true,
    project: 'Site',
    questions: [
      {
        id: 'q',
        title: 'Is the text final?',
        source: 'Slack',
        open: true,
        pending: true,
        waitingOn: 'Ann',
        answers: []
      }
    ]
  }),
  work('ended', { stopped: { text: 'Two of three are done.', at: AT, closed: false } })
]
const noop = () => {}
const lines = (node: React.ReactNode) =>
  renderToStaticMarkup(node).replaceAll(headquartersTime(AT, 'en'), 'TIME').replace(/></g, '>\n<')

// The expected markup is what the Mac drew before its parts were shared: a changed class order is a failure too.
it("the shared Headquarters overview draws the Mac's own markup", () => {
  const look = { words, icons }
  const overview = (between?: React.ReactNode) => (
    <HeadquartersProjects
      {...look}
      cards={cards}
      asks={cards}
      section="Feed"
      current="picked"
      drafts={new Map([['picked', 'Text']])}
      now={NOW}
      onPick={noop}
      onAllAsks={noop}
      between={between}
    />
  )
  expect(lines(overview())).toMatchInlineSnapshot(`
    "<div class="@container">
    <section aria-labelledby="hq-overview-asks" class="mb-5">
    <div class="mb-2 flex items-center gap-2 px-1">
    <h3 id="hq-overview-asks" class="text-sm font-semibold">asks</h3>
    </div>
    <div class="grid gap-2 @xl:grid-cols-2">
    <button type="button" aria-pressed="false" data-current="false" title="Is the text final?" class="flex min-w-0 flex-col gap-1.5 rounded-lg border border-amber-500/35 bg-amber-500/5 p-3 text-left transition-colors hover:bg-amber-500/10 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-teal-600">
    <span class="flex w-full min-w-0 items-center gap-1.5 text-xs font-medium text-muted-foreground">
    <svg data-icon="needs" class="size-4 shrink-0 text-amber-800 dark:text-amber-300">
    </svg>
    <span class="truncate">Site</span>
    <span class="ml-auto shrink-0 tabular-nums">5m</span>
    </span>
    <span class="text-base leading-snug font-semibold wrap-anywhere">Is the text final?</span>
    <span class="mt-auto w-full truncate text-xs text-muted-foreground">reason:answer · Ann</span>
    </button>
    <button type="button" aria-pressed="true" data-current="true" title="Keep the old button?" class="flex min-w-0 flex-col gap-1.5 rounded-lg border p-3 text-left transition-colors hover:bg-amber-500/10 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-teal-600 border-amber-500 bg-amber-500/10">
    <span class="flex w-full min-w-0 items-center gap-1.5 text-xs font-medium text-muted-foreground">
    <svg data-icon="needs" class="size-4 shrink-0 text-amber-800 dark:text-amber-300">
    </svg>
    <span class="truncate">Store</span>
    <span class="ml-auto shrink-0 tabular-nums">5m</span>
    </span>
    <span class="text-base leading-snug font-semibold wrap-anywhere">Keep the old button?</span>
    </button>
    </div>
    </section>
    <h3 class="mb-1 px-1 text-sm font-semibold">section:Projects<span class="ml-1.5 font-normal text-muted-foreground tabular-nums">2</span>
    </h3>
    <div class="grid gap-x-8 @4xl:grid-cols-2">
    <div class="min-w-0">
    <section class="@container min-w-0 border-b py-2 last:border-b-0">
    <button type="button" aria-expanded="false" title="status:needs 1" class="group flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-teal-600">
    <span aria-hidden="true" class="flex size-8 shrink-0 items-center justify-center rounded-md text-xs font-semibold bg-orange-500/15 text-orange-800 dark:text-orange-200">SI</span>
    <span class="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
    <span class="text-sm font-semibold truncate">Site</span>
    </span>
    <span role="img" aria-label="status:needs 1" class="flex shrink-0 items-center gap-2">
    <span class="hidden items-center gap-1 text-sm font-medium tabular-nums @sm:flex text-amber-800 dark:text-amber-300">
    <svg data-icon="needs" class="size-4">
    </svg>1</span>
    </span>
    <span class="col-start-2 flex w-fit shrink-0 items-center gap-1 rounded-md bg-muted px-2 py-1 text-xs font-medium tabular-nums group-hover:bg-background">1 total<svg data-icon="folded" class="size-4">
    </svg>
    </span>
    </button>
    <button type="button" aria-pressed="false" data-current="false" class="flex w-full min-w-0 items-start gap-2 rounded-md p-2 text-left transition-colors hover:bg-accent @sm:pl-12 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-teal-600">
    <svg data-icon="needs" class="mt-0.5 size-4 shrink-0 text-amber-800 dark:text-amber-300">
    </svg>
    <span class="min-w-0 flex-1">
    <span class="text-sm font-medium wrap-anywhere line-clamp-2 @md:line-clamp-1">Title of asked</span>
    <span class="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
    <span class="max-w-full truncate font-medium text-amber-800 dark:text-amber-300">status:needs</span>
    </span>
    </span>
    <span class="flex shrink-0 flex-col items-end gap-1 text-xs text-muted-foreground tabular-nums">
    <span title="TIME">5m</span>
    </span>
    </button>
    </section>
    </div>
    <div class="min-w-0">
    <section class="@container min-w-0 border-b py-2 last:border-b-0">
    <button type="button" aria-expanded="false" title="status:needs 1, status:stopped 1" class="group flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-teal-600">
    <span aria-hidden="true" class="flex size-8 shrink-0 items-center justify-center rounded-md text-xs font-semibold bg-violet-500/15 text-violet-800 dark:text-violet-200">ST</span>
    <span class="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
    <span class="text-sm font-semibold truncate">Store</span>
    </span>
    <span role="img" aria-label="status:needs 1, status:stopped 1" class="flex shrink-0 items-center gap-2">
    <span class="hidden items-center gap-1 text-sm font-medium tabular-nums @sm:flex text-amber-800 dark:text-amber-300">
    <svg data-icon="needs" class="size-4">
    </svg>1</span>
    <span class="hidden items-center gap-1 text-sm font-medium tabular-nums @sm:flex text-foreground">
    <svg data-icon="stopped" class="size-4">
    </svg>1</span>
    </span>
    <span class="col-start-2 flex w-fit shrink-0 items-center gap-1 rounded-md bg-muted px-2 py-1 text-xs font-medium tabular-nums group-hover:bg-background">2 total<svg data-icon="folded" class="size-4">
    </svg>
    </span>
    </button>
    <button type="button" aria-pressed="true" data-current="true" class="flex w-full min-w-0 items-start gap-2 rounded-md p-2 text-left transition-colors hover:bg-accent @sm:pl-12 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-teal-600 bg-teal-500/10 ring-1 ring-teal-700/35 ring-inset dark:ring-teal-300/40">
    <svg data-icon="needs" class="mt-0.5 size-4 shrink-0 text-amber-800 dark:text-amber-300">
    </svg>
    <span class="min-w-0 flex-1">
    <span class="text-sm font-medium wrap-anywhere line-clamp-2 @md:line-clamp-1">Title of picked</span>
    <span class="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
    <span class="max-w-full truncate font-medium text-amber-800 dark:text-amber-300">status:needs</span>
    <span class="shrink-0">· draft</span>
    </span>
    </span>
    <span class="flex shrink-0 flex-col items-end gap-1 text-xs text-muted-foreground tabular-nums">
    <span title="TIME">5m</span>
    <span class="flex items-center gap-1" role="img" aria-label="1 of 4">
    <span aria-hidden="true" class="hidden h-1 w-8 overflow-hidden rounded-full bg-foreground/10 @sm:block">
    <span class="block h-full bg-teal-600" style="width:25%">
    </span>
    </span>
    <span aria-hidden="true">1/4</span>
    </span>
    </span>
    </button>
    </section>
    </div>
    </div>
    </div>"
  `)
  expect(
    lines(
      <>
        <HeadquartersHeading {...look} section="Feed" />
        <HeadquartersSections
          {...look}
          groups={HQ_SECTIONS.slice(0, 2).map((name) => ({ name, rows: cards }))}
          section="Feed"
          counted
          Button={Button}
          onPick={noop}
        />
        <HeadquartersFilters
          {...look}
          counts={overviewCounts(cards)}
          value="needs"
          onChange={noop}
        />
        <HeadquartersEmpty
          words={words}
          notice={null}
          narrowed
          section="Feed"
          Button={Button}
          onReset={noop}
          retry={noop}
        />
      </>
    )
  ).toMatchInlineSnapshot(`
    "<h2 class="flex items-center gap-2 text-lg font-semibold tracking-tight">
    <svg data-icon="overview" class="size-5 text-teal-700 dark:text-teal-300">
    </svg>section:Feed</h2>
    <button type="button" data-look="ghost-inset sm" aria-pressed="true" data-current="true" class="justify-start bg-accent text-accent-foreground">
    <svg data-icon="Feed">
    </svg>section:Feed<span class="ml-auto text-xs text-muted-foreground tabular-nums">3</span>
    </button>
    <button type="button" data-look="ghost-inset sm" aria-pressed="false" data-current="false" class="justify-start">
    <svg data-icon="Decisions">
    </svg>section:Decisions<span class="ml-auto text-xs text-muted-foreground tabular-nums">3</span>
    </button>
    <div role="group" aria-label="filters" class="scrollbar-sleek flex gap-1.5 overflow-x-auto px-4 pb-3">
    <button type="button" aria-pressed="false" class="shrink-0 rounded-full focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-teal-600">
    <span class="flex h-8 items-center gap-1.5 rounded-full border px-3 text-sm transition-colors border-border hover:bg-accent">status:all<span class="tabular-nums text-muted-foreground">3</span>
    </span>
    </button>
    <button type="button" aria-pressed="true" class="shrink-0 rounded-full focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-teal-600">
    <span class="flex h-8 items-center gap-1.5 rounded-full border px-3 text-sm transition-colors border-transparent bg-teal-800 font-medium text-white dark:bg-teal-300 dark:text-teal-950">
    <svg data-icon="needs" class="size-4">
    </svg>status:needs<span class="tabular-nums">2</span>
    </span>
    </button>
    <button type="button" aria-pressed="false" class="shrink-0 rounded-full focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-teal-600">
    <span class="flex h-8 items-center gap-1.5 rounded-full border px-3 text-sm transition-colors border-border hover:bg-accent">
    <svg data-icon="stopped" class="size-4 text-foreground">
    </svg>status:stopped<span class="tabular-nums text-muted-foreground">1</span>
    </span>
    </button>
    <button type="button" aria-pressed="false" class="shrink-0 rounded-full focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-teal-600">
    <span class="flex h-8 items-center gap-1.5 rounded-full border px-3 text-sm transition-colors border-border hover:bg-accent">
    <svg data-icon="waiting" class="size-4 text-blue-700 dark:text-blue-300">
    </svg>status:waiting<span class="tabular-nums text-muted-foreground">0</span>
    </span>
    </button>
    <button type="button" aria-pressed="false" class="shrink-0 rounded-full focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-teal-600">
    <span class="flex h-8 items-center gap-1.5 rounded-full border px-3 text-sm transition-colors border-border hover:bg-accent">
    <svg data-icon="going" class="size-4 text-teal-700 dark:text-teal-300">
    </svg>status:going<span class="tabular-nums text-muted-foreground">0</span>
    </span>
    </button>
    </div>
    <p role="status" class="flex flex-wrap items-center gap-2 p-3 text-sm wrap-anywhere text-muted-foreground">noMatch <button type="button" data-look="outline sm">reset</button>
    <button type="button" data-look="outline ">retry</button>
    </p>"
  `)

  // The phone's own cards come after the asks and before the projects, and move nothing else.
  const own = '<i>own</i>'
  const withOwn = renderToStaticMarkup(overview(<i>own</i>))
  expect(withOwn.replace(own, '')).toBe(renderToStaticMarkup(overview()))
  expect(withOwn).toMatch(/<\/section><i>own<\/i><h3 /)
})
