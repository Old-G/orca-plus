import type { DatabaseSync } from 'node:sqlite'
import type { OgeEvent } from '../../kernel/contract'
import type { OgeTx } from '../../store/oge-tx'
import type { Address } from '../address/find-address'
import { firstAddress } from '../address/address-store'
import { firstChoice, type Choice } from '../choices/ledger'
import { LIVE_SINCE, liveSince } from './live-since'
import { orcaRecord, type OrcaRecord } from './orca-record'
import { agreesWithOwner, openedNew, type Agrees } from './verdict'

/** A message that came while OGE was running: its answer was written down then, not worked out later. */
export type LiveOne = {
  id: string
  at: number
  author: string | null
  text: string
  /** It joined a talk that was already there; null when it is on no talk. */
  joined: boolean | null
  quiet: boolean
  address: Address
  orca: OrcaRecord
  /** What the owner did with it first, from the ledger; null while nothing happened to it. */
  choice: Choice | null
  ownerNew: boolean
  orcaAgrees: Agrees
  ogeAgrees: Agrees
  /** The closed chat whose question here was still open, when OGE did not name it: g4's known gap. */
  asker: string | null
}

const ASKER = `SELECT t.chat FROM works_trace t JOIN wait w ON w.id = t.record JOIN chat c ON c.id = t.chat
  LEFT JOIN works_over o ON o.chat = c.id
  WHERE t.via = 'wait' AND t.thread = ? AND w.created_at <= ? AND (w.status = 'open' OR w.resolved_at >= ?)
    AND MIN(COALESCE(c.closed_at, o.at), COALESCE(o.at, c.closed_at)) < ? ORDER BY t.at DESC LIMIT 1`

/** Without these an answer is given blind: no cards, no trace of who launched whom. */
const NEEDED = ['pulse:inbox_cards', 'pulse:works_origin']

/** Notes once when everything the address stands on has been read to the end; earlier answers do not count. */
export function noteReady(_events: readonly OgeEvent[], tx: OgeTx): void {
  const read = (name: string): boolean => (tx.state<{ since: number }>(name)?.since ?? 0) > 0
  if (liveSince(tx) === null && NEEDED.every(read)) {
    tx.setState(LIVE_SINCE, tx.now())
  }
}

export { liveSince }

export function liveFlow(tx: OgeTx, pulse: DatabaseSync): LiveOne[] {
  const rows = tx.all(
    `SELECT m.id, m.at, m.body, m.conversation_key, l.channel, l.ts, l.author_name, l.kind,
       EXISTS (SELECT 1 FROM talks_line b WHERE b.talk_id = l.talk_id AND b.at < l.at) AS joined
     FROM address_first a JOIN message m ON m.id = a.message_id
     LEFT JOIN talks_line l ON l.message_id = a.message_id
     WHERE m.at >= ? ORDER BY m.at`,
    liveSince(tx) ?? Number.MAX_SAFE_INTEGER
  )
  return rows.map((row) => {
    const at = Number(row.at)
    const address = firstAddress(tx, String(row.id))!
    const key = { channel: String(row.channel), ts: String(row.ts) }
    const choice = firstChoice(tx, key)
    const owner = choice?.act === 'chat' ? choice.chat : null
    const orca = { ...orcaRecord(pulse, key.channel, key.ts), owner }
    const asker = tx.all(ASKER, String(row.conversation_key), at, at, at)[0]?.chat
    return {
      id: String(row.id),
      at,
      author: row.author_name === null ? null : String(row.author_name),
      text: String(row.body ?? ''),
      joined: row.channel === null ? null : Number(row.joined) === 1,
      quiet: row.kind === 'quiet',
      address,
      orca,
      choice,
      ownerNew: openedNew(tx, orca),
      orcaAgrees:
        orca.said === null
          ? null
          : agreesWithOwner(tx, orca.said === 'new' ? null : orca.said, orca),
      ogeAgrees: agreesWithOwner(tx, address.chat, orca),
      asker: asker && asker !== address.chat ? String(asker) : null
    }
  })
}

/** Nobody labelled these, so only the owner's own choice can tell who was right. */
export function reportLive(rows: readonly LiveOne[]): string[] {
  const count = (test: (one: LiveOne) => boolean): number => rows.filter(test).length
  const trust = (['exact', 'hint', 'sort'] as const).map(
    (kind) => `${kind}=${count(({ address }) => address.trust === kind)}`
  )
  const agreed = (list: readonly LiveOne[], side: 'orcaAgrees' | 'ogeAgrees'): string =>
    `same=${list.filter((one) => one[side] === 'same').length} team=${list.filter((one) => one[side] === 'team').length}`
  const chosen = rows.filter(({ orca }) => orca.owner !== null)
  const skipped = rows.filter(({ choice }) => choice?.act === 'skipped')
  const decided = (list: readonly LiveOne[]): number =>
    list.filter(({ orca }) => orca.said !== null).length
  const opened = chosen.filter(({ ownerNew }) => ownerNew)
  const picked = chosen.filter(({ ownerNew }) => !ownerNew)
  return [
    `LIVE rows=${rows.length} ${trust.join(' ')} joined=${count(({ joined }) => joined === true)} quiet=${count(({ quiet }) => quiet)} off-card=${count(({ joined }) => joined === null)}`,
    `  Orca+ decided=${count(({ orca }) => orca.said !== null)} new=${count(({ orca }) => orca.said === 'new')}`,
    `  owner picked a chat, of ${picked.length}: ORCA ${agreed(picked, 'orcaAgrees')} of ${decided(picked)} | OGE ${agreed(picked, 'ogeAgrees')}`,
    `  owner opened a new one, of ${opened.length}: ORCA ${agreed(opened, 'orcaAgrees')} of ${decided(opened)} | OGE ${agreed(opened, 'ogeAgrees')}`,
    `  owner skipped it, of ${skipped.length}: ORCA named a chat ${skipped.filter(({ orca }) => orca.said !== null && orca.said !== 'new').length} | OGE named a chat ${skipped.filter(({ address }) => address.chat !== null).length} quiet ${skipped.filter(({ quiet }) => quiet).length}`,
    `  no record of the owner's choice: ${rows.length - chosen.length - skipped.length} of ${rows.length}, counted for nobody`,
    `  the chat that asked is closed and its question open: ${count(({ asker }) => asker !== null)}`
  ]
}
