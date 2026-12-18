// Custom build (google-disconnect-forget): what HQ keeps of Google mail once the mailbox is
// disconnected, or once a mail thread has been quiet for 30 days — the conversation's own id, project,
// chat and times. The letters, subjects, senders, the model's gist and drafts, and a reply copied into
// a waiting are removed (Google Workspace AI Tools Addendum: no user data after a disconnect, no
// derived findings kept past 30 days).
import { LEDGER_DRAFT_EVENT } from './pulse-ledger-draft'
import type { PulseCore } from './pulse-core'

/** How long a quiet mail thread keeps its text. */
export const HQ_MAIL_KEEP_MS = 30 * 24 * 60 * 60_000

/** The title a forgotten mail thread shows in HQ's history. */
export const FORGOTTEN_MAIL_TITLE = 'Mail thread (removed)'

/** The title of a thread still going once its first letters are gone: the old one came from them. */
export const TRIMMED_MAIL_TITLE = 'Mail thread (older letters removed)'

/** Every ledger conversation of a Gmail thread is keyed `gmail:<thread id>`. */
const MAIL_KEY = 'gmail:%'

/** A waiting answered by a letter keeps that it was answered and when (`replied_at`), not the words. */
const FORGET_REPLY =
  'reply = NULL, reply_author = NULL, reply_author_id = NULL, reply_link = NULL, reply_ts = NULL'

/** The same words in the waiting's event snapshots (each carries the whole waiting). */
const FORGET_REPLY_EVENT = `payload = json_set(payload, '$.reply', NULL, '$.replyAuthor', NULL,
  '$.replyAuthorId', NULL, '$.replyLink', NULL, '$.replyTs', NULL)`

/** Waiting events whose snapshot holds an answer from `letters` (conversation id, ts). */
const answeredByEvents = (letters: string) =>
  `UPDATE events SET ${FORGET_REPLY_EVENT}
    WHERE entity = 'waiting' AND json_valid(payload)
      AND (entity_id, json_extract(payload, '$.replyTs')) IN
        (SELECT w.id, l.ts FROM waitings w JOIN (${letters}) l ON l.conversation_id = w.conversation_id)`

/** Router cards of a letter (hq-external-card) are keyed `hq-intake:gmail:<message id>`; the card holds the
 *  letter's text, subject and sender. */
const MAIL_CARD_KEY = 'hq-intake:gmail:%'

/** «Later → Notes» on a letter's card keeps a waiting with `source_ref` `slack:gmail:<message id>`. */
const MAIL_NOTE_REF = 'slack:gmail:%'

export type HqMailForgetResult = { conversations: number; messages: number; cards?: number }

/**
 * `before` absent: every mail thread (the mailbox was disconnected). `before` set: threads with nothing
 * since then are forgotten whole, and older letters leave the threads still going.
 */
export function forgetLedgerMail(core: PulseCore, before?: number): HqMailForgetResult {
  // Why: a deleted row's bytes otherwise stay in the file's free pages.
  core.db.pragma('secure_delete = ON')
  const result = core.transaction((): HqMailForgetResult => {
    core.db
      .prepare("DELETE FROM hq_external_checks WHERE provider='gmail' AND last_at < ?")
      .run(before ?? Number.MAX_SAFE_INTEGER)
    const quiet = core.db
      .prepare(
        before === undefined
          ? 'SELECT id, key FROM conversations WHERE key LIKE ?'
          : 'SELECT id, key FROM conversations WHERE key LIKE ? AND last_at < ?'
      )
      .all(...(before === undefined ? [MAIL_KEY] : [MAIL_KEY, before]))
      .map((row) => ({ id: String(row.id), key: String(row.key) }))
    let messages = 0
    for (const conversation of quiet) {
      messages += forgetConversation(core, conversation)
    }
    if (before !== undefined) {
      messages += forgetOldLetters(core, before)
    }
    return { conversations: quiet.length, messages, cards: forgetMailCards(core, before) }
  })
  if (result.conversations > 0 || result.messages > 0 || (result.cards ?? 0) > 0) {
    // Why: the WAL still holds the old pages until it is folded into the file.
    core.db.pragma('wal_checkpoint(TRUNCATE)')
  }
  return result
}

