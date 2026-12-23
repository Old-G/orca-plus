import type { OgeTx } from '../../store/oge-tx'

const MAX_CHATS = 200
const ids = (tx: OgeTx, query: string, id: string): string[] =>
  tx.all(query, id).map((row) => String(row.id))

export const continuedBy = (tx: OgeTx, chat: string): string[] =>
  ids(tx, 'SELECT chat AS id FROM works_origin WHERE continues = ? ORDER BY at DESC, chat', chat)

export type ChatOrigin = { continues: string | null; launchedBy: string | null; at: number }

export function originOf(tx: OgeTx, chat: string): ChatOrigin | null {
  const row = tx.all('SELECT * FROM works_origin WHERE chat = ?', chat)[0]
  return row
    ? {
        continues: row.continues === null ? null : String(row.continues),
        launchedBy: row.launched_by === null ? null : String(row.launched_by),
        at: Number(row.at)
      }
    : null
}

/** The chat, then the chats it continues, nearest first. */
export function earlierOf(tx: OgeTx, chat: string): string[] {
  const chain = new Set([chat])
  for (let at: string | null = chat; at && chain.size < MAX_CHATS;) {
    at = originOf(tx, at)?.continues ?? null
    if (!at || chain.has(at)) {
      break
    }
    chain.add(at)
  }
  return [...chain]
}

/** One conversation handed from chat to chat: this chat, the earlier ones, then the later ones. */
export function chainOf(tx: OgeTx, chat: string): string[] {
  const chain = new Set(earlierOf(tx, chat))
  const queue = [...chain]
  for (let i = 0; i < queue.length && chain.size < MAX_CHATS; i++) {
    for (const next of continuedBy(tx, queue[i]!)) {
      if (!chain.has(next)) {
        chain.add(next)
        queue.push(next)
      }
    }
  }
  return [...chain]
}
