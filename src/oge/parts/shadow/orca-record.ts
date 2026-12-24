import type { DatabaseSync } from 'node:sqlite'

/** What the owner did with the card. `orca`: Orca+ sent it by itself, so he chose nothing. `sent`: it
 *  was sent, and the record does not say by whom. `gone`: it left by itself. */
export type OwnerChoice = {
  did: 'chat' | 'sent' | 'closed' | 'gone' | 'open' | 'orca'
  chat: string | null
}

export type OrcaRecord = {
  /** When Orca+ decided; for a card it never decided on, when the card was made. */
  at: number | null
  /** The chat it named, `new`, or null: no decision. */
  said: string | null
  /** Where the card really went, by itself or by the owner. */
  went: string | null
  owner: OwnerChoice
}

const ACTIONS: Record<string, OwnerChoice['did']> = {
  sent: 'sent',
  'router-sent': 'orca',
  skipped: 'closed',
  gone: 'gone'
}

/** Orca+ writes `owner_choice` only for a chat he picked himself, also after its own send was refused. */
const PICKED = `EXISTS (SELECT 1 FROM chat_events e WHERE e.kind = 'owner_choice' AND e.ref = r.key
  AND e.session_id = r.chosen)`

/** Where a card without a decision went: the binding is written in the same moment the card is closed. */
const SENT_TO = `SELECT e.session_id AS chat, json_extract(i.ref_id, '$.directRequest') AS direct
  FROM inbox i JOIN chat_events e ON e.kind = 'bind_choice' AND e.channel = json_extract(i.ref_id, '$.channel')
    AND e.thread_ts = COALESCE(json_extract(i.ref_id, '$.threadTs'), json_extract(i.ref_id, '$.ts'))
    AND e.at BETWEEN i.done_at - 250 AND i.done_at + 250
  WHERE i.dedupe_key = ? AND i.done_action = 'sent' ORDER BY ABS(e.at - i.done_at) LIMIT 1`

function ownerOf(row: Record<string, unknown>): OwnerChoice {
  const chat = row.chosen === null ? null : String(row.chosen)
  const reason = String(row.reason ?? '')
  // Why these two: Orca+ sent the card itself, then he pressed OK or «Wrong chat» on it.
  const pressed = reason === 'ok' || reason === 'wrong-chat' || Number(row.picked) === 1
  const alone = row.outcome === 'auto' || row.outcome === 'sent-first' || Number(row.auto) === 1
  if (alone && !pressed) {
    return { did: 'orca', chat: null }
  }
  if (chat) {
    return { did: 'chat', chat }
  }
  return {
    did: row.outcome === 'skipped' ? 'closed' : row.outcome === null ? 'open' : 'gone',
    chat: null
  }
}

/** Orca+'s own records about one Slack message. */
export function orcaRecord(pulse: DatabaseSync, channel: string, ts: string): OrcaRecord {
  const decided = pulse
    .prepare(
      `SELECT r.at, r.target, r.chosen, r.auto, r.outcome, r.reason, ${PICKED} AS picked
       FROM router_log r WHERE r.key IN (?, ?)`
    )
    .get(`slack:${channel}:${ts}`, `hq-intake:${channel}:${ts}`)
  if (decided) {
    return {
      at: Number(decided.at),
      said: String(decided.target),
      went: decided.chosen === null ? null : String(decided.chosen),
      owner: ownerOf(decided)
    }
  }
  const card = pulse
    .prepare(
      `SELECT MIN(created_at) AS at, (SELECT done_action FROM inbox WHERE dedupe_key = ?1
         ORDER BY created_at DESC LIMIT 1) AS action FROM inbox WHERE dedupe_key = ?1`
    )
    .get(`hq-intake:${channel}:${ts}`)
  const did = ACTIONS[String(card?.action)] ?? 'open'
  const sent = pulse.prepare(SENT_TO).get(`hq-intake:${channel}:${ts}`)
  const went = sent ? String(sent.chat) : null
  return {
    at: card?.at == null ? null : Number(card.at),
    said: null,
    went,
    // Why only a direct request: an answer to a waiting may reach its chat without him.
    owner: went && Number(sent?.direct) === 1 ? { did: 'chat', chat: went } : { did, chat: null }
  }
}
