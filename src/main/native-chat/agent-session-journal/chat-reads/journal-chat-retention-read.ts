// Custom build (chat-retention): every chat's head — its archive mark, last activity and whether
// text still waits in its queue. No item is read.
import type Database from '../../../sqlite/sync-database'

export type JournalChatRetentionHead = {
  epoch: string | null
  lastSequence: number
  lastActivityAt: number
  queued: boolean
}

export function readJournalChatRetention(
  db: Database.Database,
  sessionIds: readonly string[] | null
): [sessionId: string, head: JournalChatRetentionHead][] {
  const only = sessionIds ? ' WHERE c.session_id IN (SELECT value FROM json_each(?))' : ''
  return db
    .prepare(`SELECT c.session_id, c.epoch, c.last_sequence, c.last_activity_at,
        EXISTS (SELECT 1 FROM journal_queue_cards q WHERE q.session_id=c.session_id
          AND q.epoch=c.epoch AND q.state IN ('waiting','returned')) AS queued
      FROM journal_chat_state c${only} ORDER BY c.session_id`)
    .all(...(sessionIds ? [JSON.stringify(sessionIds)] : []))
    .map((row) => [
      String(row.session_id),
      {
        epoch: row.epoch === null ? null : String(row.epoch),
        lastSequence: Number(row.last_sequence),
        lastActivityAt: Number(row.last_activity_at),
        queued: Number(row.queued) === 1
      }
    ])
}
