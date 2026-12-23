// Custom build (router T1): what our own records say of a Slack thread at the moment a reply came — was
// everything before it settled, and do we still wait for an answer there. Read only.
import { parseSlackThreadRef } from '../../../shared/hq-waiting-replies'
import type { PulseCore } from './pulse-core'

export type RouterThreadState = {
  /** The person had asked something there, and it was all settled or answered before this reply. */
  handled: boolean
  /** A question of ours on this thread is still on the waiting list. */
  waiting: boolean
  /** Our last turn there before the reply: every line since the person's own, newest first. */
  ours: string[]
}

export type RouterThreadLookup = {
  channel: string
  threadTs: string
  /** The reply itself, with the messages folded into it: their card says nothing about the past. */
  ts: readonly string[]
  at: number
}

// Why a list: `gone` or an unknown close is not the owner's or the router's decision.
const SETTLED: ReadonlySet<string> = new Set([
  'sent',
  'router-sent',
  'done',
  'skipped',
  'note-closed'
])

/** The card's message is an earlier one of this thread. Why its own time, not the row's: a request said
 *  before the reply may come up only after it. */
function earlierInThread(refId: unknown, { threadTs, at }: RouterThreadLookup): boolean {
  if (typeof refId !== 'string') {
    return false
  }
  const card: unknown = JSON.parse(refId)
  return (
    typeof card === 'object' &&
    card !== null &&
    (Reflect.get(card, 'threadTs') === threadTs || Reflect.get(card, 'ts') === threadTs) &&
    !(Number(Reflect.get(card, 'at')) > at)
  )
}

/** Null when the records could not be read: the message then goes on as if there were no rule. */
export function routerThreadState(
  core: PulseCore,
  lookup: RouterThreadLookup
): RouterThreadState | null {
  const { channel, threadTs, ts, at } = lookup
  try {
    let settledAt = 0
    let goneAt = 0
    let open = false
    for (const prefix of [`hq-intake:${channel}:`, `router:${channel}:`]) {
      const own = new Set(ts.map((id) => prefix + id))
      const rows = core.db
        .prepare(
          'SELECT dedupe_key, ref_id, done_at, done_action FROM inbox ' +
            'WHERE dedupe_key >= ? AND dedupe_key < ?'
        )
        .all(prefix, `${prefix.slice(0, -1)};`)
      for (const row of rows) {
        if (own.has(String(row.dedupe_key)) || !earlierInThread(row.ref_id, lookup)) {
          continue
        }
        const doneAt = Number(row.done_at ?? 0)
        if (!doneAt || doneAt > at) {
          open = true
        } else if (SETTLED.has(String(row.done_action))) {
          settledAt = Math.max(settledAt, doneAt)
        } else {
          goneAt = Math.max(goneAt, doneAt)
        }
      }
    }
    const sent = core.db
      .prepare(
        // Why two reads and «+kind»: else SQLite walks every send by its kind index.
        "SELECT MAX(at) AS at FROM (SELECT at FROM chat_events WHERE +kind = 'send' AND channel = ?1 " +
          "AND thread_ts = ?2 AND at <= ?3 UNION ALL SELECT at FROM chat_events WHERE +kind = 'send' " +
          'AND channel = ?1 AND ts = ?2 AND at <= ?3)'
      )
      .get(channel, threadTs, at)
    const sentAt = Number(sent?.at ?? 0)
    const lines = core.db
      .prepare(
        'SELECT m.ts, m.direction, m.text, m.at FROM conversation_messages m ' +
          'JOIN conversations c ON c.id = m.conversation_id ' +
          'WHERE c.key = ? AND m.at <= ? ORDER BY m.at DESC'
      )
      .all(`slack:${channel}:${threadTs}`, at)
      .filter((line) => !ts.includes(String(line.ts)))
    const last = lines.findIndex((line) => line.direction === 'out')
    const turn = last === -1 ? [] : lines.slice(last)
    const theirs = turn.findIndex((line) => line.direction === 'in')
    // Why: a thread that opens with our own message has no request of theirs for a send to answer.
    const answered = lines.some((line) => line.direction === 'in' && Number(line.at) < sentAt)
    const waiting = core.db
      .prepare(
        // Why every status by name: the index starts with it.
        "SELECT source_ref FROM waitings WHERE status IN ('open', 'resolved', 'cancelled') " +
          "AND direction = 'on-them' AND created_at <= ? " +
          'AND (resolved_at IS NULL OR resolved_at > ?) AND source_ref IS NOT NULL'
      )
      .all(at, at)
      .some((row) => {
        const ref = parseSlackThreadRef(String(row.source_ref))
        return ref?.channel === channel && ref.threadTs === threadTs
      })
    return {
      // Only our own answer settles a request that is gone; closing another card says nothing of it.
      handled: !open && (goneAt ? sentAt > goneAt : settledAt > 0 || answered),
      waiting,
      ours: (theirs === -1 ? turn : turn.slice(0, theirs)).map((line) => String(line.text))
    }
  } catch (error) {
    console.warn('[pulse-router] thread state not read:', error)
    return null
  }
}
