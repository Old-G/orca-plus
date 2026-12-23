// Custom build (router T1): what our own records say of a Slack thread at the moment a reply came — was
// everything before it settled, and do we still wait for an answer there. Read only.
import { parseSlackThreadRef } from '../../../shared/hq-waiting-replies'
import type { PulseCore } from './pulse-core'

export type RouterThreadState = {
  /** Every earlier card there was settled, or we answered, before this reply. */
  handled: boolean
  /** A question of ours on this thread is still on the waiting list. */
  waiting: boolean
  /** Our last words there before the reply; null when the records have none. */
  ours: string | null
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

function inThread(refId: unknown, threadTs: string): boolean {
  if (typeof refId !== 'string') {
    return false
  }
  const card: unknown = JSON.parse(refId)
  return (
    typeof card === 'object' &&
    card !== null &&
    (Reflect.get(card, 'threadTs') === threadTs || Reflect.get(card, 'ts') === threadTs)
  )
}

/** Null when the records could not be read: the message then goes on as if there were no rule. */
export function routerThreadState(
  core: PulseCore,
  { channel, threadTs, ts, at }: RouterThreadLookup
): RouterThreadState | null {
  try {
    let settledAt = 0
    let goneAt = 0
    let open = false
    for (const prefix of [`hq-intake:${channel}:`, `router:${channel}:`]) {
      const own = new Set(ts.map((id) => prefix + id))
      const rows = core.db
        .prepare(
          'SELECT dedupe_key, ref_id, done_at, done_action FROM inbox ' +
            'WHERE dedupe_key >= ? AND dedupe_key < ? AND created_at <= ?'
        )
        .all(prefix, `${prefix.slice(0, -1)};`, at)
      for (const row of rows) {
        if (own.has(String(row.dedupe_key)) || !inThread(row.ref_id, threadTs)) {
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
        "SELECT MAX(at) AS at FROM chat_events WHERE kind = 'send' AND channel = ? AND at <= ? " +
          'AND (thread_ts = ? OR ts = ?)'
      )
      .get(channel, at, threadTs, threadTs)
    settledAt = Math.max(settledAt, Number(sent?.at ?? 0))
    const ours = core.db
      .prepare(
        'SELECT m.text FROM conversation_messages m JOIN conversations c ON c.id = m.conversation_id ' +
          "WHERE c.key = ? AND m.direction = 'out' AND m.at <= ? ORDER BY m.at DESC LIMIT 1"
      )
      .get(`slack:${channel}:${threadTs}`, at)
    const waiting = core.db
      .prepare(
        "SELECT source_ref FROM waitings WHERE direction = 'on-them' AND created_at <= ? " +
          'AND (resolved_at IS NULL OR resolved_at > ?) AND source_ref IS NOT NULL'
      )
      .all(at, at)
      .some((row) => {
        const ref = parseSlackThreadRef(String(row.source_ref))
        return ref?.channel === channel && ref.threadTs === threadTs
      })
    return {
      handled: !open && settledAt > goneAt,
      waiting,
      ours: typeof ours?.text === 'string' ? ours.text : null
    }
  } catch (error) {
    console.warn('[pulse-router] thread state not read:', error)
    return null
  }
}
