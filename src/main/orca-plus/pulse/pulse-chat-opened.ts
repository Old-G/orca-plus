// Custom build (T23 23.12): who started a chat, from the chat event log.
import type { PulseCore } from './pulse-core'

/** Custom build (T23): of `ids`, who a window said started each; a chat no window started with a prompt is absent. */
export function chatsOpenedBy(core: PulseCore, ids: readonly string[]): Map<string, boolean> {
  const read = core.db.prepare(
    "SELECT detail FROM chat_events WHERE session_id = ? AND kind = 'opened'"
  )
  const found = new Map<string, boolean>()
  for (const id of ids) {
    const row = read.get(id)
    if (typeof row?.detail === 'string') {
      found.set(id, JSON.parse(row.detail).byOwner === true)
    }
  }
  return found
}

/** Custom build (T23): the chat its handoffs go back to; itself when it continues none. */
export function firstOfHandoffs(core: PulseCore, sessionId: string): string {
  const read = core.db.prepare(
    "SELECT other_session_id AS prev FROM chat_events WHERE session_id = ? AND kind = 'handoff' ORDER BY at, id LIMIT 1"
  )
  const chain = new Set([sessionId])
  let first = sessionId
  for (let prev = read.get(first)?.prev; typeof prev === 'string' && !chain.has(prev);) {
    chain.add(prev)
    first = prev
    prev = read.get(first)?.prev
  }
  return first
}
