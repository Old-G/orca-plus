// Custom build (hq-plus-views): Headquarters' «Needs a decision» zone: up to three asks and the way to the rest.
import type { JSX } from 'react'
import type { HeadquartersCard } from '../hq-headquarters'
import { overviewProjectName, type OverviewAsk, type OverviewProject } from '../hq-overview'
import { headquartersFocus, headquartersTones, type HeadquartersIcons } from './HeadquartersFilters'
import { ageLabel, type HeadquartersWords } from './headquarters-copy'
import { hqPlusClasses } from './hq-plus-look'

export function HeadquartersAsks({
  asks,
  total,
  projects,
  current,
  onPick,
  onAll,
  now,
  words,
  icons
}: {
  current: string | null
  onPick: (card: HeadquartersCard, trigger: HTMLButtonElement) => void
  now: number
  words: HeadquartersWords
  icons: HeadquartersIcons
  asks: OverviewAsk[]
  total: number
  projects: OverviewProject[]
  onAll: () => void
}): JSX.Element | null {
  if (!asks.length) {
    return null
  }
  return (
    <section aria-labelledby="hq-overview-asks" className="mb-5">
      <div className="mb-2 flex items-center gap-2 px-1">
        <h3 id="hq-overview-asks" className="text-sm font-semibold">
          {words.asks}
        </h3>
        {total > asks.length && (
          <button
            type="button"
            onClick={onAll}
            className={hqPlusClasses(
              'ml-auto shrink-0 rounded px-1 hover:bg-accent',
              headquartersFocus
            )}
          >
            <span className="inline-flex items-center gap-1 text-sm font-medium text-teal-800 dark:text-teal-300">
              {words.allAsks} {total}
              <icons.folded aria-hidden="true" className="size-4" />
            </span>
          </button>
        )}
      </div>
      <div
        className={hqPlusClasses(
          'grid gap-2',
          asks.length === 3 ? '@2xl:grid-cols-3' : asks.length === 2 && '@xl:grid-cols-2'
        )}
      >
        {asks.map(({ card, text, reason, at }) => {
          const project = projects.find((item) => item.rows.includes(card))
          // The optional asker is a chat session id. Only waitingOn names a person.
          const person =
            reason === 'answer' ? card.questions.find((q) => q.pending)?.waitingOn : null
          return (
            <button
              key={card.workId}
              type="button"
              aria-pressed={current === card.workId}
              data-current={current === card.workId}
              title={text}
              onClick={(event) => onPick(card, event.currentTarget)}
              className={hqPlusClasses(
                'flex min-w-0 flex-col gap-1.5 rounded-lg border',
                current !== card.workId && 'border-amber-500/35 bg-amber-500/5',
                'p-3 text-left transition-colors hover:bg-amber-500/10',
                headquartersFocus,
                current === card.workId && 'border-amber-500 bg-amber-500/10'
              )}
            >
              <span className="flex w-full min-w-0 items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <icons.needs
                  aria-hidden="true"
                  className={hqPlusClasses('size-4 shrink-0', headquartersTones.needs)}
                />
                <span className="truncate">{overviewProjectName(card) || words.noProject}</span>
                {project?.area && (
                  <span className="max-w-[45%] shrink-0 wrap-anywhere">{project.area}</span>
                )}
                <span className="ml-auto shrink-0 tabular-nums">{ageLabel(at, now, words)}</span>
              </span>
              <span className="text-base leading-snug font-semibold wrap-anywhere">{text}</span>
              {reason !== 'decision' && (
                <span className="mt-auto w-full truncate text-xs text-muted-foreground">
                  {[words.reasons[reason], person].filter(Boolean).join(' · ')}
                </span>
              )}
            </button>
          )
        })}
      </div>
    </section>
  )
}
