// Custom build (feed-subagents): who works under a chat, in its Headquarters row. Only the Mac's window knows
// this, so the phone page passes nothing and its rows stay as they are.
import type { JSX } from 'react'
import type { HeadquartersCard } from '../hq-headquarters'
import { headquartersFocus, headquartersTones, type HeadquartersIcons } from './HeadquartersFilters'
import { ageLabel, type HeadquartersWords } from './headquarters-copy'
import { hqPlusClasses } from './hq-plus-look'

const SHOWN = 3

export type HeadquartersSubagent = {
  id: string
  /** The chat it works in. */
  session: string
  name: string
  state: 'needs' | 'going' | 'done' | 'quiet'
  startedAt?: number
}
export type HeadquartersSubagentsView = {
  bySession: ReadonlyMap<string, readonly HeadquartersSubagent[]>
  more: (n: number) => string
}

export function HeadquartersSubagents({
  card,
  view,
  onPick,
  now,
  words,
  icons
}: {
  card: HeadquartersCard
  view: HeadquartersSubagentsView
  /** The row's own press: a subagent is entered from its chat. */
  onPick: (card: HeadquartersCard, trigger: HTMLButtonElement) => void
  now: number
  words: HeadquartersWords
  icons: HeadquartersIcons
}): JSX.Element | null {
  const sessions = new Set(card.lead ? [card.lead, ...card.members] : card.members)
  const all = [...sessions].flatMap((session) => view.bySession.get(session) ?? [])
  if (!all.length) {
    return null
  }
  // One that waits for the owner is never the one hidden under «more».
  const rows = [
    ...all.filter((item) => item.state === 'needs'),
    ...all.filter((item) => item.state !== 'needs')
  ]
  return (
    <div className="flex min-w-0 flex-col pb-1.5 pl-7 text-xs text-muted-foreground @sm:pl-17">
      {rows.slice(0, SHOWN).map((item) => {
        const Icon = icons[item.state]
        const tone = headquartersTones[item.state === 'done' ? 'quiet' : item.state]
        return (
          <button
            key={`${item.session}/${item.id}`}
            type="button"
            title={item.name}
            onClick={(event) => onPick(card, event.currentTarget)}
            className={hqPlusClasses(
              'flex w-full min-w-0 items-center gap-1.5 rounded-md px-1 py-0.5 pr-2 text-left transition-colors hover:bg-accent',
              headquartersFocus
            )}
          >
            <Icon aria-hidden="true" className={hqPlusClasses('size-3 shrink-0', tone)} />
            <span className="min-w-0 flex-1 truncate">{item.name}</span>
            {item.state === 'needs' && (
              <span className={hqPlusClasses('shrink-0 font-medium', tone)}>
                {words.statuses.needs}
              </span>
            )}
            {item.startedAt !== undefined && (
              <span className="shrink-0 tabular-nums">{ageLabel(item.startedAt, now, words)}</span>
            )}
          </button>
        )
      })}
      {rows.length > SHOWN && <span className="px-1 py-0.5">{view.more(rows.length - SHOWN)}</span>}
    </div>
  )
}
