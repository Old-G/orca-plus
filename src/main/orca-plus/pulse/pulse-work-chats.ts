// Custom build (hx-work-card, T2 10.12): which chats belong to a work — inferred from its plan only
// (Lead line, Chat cells), then followed through Lead handovers, handoffs and one level of launches.
// Owner 10.12 (Lead decision 1): no work column in sessions or waitings while the card is in the shade.
import { hqChatRefs, type HqWorkPlan } from '../../../shared/hq-work-plan'
import type { PulseCore } from './pulse-core'
import { text } from './pulse-row-fields'

function sessionsByPrefix(core: PulseCore, ref: string): string[] {
  return core.db
    .prepare("SELECT session_id FROM sessions WHERE session_id LIKE ? || '%'")
    .all(ref)
    .map((row) => text(row, 'session_id'))
}

function sessionsByAddress(core: PulseCore, address: string): string[] {
  return core.db
    .prepare('SELECT session_id FROM sessions WHERE address = ?')
    .all(address)
    .map((row) => text(row, 'session_id'))
}

/** The Lead and row chats, the Leads after them (handovers, handoffs) and the chats they launched. */
export function workChats(core: PulseCore, plan: HqWorkPlan): string[] {
  const seeds = new Set<string>()
  const addresses: string[] = []
  const none: string[] = []
  const refs = [
    { sessionRefs: plan.leadSessionRef ? [plan.leadSessionRef] : none, addresses: none },
    ...plan.rows.map((row) => hqChatRefs(row.chat))
  ]
  if (plan.leadAddress) {
    addresses.push(plan.leadAddress)
  }
  for (const ref of refs) {
    for (const sessionRef of ref.sessionRefs) {
      const found = sessionsByPrefix(core, sessionRef)
      // Why keep an unknown full id: the chat may predate the sessions table, the waitings still name it.
      found.forEach((id) => seeds.add(id))
      if (found.length === 0 && sessionRef.length > 8) {
        seeds.add(sessionRef)
      }
    }
    addresses.push(...ref.addresses)
  }
  // A Lead handover names the next Lead by address; follow the chain (bounded: a loop stops on repeat).
  const seenAddresses = new Set<string>()
  const handover = core.db.prepare(
    'SELECT to_lead, to_session_id FROM lead_handovers WHERE from_lead = ? OR from_lead IN ' +
      '(SELECT session_id FROM sessions WHERE address = ?) ORDER BY at DESC LIMIT 1'
  )
  for (let i = 0; i < addresses.length && i < 200; i++) {
    const address = addresses[i]
    if (seenAddresses.has(address)) {
      continue
    }
    seenAddresses.add(address)
    sessionsByAddress(core, address).forEach((id) => seeds.add(id))
    const next = handover.get(address, address)
    if (next) {
      seeds.add(text(next, 'to_session_id'))
      addresses.push(text(next, 'to_lead'))
    }
  }
  // A handoff continues the same chat in a new session (sessions.parent_session_id).
  const continuation = core.db.prepare(
    'SELECT session_id FROM sessions WHERE parent_session_id = ?'
  )
  const queue = [...seeds]
  for (let i = 0; i < queue.length && i < 500; i++) {
    for (const row of continuation.all(queue[i])) {
      const id = text(row, 'session_id')
      if (!seeds.has(id)) {
        seeds.add(id)
        queue.push(id)
      }
    }
  }
  // One level of launches: a worker's own helpers belong to it, a brain chat's whole tree would not.
  const launched = core.db.prepare(
    "SELECT session_id FROM chat_links WHERE parent_session_id = ? AND via = 'launch'"
  )
  const roots = Array.from(seeds)
  for (const id of roots) {
    launched.all(id).forEach((row) => seeds.add(text(row, 'session_id')))
  }
  return [...seeds].sort()
}

export function lastActivity(core: PulseCore, chats: string[]): number {
  if (chats.length === 0) {
    return 0
  }
  const row = core.db
    .prepare(
      `SELECT MAX(last_activity_at) AS at FROM sessions WHERE session_id IN (${chats.map(() => '?').join(', ')})`
    )
    .get(...chats)
  return row && typeof row.at === 'number' ? row.at : 0
}
