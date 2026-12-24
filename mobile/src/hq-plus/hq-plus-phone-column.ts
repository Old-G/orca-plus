// Custom build (hq-plus-views): what each block of the phone's Board column holds — the Mac's own split of
// the project feed, plus every open card the old phone Inbox showed and that split leaves out.
import { hqCardedNoteIds } from '../../../src/shared/hq-note-cards'
import { hqPlusNeedsOwner } from '../../../src/shared/hq-plus-kinds'
import type { HqPlusCard } from '../../../src/shared/hq-plus-log'
import type { HqFeedResult } from '../../../src/shared/hq-plus-screen'
import type { HqPlusProjectFeed } from '../../../src/shared/hq-plus-project-cards'
import { hqPlusProjectLine } from '../../../src/shared/hq-plus-project-lines'
import {
  hqPlusInboxInPart,
  hqPlusInboxQueue,
  type HqPlusInboxQueue,
  type HqPlusInboxRow
} from '../../../src/shared/hq-plus-inbox'

export type HqpColumnBlock = 'approve' | 'asks' | 'notes' | 'feed'

export type HqpPhoneColumn = Record<HqpColumnBlock, HqPlusInboxRow[]> & {
  queue: HqPlusInboxQueue
  projects: HqPlusProjectFeed['cards']
}

export function hqpColumnCard(row: HqPlusInboxRow): HqPlusCard | null {
  return row.type === 'ask' ? (row.chat.question?.card ?? null) : row.line.card
}

/** Every card a row stands for, by card id and by bell id: a conversation folds several into one. */
function idsOf(card: HqPlusCard | null): string[] {
  return card
    ? [
        card.id,
        ...(card.inbox ? [card.inbox.id] : []),
        ...(card.conversation?.earlierRequests ?? []),
        ...(card.conversation?.parts ?? []).flatMap(idsOf)
      ]
    : []
}

/** The day's read, and when the Mac answered the read the open cards come from. */
export type HqpDayRead = { feed: HqFeedResult; openAt: number }

/** What the day's read knows better: a card decided since, or a note its own card stands for. */
function hqpSettledSince(
  day: HqpDayRead | null | undefined,
  shown: ReadonlySet<string>
): (card: HqPlusCard) => boolean {
  if (!day) {
    return () => false
  }
  const notes = hqCardedNoteIds(day.feed.inbox.filter((item) => shown.has(item.id)))
  const newer = day.feed.now >= day.openAt
  const bells = new Set(day.feed.inbox.flatMap((item) => (item.doneAt ? [item.id] : [])))
  const entries = new Set(
    day.feed.entries.flatMap((entry) => (entry.status === 'open' ? [] : [entry.id]))
  )
  return (card) =>
    (card.type === 'wait' && !!card.entry?.refId && notes.has(card.entry.refId)) ||
    (newer && (card.inbox ? bells.has(card.inbox.id) : !!card.entry && entries.has(card.entry.id)))
}

export function hqpPhoneColumn(input: {
  /** Built with the «All» filter, as on the Mac. */
  dock: HqPlusProjectFeed
  /** Every open card of the room, newest first. */
  open: readonly HqPlusCard[]
  day?: HqpDayRead | null
}): HqpPhoneColumn {
  const queue = hqPlusInboxQueue(input.dock)
  const shown = new Set(queue.stream.flatMap((row) => idsOf(hqpColumnCard(row))))
  const part = (id: 'approve' | 'asks' | 'notes'): HqPlusInboxRow[] =>
    queue.stream.filter((row) => hqPlusInboxInPart(row, id))
  const column: HqpPhoneColumn = {
    queue,
    projects: input.dock.cards,
    approve: part('approve'),
    asks: part('asks'),
    notes: part('notes'),
    feed: []
  }
  const settled = hqpSettledSince(input.day, shown)
  for (const card of input.open) {
    if (shown.has(card.id) || (card.inbox && shown.has(card.inbox.id)) || settled(card)) {
      continue
    }
    const line = hqPlusProjectLine(card)
    const type = card.type === 'approve' ? 'approve' : hqPlusNeedsOwner(card) ? 'move' : 'fyi'
    const row: HqPlusInboxRow = {
      type,
      at: type === 'fyi' ? line.at : line.since,
      line,
      slug: card.project ?? '',
      unsorted: !card.project
    }
    const block = (['approve', 'notes', 'asks'] as const).find((id) => hqPlusInboxInPart(row, id))
    column[block ?? 'feed'].push(row)
  }
  for (const block of ['approve', 'asks', 'notes', 'feed'] as const) {
    column[block].sort((a, b) => a.at - b.at)
  }
  return column
}

/** What goes with the cards whose answer is on its way: the same asks read as single cards, and their held messages. */
export function hqpLeaving(cards: readonly HqPlusCard[]) {
  const ids = new Set(cards.flatMap(idsOf))
  return {
    has: (card: HqPlusCard) => ids.has(card.id) || (!!card.inbox && ids.has(card.inbox.id)),
    drafts: new Set(
      cards.flatMap((card) => [
        card.inbox?.kind === 'outgoing-approval' ? card.inbox.refId : null,
        card.entry?.refKind === 'draft' ? card.entry.refId : null
      ])
    )
  }
}

/** The held message a card stands for and can decide here: its bell's, or one the Mac lists for this phone. */
export function hqpCardDraft(card: HqPlusCard, listed?: ReadonlySet<string>): string | null {
  if (card.inbox?.kind === 'outgoing-approval') {
    return card.inbox.refId
  }
  const draft = card.entry?.refKind === 'draft' ? card.entry.refId : null
  return draft && listed?.has(draft) ? draft : null
}

/** Held messages the block has no card for: a draft with its card there is that card. */
export function hqpColumnHeld<Item extends { draftId: string }>(
  column: HqpPhoneColumn,
  items: readonly Item[],
  listed: ReadonlySet<string>
): Item[] {
  const drafts = new Set(
    column.approve.map((row) => {
      const card = hqpColumnCard(row)
      return card && hqpCardDraft(card, listed)
    })
  )
  return items.filter((item) => !drafts.has(item.draftId))
}

/** Where a card stands: its block and the row that shows it, for a notification that opens it. */
export function hqpColumnFind(
  column: HqpPhoneColumn,
  card: string
): { block: HqpColumnBlock; row: string } | null {
  for (const block of ['approve', 'asks', 'notes', 'feed'] as const) {
    const row = column[block].find((entry) => idsOf(hqpColumnCard(entry)).includes(card))
    if (row) {
      return { block, row: hqpColumnRowId(row) }
    }
  }
  return null
}

export function hqpColumnRowId(row: HqPlusInboxRow): string {
  return row.type === 'ask' ? row.chat.key : row.line.id
}
