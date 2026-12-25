// HQ+'s feed: the filter its keys ask for, whether a row shows in a room, and ⌘F over its words.
import { isIncomingReview } from './hq-incoming-review'
import { HQ_PLUS_ANY_ROOM, type HqPlusCard, type HqPlusLogItem } from './hq-plus-log'

/** What a feed key asks for; the Board turns it into its project filter. */
export type HqPlusFeedFilter = 'all' | 'move' | 'waits' | 'chats' | 'inbox'

/** Whether a row shows in the room the owner picked (null: every room). Custom build
 *  (hq-plus-room-approve, owner 12.11): a held Approve shows in every room — its call names a chat's
 *  folder, not a room, so in a room it was in «All» and the bell only while its agent waited on it. So
 *  does a held message no room claims. */
export function hqPlusInRoom(item: HqPlusLogItem, room: string | null): boolean {
  return (
    !room ||
    item.room === room ||
    (item.kind === 'card' &&
      ((item.type === 'approve' && item.open) ||
        (item.room === HQ_PLUS_ANY_ROOM && isIncomingReview(item.inbox))))
  )
}

/** The bell items a card stands for: a conversation folds several, and keeps older requests by id. */
export function hqPlusBellIdsOf(card: HqPlusCard): string[] {
  return [
    ...(card.inbox ? [card.inbox.id] : []),
    ...(card.conversation?.earlierRequests ?? []),
    ...(card.conversation?.parts ?? []).flatMap(hqPlusBellIdsOf)
  ]
}

/** The room to be in to see what was asked for: the chosen one if it shows there, else its own; every
 *  room (null) when it was not found or its room is not one of `rooms` (`_unassigned`, a removed one). */
export function hqPlusRoomToShow(
  chosen: string | null,
  found: { room: string | null; shown: boolean } | null,
  rooms: readonly { slug: string }[]
): string | null {
  if (found?.shown) {
    return chosen
  }
  return rooms.find((room) => room.slug === found?.room)?.slug ?? null
}

/** Custom build (hq-plus-ui-v4): ⌘F over the feed — its words, project, thread and the person it names. */
export function hqPlusMatchesSearch(
  item: HqPlusLogItem,
  query: string,
  personName: (personId: string) => string | null
): boolean {
  const needle = query.trim().toLocaleLowerCase()
  if (!needle) {
    return false
  }
  const person =
    item.kind === 'card' && item.entry?.personId ? personName(item.entry.personId) : null
  const words =
    item.kind === 'me'
      ? [item.text]
      : item.kind === 'line'
        ? [item.title, item.body ?? '', ...(item.earlier ?? []).map((turn) => turn.title)]
        : [
            item.title,
            item.body ?? '',
            item.report?.ask ?? '',
            ...(item.conversation?.messages ?? []).map((message) => message.text)
          ]
  return [...words, item.project ?? '', item.address ?? '', person ?? ''].some((text) =>
    text.toLocaleLowerCase().includes(needle)
  )
}
