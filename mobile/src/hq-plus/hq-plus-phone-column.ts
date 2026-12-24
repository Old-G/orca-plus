// Custom build (hq-plus-views): what each block of the phone's Board column holds — the Mac's own split of
// the project feed, plus every open card the old phone Inbox showed and that split leaves out.
import type { HqPlusCard } from '../../../src/shared/hq-plus-log'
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

export function hqpPhoneColumn(input: {
  /** Built with the «All» filter, as on the Mac. */
  dock: HqPlusProjectFeed
  /** Every open card of the room, newest first. */
  open: readonly HqPlusCard[]
  /** Cards that went by and wait for nobody. */
  fyi: ReadonlySet<string>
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
  for (const card of input.open) {
    if (shown.has(card.id) || (card.inbox && shown.has(card.inbox.id))) {
      continue
    }
    const line = hqPlusProjectLine(card)
    const type = card.type === 'approve' ? 'approve' : input.fyi.has(card.id) ? 'fyi' : 'move'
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

/** Held messages the block has no card for: a draft with its card there is that card. */
export function hqpColumnHeld<Item extends { draftId: string }>(
  column: HqpPhoneColumn,
  items: readonly Item[]
): Item[] {
  const drafts = new Set(
    column.approve.flatMap((row) => {
      const bell = hqpColumnCard(row)?.inbox
      // Why the kind: only such a card carries the review's buttons.
      return bell?.kind === 'outgoing-approval' ? [bell.refId] : []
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
