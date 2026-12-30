// Custom build (hq-request-ledger): small reads of the ledger's rows its ingest ladder needs — the
// conversation of a place, the person behind an author id, and whose move a person's line leaves.
import type { HqConversationState } from '../../../shared/hq-ledger'
import type { PulseCore } from './pulse-core'

export function conversationIdByKey(core: PulseCore, key: string): string | null {
  const row = core.db.prepare('SELECT id FROM conversations WHERE key = ?').get(key)
  return row ? String(row.id) : null
}

export function personOf(core: PulseCore, authorId: string | null): string | null {
  if (!authorId) {
    return null
  }
  const row = core.db
    .prepare('SELECT id FROM people WHERE slack_user_id = ? OR clickup_user_id = ?')
    .get(authorId, authorId)
  return row ? String(row.id) : null
}

/** The state a person's newest line leaves: his move when it is to him or answers his question, and
 *  still his when it was — Custom build (hq-ledger-owner-move, owner 11.11): a colleague tagged him, another
 *  answered in the thread six minutes later, and the ask left his move with no card. Only the owner's
 *  own line or the model's read of the whole talk (hq-ledger-drafts) takes it off him. */
export function incomingState(
  core: PulseCore,
  conversationId: string,
  toOwner: boolean
): { state: HqConversationState; why: string | null } {
  if (toOwner) {
    return { state: 'you', why: null }
  }
  const was = core.db
    .prepare('SELECT state, state_why FROM conversations WHERE id = ?')
    .get(conversationId)
  return was?.state === 'you'
    ? { state: 'you', why: was.state_why == null ? null : String(was.state_why) }
    : { state: 'fyi', why: null }
}

/** Custom build (hq-approve-source, U5): the line a Slack reply answers, whole, as the ledger kept it.
 *  In a thread: the thread's newest line from someone else (the root when nobody else spoke). In a DM
 *  without a thread: the newest incoming line of that DM. A top-level post in a channel answers
 *  nothing, so it has no source. */
export type LedgerSlackSource = {
  author: string | null
  at: number
  text: string
  link: string | null
}

export function slackSourceMessage(
  core: PulseCore,
  channel: string,
  threadTs: string | null
): LedgerSlackSource | null {
  const columns = `SELECT m.author, m.at, m.text, m.link
       FROM conversation_messages m JOIN conversations c ON c.id = m.conversation_id`
  const row = threadTs
    ? core.db
        .prepare(
          `${columns} WHERE c.key = ? AND m.direction = 'in'
             AND m.ts NOT LIKE 'req:%' AND COALESCE(m.author_id, '') <> '-1'
           ORDER BY m.at DESC, m.ts DESC LIMIT 1`
        )
        .get(`slack:${channel}:${threadTs}`)
    : /^D[A-Z0-9]+$/.test(channel)
      ? core.db
          .prepare(
            `${columns} WHERE c.key LIKE ? AND m.direction = 'in'
             AND m.ts NOT LIKE 'req:%' AND COALESCE(m.author_id, '') <> '-1'
             ORDER BY m.at DESC, m.ts DESC LIMIT 1`
          )
          .get(`slack:${channel}:%`)
      : undefined
  if (!row) {
    return null
  }
  return {
    author: row.author == null ? null : String(row.author),
    at: Number(row.at),
    text: String(row.text),
    link: row.link == null ? null : String(row.link)
  }
}

/** Custom build (approve-slack-names): who is behind a Slack member id (`U…`) or on the other side of
 *  a DM (`D…`), as the ledger knows them — the HQ person first, else the name the ledger read on their
 *  line. The approval card falls back to it when Slack itself cannot name the id. */
export function slackPeerName(core: PulseCore, id: string): string | null {
  const person = (authorId: string): string | null => {
    const row = core.db
      .prepare('SELECT name FROM people WHERE slack_user_id = ? LIMIT 1')
      .get(authorId)
    return row?.name == null ? null : String(row.name).trim() || null
  }
  if (/^[UW][A-Z0-9]+$/.test(id)) {
    const said = core.db
      .prepare(
        `SELECT author FROM conversation_messages WHERE author_id = ? AND author IS NOT NULL
         ORDER BY at DESC LIMIT 1`
      )
      .get(id)
    return person(id) ?? realName(said?.author, id)
  }
  if (!/^D[A-Z0-9]+$/.test(id)) {
    return null
  }
  const row = core.db
    .prepare(
      `SELECT m.author, m.author_id FROM conversation_messages m
         JOIN conversations c ON c.id = m.conversation_id
       WHERE c.key LIKE ? AND m.direction = 'in' AND m.ts NOT LIKE 'req:%'
         AND COALESCE(m.author_id, '') NOT IN ('', '-1')
       ORDER BY m.at DESC LIMIT 1`
    )
    .get(`slack:${id}:%`)
  if (!row) {
    return null
  }
  return person(String(row.author_id)) ?? realName(row.author, String(row.author_id))
}

/** Custom build (outgoing-venue): the member id on the other side of a DM (`D…`); null when nobody or
 *  more than one has written there, since a moved message must not go to the wrong person. */
export function slackDmPeerId(core: PulseCore, channel: string): string | null {
  if (!/^D[A-Z0-9]+$/.test(channel)) {
    return null
  }
  const rows = core.db
    .prepare(
      `SELECT DISTINCT m.author_id AS id FROM conversation_messages m
         JOIN conversations c ON c.id = m.conversation_id
       WHERE c.key LIKE ? AND m.direction = 'in' AND m.ts NOT LIKE 'req:%'
         AND COALESCE(m.author_id, '') NOT IN ('', '-1') LIMIT 2`
    )
    .all(`slack:${channel}:%`)
  return rows.length === 1 ? String(rows[0].id) : null
}

/** Why: the Slack reader keeps the member id as the author when it could not name them. */
function realName(author: unknown, authorId: string): string | null {
  const name = author == null ? '' : String(author).trim()
  return name && name !== authorId ? name : null
}
