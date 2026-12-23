// Custom build (router T1): what our own records say of a Slack thread at the moment a reply came — was
// everything before it settled, and do we still wait for an answer there. Read only.
import { parseSlackThreadRef } from '../../../shared/hq-waiting-replies'
import { incomingHash } from '../../hq-today/hq-incoming-hold'
import type { PulseCore } from './pulse-core'

export type RouterThreadState = {
  /** Every earlier message there that had a card was closed by the owner himself, Send or Skip. */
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

// Why only these: `router-sent`, `done` and `gone` are not his word that the talk is over.
const OWNER_CLOSED: ReadonlySet<string> = new Set(['sent', 'skipped'])

/** The HQ review chat closes cards with the same two words; its operation tells them apart. */
function reviewed(core: PulseCore, id: string): boolean {
  return !!core.db
    .prepare(
      'SELECT 1 FROM hq_incoming_operations ' +
        "WHERE item = ? AND state IN ('accepted', 'skipped') LIMIT 1"
    )
    .get(incomingHash(id))
}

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
    /** Of each earlier message, its last card: one message may have come up more than once. */
    const last = new Map<string, { id: string; doneAt: number; action: string }>()
    for (const prefix of [`hq-intake:${channel}:`, `router:${channel}:`]) {
      const own = new Set(ts.map((id) => prefix + id))
      const rows = core.db
        .prepare(
          'SELECT id, dedupe_key, ref_id, done_at, done_action FROM inbox ' +
            'WHERE dedupe_key >= ? AND dedupe_key < ?'
        )
        .all(prefix, `${prefix.slice(0, -1)};`)
      for (const row of rows) {
        const key = String(row.dedupe_key)
        if (own.has(key) || !earlierInThread(row.ref_id, lookup)) {
          continue
        }
        const doneAt = Number(row.done_at ?? 0) || Infinity
        if (doneAt >= (last.get(key)?.doneAt ?? 0)) {
          last.set(key, { id: String(row.id), doneAt, action: String(row.done_action) })
        }
      }
    }
    const handled =
      last.size > 0 &&
      [...last.values()].every(
        (card) => card.doneAt <= at && OWNER_CLOSED.has(card.action) && !reviewed(core, card.id)
      )
    const lines = core.db
      .prepare(
        'SELECT m.ts, m.direction, m.text, m.at FROM conversation_messages m ' +
          'JOIN conversations c ON c.id = m.conversation_id ' +
          'WHERE c.key = ? AND m.at <= ? ORDER BY m.at DESC'
      )
      .all(`slack:${channel}:${threadTs}`, at)
      .filter((line) => !ts.includes(String(line.ts)))
    const first = lines.findIndex((line) => line.direction === 'out')
    const turn = first === -1 ? [] : lines.slice(first)
    const theirs = turn.findIndex((line) => line.direction === 'in')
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
      handled,
      waiting,
      ours: (theirs === -1 ? turn : turn.slice(0, theirs)).map((line) => String(line.text))
    }
  } catch (error) {
    console.warn('[pulse-router] thread state not read:', error)
    return null
  }
}