function forgetConversation(core: PulseCore, { id, key }: { id: string; key: string }): number {
  core.db
    .prepare(
      answeredByEvents(
        'SELECT conversation_id, ts FROM conversation_messages WHERE conversation_id = ?'
      )
    )
    .run(id)
  core.db
    .prepare(
      `UPDATE waitings SET ${FORGET_REPLY}
        WHERE conversation_id = ? AND reply_ts IN
          (SELECT ts FROM conversation_messages WHERE conversation_id = ?)`
    )
    .run(id, id)
  const messages = Number(
    core.db.prepare('DELETE FROM conversation_messages WHERE conversation_id = ?').run(id).changes
  )
  core.db
    .prepare("DELETE FROM events WHERE kind = ? AND entity = 'conversation' AND entity_id = ?")
    .run(LEDGER_DRAFT_EVENT, id)
  // Why keep the rows: they count how often a guess was right; the model's reason read the letter.
  const forgotten = `gmail-removed:${id}`
  core.db
    .prepare(
      'UPDATE attribution_log SET conversation_key = ?, why = NULL WHERE conversation_key = ?'
    )
    .run(forgotten, key)
  // Why: Done and project changes are logged under the thread's key, which names the Gmail thread.
  core.db
    .prepare("UPDATE events SET entity_id = ? WHERE entity = 'conversation' AND entity_id = ?")
    .run(forgotten, key)
  core.db
    .prepare(
      `UPDATE conversations SET key = ?, title = ?, state = 'done', state_why = NULL WHERE id = ?`
    )
    .run(forgotten, FORGOTTEN_MAIL_TITLE, id)
  core.emit('conversation.updated', 'conversation', id, { state: 'done', forgotten: true })
  return messages
}

/** Letters older than `before` in threads that are still going; the newest letter is never older. */
function forgetOldLetters(core: PulseCore, before: number): number {
  const old = `SELECT m.conversation_id, m.ts FROM conversation_messages m
                 JOIN conversations c ON c.id = m.conversation_id
                WHERE c.key LIKE ? AND m.at < ?`
  core.db.prepare(answeredByEvents(old)).run(MAIL_KEY, before)
  // Why: the title is the first letter's subject or the model's gist of it, and that letter is going.
  core.db
    .prepare(
      `UPDATE conversations SET title = ? WHERE id IN (SELECT conversation_id FROM (${old}))`
    )
    .run(TRIMMED_MAIL_TITLE, MAIL_KEY, before)
  core.db
    .prepare(
      `UPDATE waitings SET ${FORGET_REPLY}
        WHERE (conversation_id, reply_ts) IN (${old})`
    )
    .run(MAIL_KEY, before)
  return Number(
    core.db
      .prepare(`DELETE FROM conversation_messages WHERE (conversation_id, ts) IN (${old})`)
      .run(MAIL_KEY, before).changes
  )
}

/** Owner 10.12 (router cards): a letter's Router card goes whole, open or closed, and so does the Notes
 *  line «Later» made of it (it copies the letter) — each with its event snapshots; all of them on a
 *  disconnect, those older than `before` on the 30-day sweep. */
function forgetMailCards(core: PulseCore, before?: number): number {
  const cards = forgetRows(core, 'inbox', 'dedupe_key', MAIL_CARD_KEY, before)
  forgetRows(core, 'waiting', 'source_ref', MAIL_NOTE_REF, before)
  return cards
}

function forgetRows(
  core: PulseCore,
  entity: 'inbox' | 'waiting',
  column: 'dedupe_key' | 'source_ref',
  pattern: string,
  before?: number
): number {
  const table = entity === 'inbox' ? 'inbox' : 'waitings'
  const ids = core.db
    .prepare(
      `SELECT id FROM ${table} WHERE ${column} LIKE ?${before === undefined ? '' : ' AND created_at < ?'}`
    )
    .all(...(before === undefined ? [pattern] : [pattern, before]))
    .map((row) => String(row.id))
  if (ids.length === 0) {
    return 0
  }
  const marks = ids.map(() => '?').join(', ')
  // Why the kind range: events are indexed by kind first, so this is no scan of the whole log.
  core.db
    .prepare(
      `DELETE FROM events WHERE kind >= ? AND kind < ? AND entity = ? AND entity_id IN (${marks})`
    )
    .run(`${entity}.`, `${entity}/`, entity, ...ids)
  core.db.prepare(`DELETE FROM ${table} WHERE id IN (${marks})`).run(...ids)
  for (const id of ids) {
    // Why: the open lists refresh on an event; this one carries no letter.
    core.emit(`${entity}.updated`, entity, id, { id, removed: true })
  }
  return ids.length
}
