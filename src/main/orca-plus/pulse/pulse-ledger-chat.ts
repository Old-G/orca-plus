// Custom build (hq-request-ledger): which chat holds a conversation — the one it was taken into from
// a card, or the one that wrote there last — so an answer finds its chat by itself.
import type { HqLedgerSignal } from '../../../shared/hq-ledger'
import type { PulseCore } from './pulse-core'

/** The chat a conversation was taken into; later messages of its thread belong with it. */
export function setConversationChat(core: PulseCore, key: string, sessionId: string): void {
  core.db.prepare('UPDATE conversations SET session_id = ? WHERE key = ?').run(sessionId, key)
}

/** Custom build (Codex 02.12): the chat that last posted in a conversation through its provider — a sent
 *  message whose link starts with `linkPrefix` (an MR's own URL, so its host too); null when none did.
 *  A forward into a chat (no link) or a chat set on the conversation by a guess is no proof. */
export function conversationWriterOf(
  core: PulseCore,
  key: string,
  linkPrefix: string
): string | null {
  if (!linkPrefix) {
    return null
  }
  const row = core.db
    .prepare(
      `SELECT m.session_id FROM conversation_messages m JOIN conversations c ON c.id = m.conversation_id
        WHERE c.key = ? AND m.direction = 'out' AND m.session_id IS NOT NULL
          AND substr(m.link, 1, length(?)) = ?
        ORDER BY m.at DESC, m.ts DESC LIMIT 1`
    )
    .get(key, linkPrefix, linkPrefix)
  return typeof row?.session_id === 'string' && row.session_id ? row.session_id : null
}

/** Custom build (hq-mr-comments, T14): the chat a conversation goes with, only when none holds it yet —
 *  a ClickUp task named in an MR's title keeps the chat that last wrote in it or the owner chose. */
export function setConversationChatIfNone(core: PulseCore, key: string, sessionId: string): void {
  core.db
    .prepare('UPDATE conversations SET session_id = ? WHERE key = ? AND session_id IS NULL')
    .run(sessionId, key)
}

/** Call inside the ingest, for a message an agent sent: the message keeps its chat and approval and
 *  an empty conversation project takes the sender's — also when a reader had put the same message
 *  in first. The chat holds the conversation only when this is its newest owner message, so a late
 *  report of an older send does not take it from the chat that wrote after. */
export function noteSendingChat(
  core: PulseCore,
  conversationId: string,
  signal: HqLedgerSignal
): void {
  core.db
    .prepare(
      `UPDATE conversation_messages SET session_id = COALESCE(session_id, ?),
         decision_id = COALESCE(decision_id, ?) WHERE conversation_id = ? AND ts = ?`
    )
    .run(signal.sessionId ?? null, signal.decisionId ?? null, conversationId, signal.ts)
  if (signal.project) {
    core.db
      .prepare('UPDATE conversations SET project = COALESCE(project, ?) WHERE id = ?')
      .run(signal.project, conversationId)
  }
  if (!signal.sessionId) {
    return
  }
  const own = core.db
    .prepare('SELECT at FROM conversation_messages WHERE conversation_id = ? AND ts = ?')
    .get(conversationId, signal.ts)
  const at = own ? Number(own.at) : signal.at
  core.db
    .prepare(
      `UPDATE conversations SET session_id = ? WHERE id = ? AND NOT EXISTS (
         SELECT 1 FROM conversation_messages m WHERE m.conversation_id = ? AND m.direction = 'out'
            AND (m.at > ? OR (m.at = ? AND m.ts > ?)))`
    )
    .run(signal.sessionId, conversationId, conversationId, at, at, signal.ts)
}

/** Custom build (hq-ledger-context): when a conversation's newest message was; 0 for none. */
export function conversationLastAt(core: PulseCore, conversationId: string): number {
  const row = core.db.prepare('SELECT last_at FROM conversations WHERE id = ?').get(conversationId)
  return Number(row?.last_at ?? 0)
}
