// HQ+'s feed: the filter its keys ask for, whether a row shows in a room, and ⌘F over its words.
import type { HqPlusLogItem } from './hq-plus-log'

/** What a feed key asks for; the Board turns it into its project filter. */
export type HqPlusFeedFilter = 'all' | 'move' | 'waits' | 'chats' | 'inbox'

/** Whether a row shows in the room the owner picked (null: every room). Custom build
 *  (hq-plus-room-approve, owner 12.11): a held Approve shows in every room — its call names a chat's
 *  folder, not a room, so in a room it was in «All» and the bell only while its agent waited on it. */
export function hqPlusInRoom(item: HqPlusLogItem, room: string | null): boolean {
  return (
    !room || item.room === room || (item.kind === 'card' && item.type === 'approve' && item.open)
  )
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
