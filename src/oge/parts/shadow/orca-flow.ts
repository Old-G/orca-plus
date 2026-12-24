import type { DatabaseSync } from 'node:sqlite'
import { CORE_SOURCES } from '../../read-orca/pulse-core-sources'
import { openPulse, readSource, type PulseSource } from '../../read-orca/pulse-source'
import { feedPart } from '../../run/oge-pass'
import { OgeStore } from '../../store/oge-store'
import type { OgeRow, OgeTx } from '../../store/oge-tx'
import { findAddress, type Address } from '../address/find-address'
import { PulseMoment } from '../address/pulse-moment'
import { INBOX_CARDS, WAITING_ASKS } from '../talks/inbox-cards'
import { talksPart } from '../talks/part'
import type { TalkLineKind } from '../talks/talk-rule'
import { closeCard, readTalk } from '../talks/talk-store'
import { worksPart } from '../works/part'
import type { Labelled } from './labelled'
import { orcaRecord, type OrcaRecord } from './orca-record'

const DAY_MS = 24 * 60 * 60 * 1000
/** Between the messages asked about, the past is moved on no more often than this. */
const STEP_MS = 60_000

/** What OGE makes of one labelled message, with every card of those days coming in as it did. */
export type Replayed = {
  row: Labelled
  orca: OrcaRecord
  /** The Orca+ card it was on. */
  card: string | null
  talk: string | null
  text: string
  /** Its own words are shown as something new; the same for any message of its card. */
  ownRaised: boolean
  raised: boolean
  /** Its own words came up as something new when they came. A label speaks for the parts after it that have
   *  none of their own, on whatever talk they landed: «Hi» and the ask are one row. */
  raisedAtOnce: boolean
  /** What the rule took it for when it came, with those parts. */
  kind: TalkLineKind | null
  /** The line that speaks for the label: its first ask, else the message itself. */
  spoke: { ts: string; at: number; talk: string } | null
  /** Words of its card that are on no line of the talk. */
  cut: boolean
  address: Address | null
}

type Arrival = { at: number; row: OgeRow }

/** The card as it was after each of its messages: Orca+ keeps only the last state of one that grew. */
export function cardStates(row: OgeRow): Arrival[] {
  const at = Number(row.created_at)
  let card: Record<string, unknown>
  try {
    card = JSON.parse(String(row.ref_id)) as Record<string, unknown>
  } catch {
    return [{ at, row }]
  }
  const parts = Array.isArray(card.dmParts) ? (card.dmParts as Record<string, unknown>[]) : []
  if (parts.length < 2) {
    return [{ at, row }]
  }
  let seen = at
  let end = -1
  return parts.map((part, i) => {
    seen = Math.max(seen, Number(part.dmSeenAt ?? part.at))
    end += Number(part.length) + 1
    const known = { ...card, text: String(card.text).slice(0, end), dmParts: parts.slice(0, i + 1) }
    return { at: seen, row: { ...row, ref_id: JSON.stringify(known) } }
  })
}

const PAST: readonly PulseSource[] = [
  ...CORE_SOURCES.filter(({ name }) => name !== 'drafts' && name !== 'decisions'),
  ...(worksPart.sources ?? []).filter(({ name }) => name !== 'works_decision')
]

export async function moveOn(past: PulseMoment, store: OgeStore, at: number): Promise<void> {
  past.moveTo(at)
  const reader = store.as('reader')
  for (const source of PAST) {
    await readSource(past.db, store, source, { now: () => at })
    // Why: a full look every ten minutes finds what the cursor may miss; the past stands still.
    const name = `pulse:${source.name}`
    reader.setState(name, {
      ...reader.state<Record<string, unknown>>(name),
      fullAt: Number.MAX_SAFE_INTEGER
    })
  }
  await feedPart(store, worksPart)
}

const cardsBetween = (pulse: DatabaseSync, from: number, to: number): OgeRow[] =>
  pulse
    .prepare(
      `SELECT ${INBOX_CARDS.columns} FROM ${INBOX_CARDS.from}
       WHERE ${INBOX_CARDS.where} AND t.created_at BETWEEN ? AND ? ORDER BY t.created_at`
    )
    .all(from, to)
    .map((row) => ({ ...row, done_at: null, closed_at: row.done_at ?? null }))

const squash = (text: string): string => text.replaceAll(/\s+/g, '')

/** Something said on a card and not on the talk it went to. */
function isCut(tx: OgeTx, talk: string, row: OgeRow): boolean {
  const said = squash(
    readTalk(tx, talk)
      ?.items.map(({ text }) => text)
      .join('') ?? ''
  )
  const text =
    row.kind === 'hq-intake' ? (JSON.parse(String(row.ref_id)) as { text?: string }).text : ''
  return (text ?? '').split('\n').some((line) => !said.includes(squash(line)))
}

/** One card comes in, with everything before it already dealt with: the worst case for a new request. A card of
 *  an MR is closed when the owner closed it, for whether it was open is what its talk goes by. */
