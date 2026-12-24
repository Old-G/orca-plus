// Custom build (phone-close, T35): the chats × was pressed on, kept off every HQ+ view from the press.
// The Mac publishes its list a moment after it closes a tab, so an early reread still names the chat.
import type { HqBoardProject, HqBoardWire } from '../../../src/shared/hq-board-wire'
import type { HqChatWireItem, HqChatWireList } from '../../../src/shared/hq-chat-wire'
import { hqPlusPhoneChatTabId } from './hq-plus-phone-map'

/** How long after a close the Mac's list may still be the one from before it. */
export const HQP_CLOSE_SETTLE_MS = 3_000
/** A Mac still listing the chat this long after its close reopened it: an idle one publishes no more. */
const HQP_CLOSE_TRUST_MS = 60_000

export type HqpClosedChat =
  | { state: 'closing' }
  /** `after`: the first list read once the close had settled; only a later one can prove a reopen. */
  | { state: 'closed'; at: number; after: number | null; gone: boolean }
export type HqpClosedChats = ReadonlyMap<string, HqpClosedChat>

export type HqpChatListRead = { list: HqChatWireList | null; startedAt: number }

/** The rows one × takes: a terminal's split panes share the tab it closes. */
export function hqpChatsOfTab(chats: readonly HqChatWireItem[], chat: HqChatWireItem): string[] {
  const tabId = hqPlusPhoneChatTabId(chat)
  const together = chats.filter(
    (item) =>
      item.worktreeId === chat.worktreeId && tabId !== null && hqPlusPhoneChatTabId(item) === tabId
  )
  return [...new Set([chat.key, ...together.map((item) => item.key)])]
}

/** What stays hidden after a read: a chat the Mac still lists once the close settled was reopened. */
export function settleHqpClosedChats(
  closed: HqpClosedChats,
  read: HqpChatListRead
): HqpClosedChats {
  const { list, startedAt } = read
  if (closed.size === 0 || !list) {
    return closed
  }
  const listed = new Set(list.items.map((item) => item.key))
  const onBoard = new Set(
    (list.board?.rooms ?? []).flatMap((room) => [
      ...[...room.active, ...room.other].flatMap((project) =>
        project.runs.flatMap((run) => run.rows.map((row) => row.key))
      ),
      ...room.loose.map((row) => row.key),
      ...(room.work?.runs ?? []).flatMap((run) => run.rows.map((row) => row.key))
    ])
  )
  const next = new Map(closed)
  for (const [key, entry] of closed) {
    if (entry.state === 'closing' || startedAt < entry.at) {
      continue
    }
    if (!listed.has(key)) {
      if (!onBoard.has(key)) {
        next.delete(key)
      } else if (!entry.gone) {
        next.set(key, { ...entry, gone: true })
      }
    } else if (
      entry.gone ||
      (entry.after !== null && list.publishedAt > entry.after) ||
      startedAt >= entry.at + HQP_CLOSE_TRUST_MS
    ) {
      next.delete(key)
    } else if (entry.after === null && startedAt >= entry.at + HQP_CLOSE_SETTLE_MS) {
      next.set(key, { ...entry, after: list.publishedAt })
    }
  }
  return next.size === closed.size && [...next].every(([key, entry]) => closed.get(key) === entry)
    ? closed
    : next
}

/** The Mac's Board without the closed chats, and without the runs and projects they leave empty. */
export function hqpBoardWithout(board: HqBoardWire, closed: HqpClosedChats): HqBoardWire {
  const open = <T extends { key: string }>(rows: T[]): T[] =>
    rows.filter((row) => !closed.has(row.key))
  const openRuns = <T extends { key: string }, R extends { rows: T[] }>(
    runs: (R & { rows: T[] })[]
  ): R[] =>
    runs.flatMap((run) => {
      const rows = open(run.rows)
      return rows.length > 0 || run.rows.length === 0 ? [{ ...run, rows }] : []
    })
  const projects = (list: HqBoardProject[]): HqBoardProject[] =>
    list.flatMap((project) => {
      const runs = openRuns(project.runs)
      return runs.length > 0 || project.runs.length === 0 ? [{ ...project, runs }] : []
    })
  return {
    ...board,
    rooms: board.rooms.map((room) => ({
      ...room,
      active: projects(room.active),
      other: projects(room.other),
      loose: open(room.loose),
      ...(room.work
        ? {
            work: {
              ...room.work,
              needsYou: open(room.work.needsYou),
              runs: openRuns(room.work.runs)
            }
          }
        : {})
    }))
  }
}

/** Why the Mac kept the chat, in the owner's words. */
export function hqpCloseRefusal(error: { code?: string; message?: string } | null): string {
  const said = `${error?.code ?? ''} ${error?.message ?? ''}`
  if (said.includes('tab_not_found')) {
    return 'it is not open there'
  }
  if (said.includes('runtime_unavailable')) {
    return 'Orca+ there is still loading'
  }
  if (said.includes('structured_agent_session_unsupported')) {
    return 'this phone cannot manage that agent’s chats'
  }
  if (said.includes('forbidden')) {
    return 'this phone may not close chats'
  }
  return error?.message?.trim() || 'it refused the close'
}
