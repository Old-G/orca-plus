import type { OgeTx } from '../../store/oge-tx'
import { isOpenChat } from '../works/live-chat'
import { isOwnWork } from '../works/work-of-chat'

/** The room above all others: it sees every work, and leads of any room's work sit in it. */
export const EVERY_ROOM = '_all'

/** What one room may see of one work. */
export type WorkView = {
  work: string
  /** Chats of a third room carry this work too, so its plan speaks of things this room must not see. */
  mixed: boolean
  /** May this room see a record written by `chat`? Null: nobody knows which chat wrote it. */
  sees: (chat: string | null) => boolean
}

/** The room Orca+ keeps for this chat; null when OGE does not know the chat or its room. */
export const roomOfChat = (tx: OgeTx, chat: string): string | null => {
  const room = tx.all('SELECT room FROM works_origin WHERE chat = ?', chat)[0]?.room
  return typeof room === 'string' ? room : null
}

/** The work as `room` sees it; null when it is none of that room's business. */
export function viewWork(tx: OgeTx, work: string, room: string): WorkView | null {
  if (room === EVERY_ROOM) {
    return { work, mixed: false, sees: () => true }
  }
  const rooms = tx
    .all(
      `SELECT DISTINCT o.room FROM works_chat c LEFT JOIN works_origin o ON o.chat = c.chat WHERE c.work_id = ?`,
      work
    )
    .map((row) => row.room)
  const planRoom = tx.all('SELECT room FROM works_plan WHERE work_id = ?', work)[0]?.room
  if (planRoom !== room && !rooms.includes(room)) {
    return null
  }
  // Why an unknown room counts as a third one: a guess here would show what must stay hidden.
  const mixed =
    rooms.some((other) => other !== room && other !== EVERY_ROOM) ||
    (typeof planRoom === 'string' && planRoom !== room && planRoom !== EVERY_ROOM)
  const sees = (chat: string | null): boolean => {
    const from = chat === null ? null : roomOfChat(tx, chat)
    return from === room || (!mixed && (chat === null || from === EVERY_ROOM))
  }
  return { work, mixed, sees }
}

const holdsAnything = (tx: OgeTx, work: string): boolean =>
  ['chat', 'wait', 'approval', 'message'].some(
    (table) => tx.all(`SELECT 1 FROM ${table} WHERE work_id = ? LIMIT 1`, work).length > 0
  )

/** Finds a work by its id, its plan's name, or a chat (id or address). Another room's work is not found. */
export function findWork(tx: OgeTx, ref: string, room: string): WorkView | null {
  const plan = tx.all('SELECT id FROM work WHERE id = ?1 OR key = ?1 ORDER BY id = ?1 DESC', ref)[0]
    ?.id
  if (plan) {
    return viewWork(tx, String(plan), room)
  }
  if (isOwnWork(ref)) {
    return holdsAnything(tx, ref) ? viewWork(tx, ref, room) : null
  }
  // Why only this room's chats: two rooms may hold a chat of one address.
  const chats = tx
    .all(
      `SELECT c.id, c.state, c.closed_at, w.work_id FROM chat c JOIN works_chat w ON w.chat = c.id
       WHERE c.id = ?1 OR c.address = ?1 ORDER BY c.opened_at DESC, c.id`,
      ref
    )
    .filter((row) => room === EVERY_ROOM || roomOfChat(tx, String(row.id)) === room)
  const chat = chats.find((row) => isOpenChat(tx, row)) ?? chats[0]
  return chat ? viewWork(tx, String(chat.work_id), room) : null
}
