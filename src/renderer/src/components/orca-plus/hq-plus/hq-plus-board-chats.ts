// Custom build (hq-plus-board-any-room, lead 03.12): the lead board's chats — the room's, and every chat
// under one of them by chat links, whatever room its project is in. Why: a Lead whose project has no room
// (HQ) shows in every room, but its workers sit in their projects' rooms; in another room the board showed
// the Lead with no workers.
import type { HqChatLinksResult } from '../../../../../shared/hq-chat-links'
import type { HqChatItem } from '../hq/hq-chat-list'
import { hqPlusChatTree } from './hq-plus-chat-tree'

/** A chat is in the room when its project's room is the room, or its project has none. */
export function hqPlusInRoom(
  item: HqChatItem,
  room: string | null,
  roomOfRepo: ReadonlyMap<string, string>
): boolean {
  return !room || (roomOfRepo.get(item.repoId) ?? room) === room
}

export function hqPlusBoardChats(input: {
  items: readonly HqChatItem[]
  room: string | null
  roomOfRepo: ReadonlyMap<string, string>
  links: HqChatLinksResult | null
}): HqChatItem[] {
  const { items, room, roomOfRepo, links } = input
  const inRoom = items.filter((item) => hqPlusInRoom(item, room, roomOfRepo))
  if (!room || !links || inRoom.length === items.length) {
    return inRoom
  }
  // Why (Codex 03.12): the same tree the board draws decides who is under whom — handoff lines, a
  // closed parent passing its children up — so inclusion and rendering agree.
  const keep = new Set(inRoom.map((item) => item.key))
  const marked: boolean[] = []
  for (const row of hqPlusChatTree(items, links)) {
    if (row.earlier) {
      // Why: an older chat of a line goes with the chat heading it.
      if (marked[row.depth]) {
        keep.add(row.item.key)
      }
      continue
    }
    marked.length = row.depth
    const mark =
      hqPlusInRoom(row.item, room, roomOfRepo) || (row.depth > 0 && marked[row.depth - 1] === true)
    marked.push(mark)
    if (mark) {
      keep.add(row.item.key)
    }
  }
  return items.filter((item) => keep.has(item.key))
}
