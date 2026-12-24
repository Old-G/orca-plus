import type { OgeEvent } from '../../kernel/contract'
import type { OgeMigration } from '../../kernel/part'
import type { OgeTx } from '../../store/oge-tx'
import { findAddress, type Address, type AddressTrust } from './find-address'
import type { TraceKind } from './address-traces'

export const ADDRESS_MIGRATIONS: readonly OgeMigration[] = [
  {
    version: 1,
    sql: `
CREATE TABLE address_first (
  message_id TEXT PRIMARY KEY, trust TEXT NOT NULL CHECK (trust IN ('exact', 'hint', 'sort')), chat TEXT,
  work_id TEXT, trace TEXT, record TEXT, via TEXT, at INTEGER NOT NULL) WITHOUT ROWID;`
  }
]

const SINCE = 'address:since'

/** Answers every new incoming message once, with the chats as they are when it comes in. */
export function answerNew(events: readonly OgeEvent[], tx: OgeTx): void {
  // Why: the first pass reads months of old messages, and today's chats say nothing about those days.
  let since = tx.state<number>(SINCE)
  if (since === null) {
    since = tx.now()
    tx.setState(SINCE, since)
  }
  for (const event of events) {
    if (event.kind !== 'message.added') {
      continue
    }
    const message = tx.get('message', event.entityId)
    if (message?.direction !== 'in' || Number(message.at) < since) {
      continue
    }
    const { trust, chat, work, trace, record, via } = findAddress(tx, event.entityId)
    tx.all(
      'INSERT OR IGNORE INTO address_first VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      event.entityId,
      trust,
      chat,
      work,
      trace,
      record,
      via,
      tx.now()
    )
    tx.event('address.found', 'message', event.entityId, { trust, chat, work, trace, record, via })
  }
}

/** What was answered when the message came; `findAddress` tells who it would be now. */
export function firstAddress(tx: OgeTx, messageId: string): (Address & { at: number }) | null {
  const row = tx.all('SELECT * FROM address_first WHERE message_id = ?', messageId)[0]
  return row
    ? {
        trust: row.trust as AddressTrust,
        chat: row.chat as string | null,
        work: row.work_id as string | null,
        trace: row.trace as TraceKind | null,
        record: row.record as string | null,
        via: row.via as Address['via'],
        askFirst: true,
        at: Number(row.at)
      }
    : null
}
