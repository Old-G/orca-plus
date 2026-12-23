// Which chats hold a message of some kind, asked across the whole store.
import type Database from '../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { hydrateJournalTextTail } from './journal-text-tail'
import { rootAssistantProse } from '../../../shared/agent-session/requests/structured-agent-session-assistant-prose'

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

/** Custom build (T23 23.12): the chats whose first message the owner typed, so he opened them himself. A brief,
 *  an automation's or a router's first message is unsigned; he may still write in such a chat later. */
export function readOwnerOpenedChats(
  db: Database.Database,
  sessionIds: readonly string[]
): string[] {
  const first = db.prepare(`SELECT json_extract(i.payload_json,'$.body.typedBy.by') AS by_whom,
      json_extract(i.payload_json,'$.body.typedBy.own') AS own FROM journal_chat_state c
    JOIN journal_items i INDEXED BY journal_items_user_message
      ON i.session_id=c.session_id AND i.epoch=c.epoch
    WHERE c.session_id=? AND i.hidden=0 AND i.kind='message' AND i.message_role='user'
    ORDER BY i.sequence,i.sequence_index,i.ordinal LIMIT 1`)
  return sessionIds.filter((id) => {
    const row = first.get(id)
    return row?.by_whom === 'host' || (row?.by_whom === 'device' && row.own !== 0)
  })
}

/** Custom build (hq-stopped-line): each chat's last answer, whole: its status keeps 200 characters of it.
 *  As there, a chat whose last message got no answer has none. */
export function readLastAnswers(
  db: Database.Database,
  sessionIds: readonly string[]
): [sessionId: string, answer: string][] {
  const newest = (what: string) =>
    db.prepare(`SELECT c.epoch,i.payload_json,i.sequence FROM journal_chat_state c
    JOIN journal_items i ON i.session_id=c.session_id AND i.epoch=c.epoch
    WHERE c.session_id=? AND i.hidden=0 AND i.root=1 AND ${what}
    ORDER BY i.sequence DESC,i.sequence_index DESC,i.ordinal DESC LIMIT 1`)
  const answered = newest(
    "i.message_role='assistant' AND i.command_entry=0 AND i.assistant_prose=1"
  )
  const asked = newest('i.prompt=1')
  return sessionIds.flatMap((id): [string, string][] => {
    const answer = answered.get(id)
    const prompt = answer && asked.get(id)
    if (!answer || (prompt && Number(prompt.sequence) > Number(answer.sequence))) {
      return []
    }
    const item: AgentJournalRenderItem = JSON.parse(String(answer.payload_json))
    const text = rootAssistantProse(
      hydrateJournalTextTail(db, [id, String(answer.epoch)], item)
    ).trim()
    return text ? [[id, text]] : []
  })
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
