// Custom build (phone-hq): Headquarters on the phone page — the Mac's narrow layout from the Mac's own parts.
// Nothing of React Native here, so the desktop's tests can hold it against the Mac's screen.
import { useEffect, useMemo, useState, type ComponentProps, type JSX, type ReactNode } from 'react'
import {
  HQ_SECTIONS,
  worksFor,
  type HeadquartersCard,
  type HeadquartersSection
} from '../hq-headquarters'
import { overviewCounts, overviewFilter, type OverviewFilter } from '../hq-overview'
import type { HeadquartersWords } from './headquarters-copy'
import { HeadquartersFilters, type HeadquartersIcons } from './HeadquartersFilters'
import { HeadquartersProjects } from './HeadquartersOverview'
import {
  HeadquartersBar,
  HeadquartersEmpty,
  HeadquartersSections,
  type HeadquartersButton,
  type HeadquartersInput
} from './HeadquartersSections'
import { hqPlusClasses } from './hq-plus-look'

// What the Mac's Button and Input come out as; the parity test holds them together.
const buttonLooks = {
  'ghost-inset sm':
    "inline-flex shrink-0 items-center cursor-pointer text-sm font-medium whitespace-nowrap outline-none focus-visible:border-ring disabled:pointer-events-none disabled:opacity-50 aria-disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 hover:bg-accent hover:text-accent-foreground dark:hover:bg-accent/50 transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring h-8 gap-1.5 rounded-md px-3 has-[>svg]:px-2.5",
  'outline sm':
    "inline-flex shrink-0 items-center justify-center cursor-pointer text-sm font-medium whitespace-nowrap transition-[color,background-color,opacity] outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 aria-disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 border border-border bg-background text-foreground shadow-xs hover:border-muted-foreground/35 hover:bg-accent hover:text-accent-foreground dark:border-input dark:bg-input/30 dark:hover:bg-input/50 h-8 gap-1.5 rounded-md px-3 has-[>svg]:px-2.5",
  'ghost sm':
    "inline-flex shrink-0 items-center justify-center cursor-pointer text-sm font-medium whitespace-nowrap transition-[color,background-color,opacity] outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 aria-disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 hover:bg-accent hover:text-accent-foreground dark:hover:bg-accent/50 h-8 gap-1.5 rounded-md px-3 has-[>svg]:px-2.5",
  'outline default':
    "inline-flex shrink-0 items-center justify-center gap-2 rounded-md cursor-pointer text-sm font-medium whitespace-nowrap transition-[color,background-color,opacity] outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 aria-disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 border border-border bg-background text-foreground shadow-xs hover:border-muted-foreground/35 hover:bg-accent hover:text-accent-foreground dark:border-input dark:bg-input/30 dark:hover:bg-input/50 h-9 px-4 py-2 has-[>svg]:px-3",
  'ghost icon-xs':
    "inline-flex shrink-0 items-center justify-center gap-2 cursor-pointer text-sm font-medium whitespace-nowrap transition-[color,background-color,opacity] outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 aria-disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 hover:bg-accent hover:text-accent-foreground dark:hover:bg-accent/50 size-6 rounded-md [&_svg:not([class*='size-'])]:size-3"
}

export function HeadquartersPhoneButton({
  size,
  variant,
  className,
  ...rest
}: ComponentProps<HeadquartersButton>): JSX.Element {
  const look = `${variant} ${size ?? 'default'}`
  return (
    <button
      type="button"
      data-slot="button"
      data-variant={variant}
      data-size={size ?? 'default'}
      className={hqPlusClasses(buttonLooks[look as keyof typeof buttonLooks], className)}
      {...rest}
    />
  )
}

export function HeadquartersPhoneInput({
  className,
  ...rest
}: ComponentProps<HeadquartersInput>): JSX.Element {
  return (
    <input
      data-slot="input"
      dir="auto"
      autoCapitalize="none"
      autoCorrect="off"
      enterKeyHint="search"
      className={hqPlusClasses(
        'w-full min-w-0 appearance-none rounded-md border border-input bg-transparent px-3 py-1 text-base shadow-xs transition-[color,box-shadow] outline-none selection:bg-primary selection:text-primary-foreground file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 md:text-sm dark:bg-input/30 focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40',
        className
      )}
      {...rest}
    />
  )
}

