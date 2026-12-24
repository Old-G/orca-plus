import type { DatabaseSync } from 'node:sqlite'
import type { OgeVerifyContext } from '../../kernel/part'
import { openFrozen } from '../../read-orca/frozen-copy'
import { openPulse } from '../../read-orca/pulse-source'
import { OgeStore } from '../../store/oge-store'
import type { OgeRow, OgeTx } from '../../store/oge-tx'
import { findAddress, type Address } from '../address/find-address'
import { ledSince, PulseMoment } from '../address/pulse-moment'
import { moveOn } from '../shadow/orca-flow'
import { orcaRecord } from '../shadow/orca-record'
import { INBOX_CARDS } from '../talks/inbox-cards'
import { talksPart } from '../talks/part'
import { closeCard, readTalk } from '../talks/talk-store'
import { worksPart } from '../works/part'
import { copyOf } from './day-sets'

const COPY = '2026-12-24-day'
const FROM = Date.UTC(2026, 11, 14)
const TO = Date.UTC(2026, 11, 25)

type Card = {
  row: OgeRow
  channel: string
  /** The MR or the task by the bare link, so that the rule is not checked by its own reading. */
  object: string
  at: number
  closedAt: number
  /** The chat the owner sent it to; for the report alone, no address is made of it. */
  sentTo: string | null
}
type Seen = {
  card: Card
  talk: string | null
  hidden: boolean
  joined: boolean
  address: Address | null
  future: boolean
}

function readCards(pulse: DatabaseSync): Card[] {
  const rows = pulse
    .prepare(
      `SELECT ${INBOX_CARDS.columns}, t.done_at AS closed_at FROM ${INBOX_CARDS.from}
       WHERE t.kind = 'hq-intake' AND t.created_at >= ? AND t.created_at < ?
         AND json_extract(t.ref_id, '$.channel') IN ('gitlab', 'clickup') ORDER BY t.created_at`
    )
    .all(FROM, TO)
  return rows.map((row) => {
    const said = JSON.parse(String(row.ref_id)) as Record<string, unknown>
    const [channel, ts] = [String(said.channel), String(said.ts)]
    const sent = said.sent as { chat?: string } | undefined
    return {
      row: { ...row, done_at: null },
      channel,
      object: String(said.permalink ?? ts).replace(/[?#].*$/, ''),
      at: Number(row.created_at),
      closedAt: Number(row.closed_at ?? Number.MAX_SAFE_INTEGER),
      sentTo: sent?.chat ?? orcaRecord(pulse, channel, ts).owner
    }
  })
}

const RECORD_AT = `SELECT MAX(at) AS at FROM (SELECT at FROM works_trace WHERE record = ?1
  UNION ALL SELECT at FROM works_mr WHERE record = ?1 UNION ALL SELECT at FROM message WHERE id = ?1)`

function look(tx: OgeTx, card: Card): Seen {
  const line = tx.all('SELECT * FROM talks_line WHERE card = ?', String(card.row.id))[0]
  if (!line) {
    return { card, talk: null, hidden: true, joined: false, address: null, future: false }
  }
  const talk = readTalk(tx, String(line.talk_id))!
  const own = talk.items.find(({ messageId }) => messageId === line.message_id)
  const address = findAddress(tx, String(line.message_id))
  return {
    card,
    talk: talk.id,
    hidden: !talk.unread || own?.kind === 'quiet' || own?.doneAt !== null,
    joined: talk.items.length > 1,
    address,
    future: address.record !== null && Number(tx.all(RECORD_AT, address.record)[0]?.at) > card.at
  }
}

/** The cards of GitLab and ClickUp of those days through the real parts: each comes in and is closed when it
 *  was, and is asked about as it comes, with nothing later in sight. */
async function replayCards(
  pulse: DatabaseSync,
  past: PulseMoment,
  store: OgeStore
): Promise<{ cards: Card[]; seen: Seen[] }> {
  const cards = readCards(pulse)
  const steps = cards
    .flatMap((card) => [
      { at: card.at, card, comes: true },
      { at: card.closedAt, card, comes: false }
    ])
    .sort((a, b) => a.at - b.at)
  const seen: Seen[] = []
  for (const { at, card, comes } of steps) {
    if (comes) {
      await moveOn(past, store, at)
    }
    store.transaction('talks', (tx) => {
      if (comes) {
        INBOX_CARDS.apply(card.row, tx)
        seen.push(look(tx, card))
      } else {
        closeCard(tx, String(card.row.id), at)
      }
    })
  }
  return { cards, seen }
}

export function externalLines(cards: readonly Card[], seen: readonly Seen[]): string[] {
  const count = (test: (one: Seen) => boolean): number => seen.filter(test).length
  const objects = new Map<string, Set<string>>()
  for (const { talk, card } of seen) {
    if (talk) {
      objects.set(talk, (objects.get(talk) ?? new Set()).add(card.object))
    }
  }
  /** The owner still had another card of the same object before him when this one came. */
  const besideOpen = (card: Card): boolean =>
    cards.some(
      (one) =>
        one !== card && one.object === card.object && one.at < card.at && one.closedAt > card.at
    )
  const joined = (channel: string): string =>
    `${channel}=${count((one) => one.card.channel === channel && one.joined)}/${
      cards.filter((card) => card.channel === channel && besideOpen(card)).length
    }`
  const found = (channel: string): string =>
    `${channel}=${count(
      ({ card, address }) => card.channel === channel && (address?.chat ?? null) !== null
    )}/${cards.filter((card) => card.channel === channel).length}`
  const read = count(({ talk }) => talk !== null)
  const known = seen.filter(({ card, address }) => card.sentTo && address?.chat)
  return [
    `L7 cards=${cards.length} read=${read} unread=${cards.length - read} mixed=${
      [...objects.values()].filter(({ size }) => size > 1).length
    } hidden=${count(({ hidden }) => hidden)}`,
    `L7 joined ${joined('gitlab')} ${joined('clickup')}`,
    `L7 address ${found('clickup')} ${found('gitlab')} future=${count(({ future }) => future)} right=${
      known.filter(({ card, address }) => address!.chat === card.sentTo).length
    }/${known.length}`
  ]
}

/** `verify l7`; `json` names the cards behind the numbers, never a word of them. */
export async function verifyExternal(context: OgeVerifyContext): Promise<string[]> {
  const frozen = openFrozen({ ...context, frozenDir: copyOf({ copy: COPY }, context) })
  const pulse = openPulse(frozen.pulseDb)
  const past = new PulseMoment(frozen.pulseDb, ledSince(frozen.tx))
  const store = new OgeStore(':memory:', [worksPart, talksPart])
  try {
    const { cards, seen } = await replayCards(pulse, past, store)
    const rows = seen.map(({ card, talk, address, joined }) => ({
      card: card.row.id,
      at: card.at,
      talk,
      joined,
      sentTo: card.sentTo,
      address
    }))
    return [
      ...externalLines(cards, seen),
      ...(context.args.includes('json') ? [JSON.stringify(rows)] : [])
    ]
  } finally {
    store.close()
    past.close()
    pulse.close()
    frozen.close()
  }
}
