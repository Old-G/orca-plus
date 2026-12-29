// Which chats hold a message of some kind, asked across the whole store.
import type Database from '../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { hydrateJournalTextTail } from './text-tail/journal-text-tail'
import { hqDid } from '../../../shared/hq-status-line'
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

export type JournalLastAnswer = {
  text: string
  at: number
  /** What the same turn said before, when `text` only says whether the chat can close. */
  before?: string
}

const TURN_LOOK_BACK = 20

/** Custom build (hq-stopped-line): each chat's last answer, whole: its status keeps 200 characters of it.
 *  As there, a chat whose last message got no answer has none. One in `open` keeps the answer of its last
 *  turn that ended well: a turn that was cut off or failed said nothing. */
export function readLastAnswers(
  db: Database.Database,
  sessionIds: readonly string[],
  open: readonly string[]
): [sessionId: string, answer: JournalLastAnswer][] {
  const newest = (what: string) =>
    db.prepare(`SELECT c.epoch,i.payload_json,i.sequence,i.item_id,i.turn_item_id FROM journal_chat_state c
    JOIN journal_items i ON i.session_id=c.session_id AND i.epoch=c.epoch
    WHERE c.session_id=? AND i.hidden=0 AND i.root=1 AND ${what}
    ORDER BY i.sequence DESC,i.sequence_index DESC,i.ordinal DESC LIMIT 1`)
  const prose = "i.message_role='assistant' AND i.command_entry=0 AND i.assistant_prose=1"
  const answered = newest(prose)
  const stands = newest(`${prose} AND NOT EXISTS (SELECT 1 FROM journal_items t
      WHERE t.session_id=i.session_id AND t.epoch=i.epoch AND t.item_id=i.turn_item_id
        AND (t.lifecycle_state<>'completed' OR json_extract(t.payload_json,'$.body.outcome')='failure'))`)
  const asked = newest('i.prompt=1')
  const inTurn = db.prepare(`SELECT i.payload_json FROM journal_items i
    WHERE i.session_id=? AND i.epoch=? AND i.turn_item_id=? AND i.item_id<>?
      AND i.hidden=0 AND i.root=1 AND ${prose}
    ORDER BY i.sequence DESC,i.sequence_index DESC,i.ordinal DESC LIMIT ${TURN_LOOK_BACK}`)
  const textOf = (id: string, epoch: string, item: AgentJournalRenderItem) =>
    rootAssistantProse(hydrateJournalTextTail(db, [id, epoch], item)).trim()
  const kept = new Set(open)
  return sessionIds.flatMap((id): [string, JournalLastAnswer][] => {
    const answer = (kept.has(id) ? stands : answered).get(id)
    const prompt = answer && !kept.has(id) && asked.get(id)
    if (!answer || (prompt && Number(prompt.sequence) > Number(answer.sequence))) {
      return []
    }
    const item: AgentJournalRenderItem = JSON.parse(String(answer.payload_json))
    const epoch = String(answer.epoch)
    const text = textOf(id, epoch, item)
    if (!text) {
      return []
    }
    const before =
      answer.turn_item_id !== null && hqDid(text) === null
        ? inTurn
            .all(id, epoch, answer.turn_item_id, answer.item_id)
            .map((row) => textOf(id, epoch, JSON.parse(String(row.payload_json))))
            .find((said) => hqDid(said) !== null)
        : undefined
    return [[id, { text, at: item.observedAt, ...(before ? { before } : {}) }]]
  })
}
