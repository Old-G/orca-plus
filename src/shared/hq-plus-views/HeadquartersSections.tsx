// Custom build (hq-plus-views): Headquarters' sections with their numbers, its heading, and what stands in for
// an empty list. The button and the search field are each side's own.
import type {
  ChangeEventHandler,
  ComponentType,
  JSX,
  KeyboardEventHandler,
  MouseEventHandler,
  ReactNode
} from 'react'
import type { HeadquartersSection } from '../hq-headquarters'
import type { HeadquartersIcons } from './HeadquartersFilters'
import type { HeadquartersWords } from './headquarters-copy'
import { hqPlusClasses } from './hq-plus-look'

export type HeadquartersButton = ComponentType<{
  size?: 'sm' | 'icon-xs'
  variant: 'ghost-inset' | 'outline' | 'ghost'
  'aria-label'?: string
  'aria-pressed'?: boolean
  'data-current'?: boolean
  className?: string
  onClick: MouseEventHandler<HTMLButtonElement>
  children: ReactNode
}>

export type HeadquartersInput = ComponentType<{
  className?: string
  'aria-label': string
  value: string
  placeholder: string
  onChange: ChangeEventHandler<HTMLInputElement>
  onKeyDown: KeyboardEventHandler<HTMLInputElement>
}>

export function HeadquartersSections({
  groups,
  section,
  counted,
  words,
  icons,
  Button,
  onPick
}: {
  groups: readonly { name: HeadquartersSection; rows: readonly unknown[] }[]
  section: HeadquartersSection
  /** The numbers show: the works were read. */
  counted: boolean
  words: HeadquartersWords
  icons: HeadquartersIcons
  Button: HeadquartersButton
  onPick: (section: HeadquartersSection) => void
}): JSX.Element {
  return (
    <>
      {groups.map(({ name, rows }) => {
        const Icon = icons[name]
        return (
          <Button
            key={name}
            size="sm"
            variant="ghost-inset"
            aria-pressed={name === section}
            data-current={name === section}
            className={hqPlusClasses(
              'justify-start',
              name === section && 'bg-accent text-accent-foreground'
            )}
            onClick={() => onPick(name)}
          >
            <Icon aria-hidden="true" />
            {words.sections[name]}
            {counted && (
              <span className="ml-auto text-xs text-muted-foreground tabular-nums">
                {rows.length}
              </span>
            )}
          </Button>
        )
      })}
    </>
  )
}

export function HeadquartersHeading({
  section,
  words,
  icons
}: {
  section: HeadquartersSection
  words: HeadquartersWords
  icons: HeadquartersIcons
}): JSX.Element {
  return (
    <h2 className="flex items-center gap-2 text-lg font-semibold tracking-tight">
      <icons.overview aria-hidden="true" className="size-5 text-teal-700 dark:text-teal-300" />
      {words.sections[section]}
    </h2>
  )
}

/** The section's name beside the search. */
export function HeadquartersBar({
  section,
  query,
  words,
  icons,
  Button,
  Input,
  onQuery,
  children
}: {
  section: HeadquartersSection
  query: string
  words: HeadquartersWords
  icons: HeadquartersIcons
  Button: HeadquartersButton
  Input: HeadquartersInput
  onQuery: (query: string) => void
  /** Before the heading: the Mac's Menu. */
  children?: ReactNode
}): JSX.Element {
  return (
    <div className="flex flex-wrap items-center gap-2 px-4 pt-4 pb-3">
      {children}
      <HeadquartersHeading section={section} words={words} icons={icons} />
      <div className="relative ml-auto max-w-sm min-w-0 flex-[1_1_10rem]">
        <Input
          className="h-8 pr-8"
          aria-label={words.search}
          value={query}
          placeholder={words.searchPlaceholder}
          onChange={(e) => onQuery(e.target.value)}
          onKeyDown={(e) => e.key === 'Escape' && onQuery('')}
        />
        {query && (
          <Button
            variant="ghost"
            size="icon-xs"
            className="absolute top-1 right-1"
            aria-label={words.clearSearch}
            onClick={() => onQuery('')}
          >
            <icons.clear />
          </Button>
        )}
      </div>
    </div>
  )
}

export function HeadquartersEmpty({
  notice,
  narrowed,
  section,
  words,
  Button,
  onReset,
  retry
}: {
  /** Why there is nothing to show, when it is not that nothing matches. */
  notice: string | null
  /** A search or a filter hides works. */
  narrowed: boolean
  section: HeadquartersSection
  words: HeadquartersWords
  Button: HeadquartersButton
  onReset: () => void
  retry?: () => void
}): JSX.Element {
  return (
    <p
      role="status"
      className="flex flex-wrap items-center gap-2 p-3 text-sm wrap-anywhere text-muted-foreground"
    >
      {notice ||
        (narrowed ? words.noMatch : section === 'Decisions' ? words.noDecisions : words.empty)}{' '}
      {!notice && narrowed && (
        <Button variant="outline" size="sm" onClick={onReset}>
          {words.reset}
        </Button>
      )}
      {retry && (
        <Button variant="outline" onClick={retry}>
          {words.retry}
        </Button>
      )}
    </p>
  )
}
