// Custom build (hq-plus-board-any-room, lead 03.12): the lead board's chats — the room's, and every chat
// under one of them by chat links, whatever room its project is in. Why: a Lead whose project has no room
// (HQ) shows in every room, but its workers sit in their projects' rooms; in another room the board showed
// the Lead with no workers.
import type { HqChatLinksResult } from '../../../../../shared/hq-chat-links'
import type { HqChatItem } from '../hq/hq-chat-list'
import { hqChatSessionId } from '../hq/hq-chat-cleanup'
import { hqPlusChatTree, hqPlusLineOf, hqPlusParentOfLine } from './hq-plus-chat-tree'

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
  isLead?: (item: HqChatItem) => boolean
  isProjectLead?: (item: HqChatItem) => boolean
}): HqChatItem[] {
  const { items, room, roomOfRepo, links } = input
  const inRoom = items.filter((item) => hqPlusInRoom(item, room, roomOfRepo))
  if (!room || !links || inRoom.length === items.length) {
    return inRoom
  }
  // Why (Codex 03.12): the same tree the board draws decides who is under whom — handoff lines, a
  // closed parent passing its children up — so inclusion and rendering agree. A line (its head and the
  // older chats after it) is on the board when any of its chats is in the room or it hangs under one.
  const keep = new Set(inRoom.map((item) => item.key))
  const rows = hqPlusChatTree(items, links, input.isLead, input.isProjectLead)
  const marked: boolean[] = []
  for (let at = 0; at < rows.length; at += 1) {
    const head = rows[at]
    if (head.earlier) {
      continue
    }
    let end = at + 1
    while (end < rows.length && rows[end].earlier) {
      end += 1
    }
    const line = rows.slice(at, end)
    marked.length = head.depth
    const mark =
      (head.depth > 0 && marked[head.depth - 1] === true) ||
      line.some((row) => hqPlusInRoom(row.item, room, roomOfRepo))
    marked.push(mark)
    if (mark) {
      for (const row of line) {
        keep.add(row.item.key)
      }
    }
  }
  // Why (Codex 04.12): the tree leaves out a line with no open workers; its chats still go as one line,
  // or closing the last worker drops a Lead's continuation from another room.
  const lineOf = hqPlusLineOf(links)
  const lineOfItem = (item: HqChatItem): string | null => {
    const sessionId =
      item.kind === 'chat' ? item.tab.entityId || hqChatSessionId(item.tab.id) : null
    return sessionId ? lineOf(sessionId) : null
  }
  const keptLines = new Set(
    items.flatMap((item) => {
      const line = keep.has(item.key) ? lineOfItem(item) : null
      return line ? [line] : []
    })
  )
  return items.filter((item) => {
    const line = lineOfItem(item)
    return keep.has(item.key) || (line !== null && keptLines.has(line))
  })
}

const MAX_HOPS = 64

/**
 * The board's sessions for «Closed · active today»: the room's, and closed chats linked under a chat on
 * the board — so a Lead's worker from another room closed from its card stays reopenable there.
 */
export function hqPlusBoardSessions<
  S extends { sessionId: string; workspace: string | null }
>(input: {
  sessions: readonly S[]
  room: string | null
  boardSessionIds: ReadonlySet<string>
  isProjectLead?: (session: S) => boolean
  links: HqChatLinksResult | null
}): S[] {
  const { sessions, room, boardSessionIds, links } = input
  if (!room) {
    return [...sessions]
  }
  // Why (Codex 04.12): handoff lines, as the tree draws them — a link on any chat of a line counts, and
  // a chat on the board stands for its whole line.
  const lineOf = hqPlusLineOf(links)
  const { parentOfLine } = hqPlusParentOfLine(links, lineOf)
  const boardLines = new Set([...boardSessionIds].map(lineOf))
  const independent = new Set(
    sessions.flatMap((session) =>
      input.isProjectLead?.(session) ? [lineOf(session.sessionId)] : []
    )
  )
  const underBoard = (sessionId: string): boolean => {
    let current = lineOf(sessionId)
    // Why (Codex r2): a closed continuation of a chat on the board is on the board's own line.
    if (boardLines.has(current)) {
      return true
    }
    const seen = new Set([current])
    for (let hop = 0; hop < MAX_HOPS; hop += 1) {
      if (independent.has(current)) {
        return false
      }
      const parent = parentOfLine.get(current)
      if (!parent) {
        return false
      }
      const up = lineOf(parent)
      if (boardLines.has(up)) {
        return true
      }
      if (seen.has(up)) {
        return false
      }
      seen.add(up)
      current = up
    }
    return false
  }
  return sessions.filter((session) => session.workspace === room || underBoard(session.sessionId))
}