/** The phone's own React Native parts, which keep their own type. */
export function HeadquartersPhoneOwn({ children }: { children: ReactNode }): JSX.Element {
  return <div className="hqp-phone-own">{children}</div>
}

const NO_CARDS: HeadquartersCard[] = []

export function HeadquartersPhone({
  cards,
  notice = null,
  retry,
  query,
  onQuery,
  current,
  drafts,
  onPick,
  now,
  words,
  icons,
  look,
  focused = 0,
  between,
  onTop,
  scroll
}: {
  cards: HeadquartersCard[]
  /** Why there are no works to show; `cards` are not drawn then. */
  notice?: string | null
  retry?: () => void
  query: string
  onQuery: (query: string) => void
  current: string | null
  drafts: { has: (session: string) => boolean }
  onPick: (card: HeadquartersCard, trigger: HTMLButtonElement) => void
  now: number
  words: HeadquartersWords
  icons: HeadquartersIcons
  /** The root's classes: HQ+ and its theme. */
  look: string
  /** Grows when a card of `between` is picked elsewhere: the screen goes back to where it is. */
  focused?: number
  /** The phone's own cards for this section and filter, or null. */
  between?: (section: HeadquartersSection, filter: OverviewFilter) => ReactNode
  /** Puts the list at its top. */
  onTop?: () => void
  /** The scrolled part, in the phone's own scroller. */
  scroll: (list: ReactNode) => ReactNode
}): JSX.Element {
  const [section, setSection] = useState<HeadquartersSection>('Feed')
  const [filter, setFilter] = useState<OverviewFilter>('all')
  const works = notice ? NO_CARDS : cards
  const groups = useMemo(
    () => HQ_SECTIONS.map((name) => ({ name, rows: worksFor(works, name, query) })),
    [works, query]
  )
  const matched = groups.find((group) => group.name === section)?.rows ?? NO_CARDS
  const counts = useMemo(() => overviewCounts(matched), [matched])
  const shown = useMemo(() => overviewFilter(matched, filter), [matched, filter])
  useEffect(() => {
    if (focused) {
      setSection('Feed')
      setFilter('all')
      onTop?.()
    }
  }, [focused, onTop])
  const search = (value: string) => {
    onQuery(value)
    onTop?.()
  }
  const filterBy = (value: OverviewFilter) => {
    setFilter(value)
    onTop?.()
  }
  const extra = notice ? null : (between?.(section, filter) ?? null)
  const shared = { words, icons }
  return (
    <div className={look}>
      <div className="flex h-full min-w-0 flex-col">
        <nav aria-label="Headquarters" className="scrollbar-sleek flex overflow-x-auto p-1">
          <HeadquartersSections
            groups={groups}
            section={section}
            counted={!notice}
            {...shared}
            Button={HeadquartersPhoneButton}
            onPick={(name) => {
              setSection(name)
              onTop?.()
            }}
          />
        </nav>
        <HeadquartersBar
          section={section}
          query={query}
          {...shared}
          Button={HeadquartersPhoneButton}
          Input={HeadquartersPhoneInput}
          onQuery={search}
        />
        {!notice && (
          <HeadquartersFilters {...shared} counts={counts} value={filter} onChange={filterBy} />
        )}
        {scroll(
          <>
            {!shown.length && !extra ? (
              <HeadquartersEmpty
                notice={notice}
                narrowed={!!query.trim() || filter !== 'all'}
                section={section}
                words={words}
                Button={HeadquartersPhoneButton}
                onReset={() => {
                  search('')
                  filterBy('all')
                }}
                retry={retry}
              />
            ) : null}
            <HeadquartersProjects
              cards={shown}
              asks={section === 'Feed' && filter === 'all' && !notice ? matched : null}
              onAllAsks={() => filterBy('needs')}
              between={extra && <HeadquartersPhoneOwn>{extra}</HeadquartersPhoneOwn>}
              section={section}
              current={current}
              drafts={drafts}
              onPick={onPick}
              now={now}
              {...shared}
            />
          </>
        )}
      </div>
    </div>
  )
}
