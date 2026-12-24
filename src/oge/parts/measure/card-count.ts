import { openPulse } from '../../read-orca/pulse-source'
import { OgeStore } from '../../store/oge-store'
import type { OgeRow } from '../../store/oge-tx'
import { cardLines, INBOX_CARDS } from '../talks/inbox-cards'
import { talksPart } from '../talks/part'
import { addLine } from '../talks/talk-store'

const DAY_MS = 24 * 60 * 60 * 1000

type Card = { row: OgeRow; dm: boolean; saidAt: number; madeAt: number; closedAt: number | null }

const dayOf = (at: number): number => new Date(at).setHours(0, 0, 0, 0)

function readCard(row: OgeRow): Card {
  const madeAt = Number(row.created_at)
  let body: { channel?: unknown; at?: unknown; replyTs?: unknown } = {}
  try {
    body = JSON.parse(String(row.ref_id)) ?? {}
  } catch {
    // Unreadable: OGE takes nothing from it either.
  }
  const dm = row.kind === 'hq-intake' && String(body.channel).startsWith('D')
  const saidAt = Number(body.at ?? Number(body.replyTs) * 1000) || madeAt
  return {
    row: { ...row, done_at: null },
    dm,
    saidAt,
    madeAt,
    closedAt: row.closed_at === null ? null : Number(row.closed_at)
  }
}

/** Why the event: `done_at` was rewritten in bulk once, days after the owner had closed those cards. */
const CARDS = `SELECT ${INBOX_CARDS.columns}, COALESCE((SELECT MIN(e.at) FROM events e WHERE e.kind = 'inbox.done'
    AND e.entity_id = t.id AND e.at >= t.created_at), t.done_at) AS closed_at
  FROM ${INBOX_CARDS.from} WHERE ${INBOX_CARDS.where} AND t.created_at >= ? AND t.created_at < ?`

/** The cards of `days` left standing alone when each joins a card of its talk that is still open. */
function countHeads(cards: readonly Card[], days: ReadonlySet<number>, by: 'saidAt' | 'madeAt') {
  const store = new OgeStore(':memory:', [talksPart])
  try {
    return store.transaction('talks', (tx) => {
      const onTalk = new Map<string, Card[]>()
      let heads = 0
      for (const card of cards.toSorted((a, b) => a[by] - b[by] || a.madeAt - b.madeAt)) {
        const talks = new Set((cardLines(card.row, tx) ?? []).map((line) => addLine(tx, line)))
        if (!card.dm) {
          continue
        }
        const [talk] = talks
        // As the view has it: a card of two talks is folded with neither.
        const one = talk !== undefined && talks.size === 1
        const before = one ? (onTalk.get(talk) ?? []) : []
        const joins = before.some(({ closedAt }) => closedAt === null || closedAt > card[by])
        if (!joins && days.has(dayOf(card.madeAt))) {
          heads++
        }
        if (one) {
          onTalk.set(talk, [...before, card])
        }
      }
      return heads
    })
  } finally {
    store.close()
  }
}

/** Every DM card Orca+ made on these days, labelled or not: how many a day the owner had, and
 *  how many he would have with OGE's talks, by the time of the message and by the time the card came up. */
export function cardsLine(name: string, pulseDb: string, dates: readonly string[]): string {
  // Without a zone it is the owner's own midnight.
  const days = new Set(dates.map((date) => dayOf(Date.parse(`${date}T00:00`))))
  const pulse = openPulse(pulseDb)
  try {
    const first = Math.min(...days) - DAY_MS
    const last = Math.max(...days)
    const cards = pulse
      .prepare(CARDS)
      .all(first, last + 2 * DAY_MS)
      .map(readCard)
      .filter(({ madeAt }) => dayOf(madeAt) <= last)
    const dm = cards.filter((card) => card.dm && days.has(dayOf(card.madeAt))).length
    const perDay = (count: number): string => (count / days.size).toFixed(1)
    return [
      `CARDS set=${name} dm=${dm} days=${days.size} now=${perDay(dm)}`,
      `perDay=${perDay(countHeads(cards, days, 'saidAt'))}`,
      `perDayByCard=${perDay(countHeads(cards, days, 'madeAt'))}`
    ].join(' ')
  } finally {
    pulse.close()
  }
}