function comeIn(tx: OgeTx, row: OgeRow, asked: ReadonlyMap<string, Replayed>): void {
  tx.db.exec(`UPDATE talks_line SET done_at = 1 WHERE done_at IS NULL AND channel <> 'gitlab'`)
  INBOX_CARDS.apply(row, tx)
  const lines = tx.all('SELECT * FROM talks_line WHERE card = ?', String(row.id))
  const loud = lines.some((line) => line.kind !== 'quiet' && line.done_at === null)
  for (const line of lines) {
    const one = asked.get(`${line.channel}:${line.ts}`)
    if (one) {
      const talk = String(line.talk_id)
      one.card = String(row.id)
      one.talk = talk
      one.text = String(line.text)
      one.ownRaised ||= line.kind !== 'quiet' && line.done_at === null
      one.raised ||= loud && readTalk(tx, talk)?.unread === true
      one.cut = isCut(tx, talk, row)
    }
  }
  const parts = lines.toSorted((a, b) => Number(a.at) - Number(b.at))
  const last = parts.findLastIndex((line) => asked.has(`${line.channel}:${line.ts}`))
  const latest = asked.get(`${parts[last]?.channel}:${parts[last]?.ts}`)
  if (latest) {
    const covered = parts.slice(last)
    latest.raisedAtOnce ||= covered.some((line) => line.kind !== 'quiet' && line.done_at === null)
    const ask = latest.kind === 'ask' ? undefined : covered.find((line) => line.kind === 'ask')
    const speaks = ask ?? (latest.spoke ? null : covered[0]!)
    if (speaks) {
      latest.kind = speaks.kind as TalkLineKind
      latest.spoke = { ts: String(speaks.ts), at: Number(speaks.at), talk: String(speaks.talk_id) }
    }
  }
}

/** Closes the cards of MRs the owner was done with by now. */
function closeDue(tx: OgeTx, cards: readonly OgeRow[], at: number): void {
  for (const { card } of tx.all(
    "SELECT DISTINCT card FROM talks_line WHERE done_at IS NULL AND channel = 'gitlab'"
  )) {
    const closedAt = cards.find(({ id }) => id === card)?.closed_at
    if (typeof closedAt === 'number' && closedAt <= at) {
      closeCard(tx, String(card), closedAt)
    }
  }
}

/** A message nothing is known about yet. */
export const notCome = (row: Labelled, orca: OrcaRecord): Replayed => ({
  row,
  orca,
  card: null,
  talk: null,
  text: '',
  ownRaised: false,
  raised: false,
  raisedAtOnce: false,
  kind: null,
  spoke: null,
  cut: false,
  address: null
})

/** Every card of the labelled days through the real parts, in the order Orca+ got them; each labelled
 *  message is asked about at the moment Orca+ decided on it, with nothing later in sight. */
export async function replayFlow(
  pulseDb: string,
  rows: readonly Labelled[],
  led: ConstructorParameters<typeof PulseMoment>[1]
): Promise<{ replayed: Replayed[]; store: OgeStore }> {
  const pulse = openPulse(pulseDb)
  const past = new PulseMoment(pulseDb, led)
  const store = new OgeStore(':memory:', [worksPart, talksPart])
  try {
    const replayed = rows.map((row) => notCome(row, orcaRecord(pulse, row.channel, row.ts)))
    const asked = new Map(replayed.map((one) => [`${one.row.channel}:${one.row.ts}`, one]))
    // A comment has no time in its id: one without a card is asked about at the end.
    const known = replayed.map(({ orca, row }) => orca.at ?? Number(row.ts) * 1000)
    const days = known.filter(Number.isFinite)
    const times = known.map((at) => (Number.isFinite(at) ? at : Math.max(...days)))
    const cards = cardsBetween(pulse, Math.min(...days) - DAY_MS, Math.max(...days) + DAY_MS)
    const waiting = replayed.map((one, i) => ({ at: times[i]!, one }))
    const steps = [
      ...cards.flatMap(cardStates).map((card) => ({ ...card, one: null })),
      ...waiting.map((ask) => ({ ...ask, row: null }))
    ].sort((a, b) => a.at - b.at || Number(a.row === null) - Number(b.row === null))
    // The asks of waitings only say which of our lines expect an answer; an answer comes after its question.
    await readSource(pulse, store, WAITING_ASKS)
    let moved = 0
    let late: Replayed[] = []
    const answer = (one: Replayed): boolean => {
      const { channel, ts } = one.row
      const tx = store.as('shadow')
      const id = tx.all(
        'SELECT message_id AS id FROM talks_line WHERE channel = ? AND ts = ?',
        channel,
        ts
      )[0]?.id
      one.address = id ? findAddress(tx, String(id)) : null
      return one.address !== null
    }
    for (const { at, row, one } of steps) {
      if (one || late.length > 0 || at - moved > STEP_MS) {
        await moveOn(past, store, at)
        moved = at
      }
      if (row) {
        store.transaction('talks', (tx) => {
          closeDue(tx, cards, at)
          comeIn(tx, row, asked)
        })
        late = late.filter((ask) => !answer(ask))
      } else if (one && !answer(one)) {
        late.push(one)
      }
    }
    return { replayed, store }
  } finally {
    past.close()
    pulse.close()
  }
}
