import type { DatabaseSync } from 'node:sqlite'

export type OrcaRecord = {
  /** When Orca+ decided; for a card it never decided on, when the card was made. */
  at: number | null
  /** The chat it named, `new`, or null: no decision. */
  said: string | null
  /** The chat the owner chose, or null: no record of a choice. That counts neither for nor against anyone. */
  owner: string | null
}

/** Why only this table: every way he can send a message to a chat writes it, the others each miss some.
 *  He may move the message later; his first choice is the one an address could have saved him. */
const CHOSEN = `SELECT chat FROM slack_ai_marks WHERE channel = ? AND ts = ? AND via = 'owner'
  ORDER BY at LIMIT 1`

/** Orca+'s own records about one Slack message. */
export function orcaRecord(pulse: DatabaseSync, channel: string, ts: string): OrcaRecord {
  const card = `hq-intake:${channel}:${ts}`
  const chosen = pulse.prepare(CHOSEN).get(channel, ts)
  const decided = pulse
    .prepare('SELECT at, target FROM router_log WHERE key IN (?, ?)')
    .get(`slack:${channel}:${ts}`, card)
  const made = pulse
    .prepare('SELECT MIN(created_at) AS at FROM inbox WHERE dedupe_key = ?')
    .get(card)
  const at = decided?.at ?? made?.at
  return {
    at: at == null ? null : Number(at),
    said: decided ? String(decided.target) : null,
    owner: chosen ? String(chosen.chat) : null
  }
}
