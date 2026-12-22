// Which chats hold a message of some kind, asked across the whole store.
import type Database from '../../sqlite/sync-database'

/** Custom build (hq-stopped-line, owner 22.12): the chats the owner typed in, at this computer or on a phone.
 *  A teammate's device says `own: false`; a brief, a Lead's or a router's message is by an agent or unsigned. */
export function readOwnerTypedChats(
  db: Database.Database,
  sessionIds: readonly string[]
): string[] {
  const typed = db.prepare(`SELECT 1 FROM journal_chat_state c
    JOIN journal_items i INDEXED BY journal_items_user_message
      ON i.session_id=c.session_id AND i.epoch=c.epoch
    WHERE c.session_id=? AND i.hidden=0 AND i.kind='message' AND i.message_role='user'
      AND (json_extract(i.payload_json,'$.body.typedBy.by')='host'
        OR (json_extract(i.payload_json,'$.body.typedBy.by')='device'
          AND json_extract(i.payload_json,'$.body.typedBy.own') IS NOT 0))
    LIMIT 1`)
  return sessionIds.filter((id) => typed.get(id) !== undefined)
}

/** Chats whose current history holds a message by this id, sent or queued. No index leads with it:
 *  callers read this once per run Orca lost track of, never per message. */
export function readMessageChats(db: Database.Database, messageId: string): string[] {
  const current = 'JOIN journal_chat_state c ON c.session_id=r.session_id AND c.epoch=r.epoch'
  return db
    .prepare(
      `SELECT r.session_id FROM journal_submission_attempts r ${current} WHERE r.message_id=?1 AND r.current=1
      UNION SELECT r.session_id FROM journal_queue_cards r ${current} WHERE r.message_id=?1`
    )
    .all(messageId)
    .map((row) => String(row.session_id))
}
