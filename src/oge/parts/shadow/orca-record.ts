import type { DatabaseSync } from 'node:sqlite'

/** What the owner did with the card. `orca`: Orca+ sent it by itself, so he chose nothing. `sent`: he sent
 *  it, and the record does not say where. `gone`: it left by itself. */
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

function ownerOf(row: Record<string, unknown>): OwnerChoice {
  const chat = row.chosen === null ? null : String(row.chosen)
  const reason = String(row.reason ?? '')
  // Why these two: Orca+ sent the card itself, then he pressed OK or «Wrong chat» on it.
  const pressed = reason === 'ok' || reason === 'wrong-chat'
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
    .prepare('SELECT at, target, chosen, auto, outcome, reason FROM router_log WHERE key IN (?, ?)')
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
  return {
    at: card?.at == null ? null : Number(card.at),
    said: null,
    went: null,
    owner: { did, chat: null }
  }
}
