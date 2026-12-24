import { hqLikelySameLeadWork, hqSameLeadTask } from '../../../shared/hq-chat-role'
import type { OgeRow, OgeTx } from '../../store/oge-tx'
import { chainOf, continuedBy, earlierOf, originOf } from './work-chain'
import { leadRoleOf } from './work-leads'
import { isOwnWork } from './work-of-chat'

const MAX_HOPS = 32

/** By which record the chat was found: it wrote here itself, took over from the one that did, leads that one,
 *  or leads the work. */
export type LiveVia = 'same' | 'successor' | 'lead' | 'work-lead'
export type LiveChat = { chat: string; via: LiveVia }

/** The one rule for «open»: neither closed in Orca+ nor finished with by OGE. Takes a whole row of `chat`. */
export const isOpenChat = (tx: OgeTx, row: OgeRow | undefined): boolean =>
  !!row &&
  row.closed_at === null &&
  row.state !== 'closed' &&
  tx.all('SELECT 1 FROM works_over WHERE chat = ?', String(row.id)).length === 0

/** The next lead a lead launched for the very same task. */
function launchedSuccessor(tx: OgeTx, row: OgeRow): string | null {
  // Why the recorded role: this chat gets messages, and an address alone is a guess.
  if (!leadRoleOf(row) || !row.role || !row.address) {
    return null
  }
  const known = (address: string): boolean =>
    tx.all('SELECT 1 FROM chat WHERE address = ? LIMIT 1', address).length > 0
  const next = tx
    .all(
      `SELECT c.id, c.address FROM works_origin o JOIN chat c ON c.id = o.chat
       WHERE o.launched_by = ? AND c.role = ? AND c.address IS NOT NULL ORDER BY o.at DESC`,
      String(row.id),
      String(row.role)
    )
    .find((lead) => hqSameLeadTask(String(row.address), String(lead.address), known))
  return next ? String(next.id) : null
}

type Step = { chats: string[]; at: number }

/** Where a record says the conversation went from `chat`: a handoff, a handover, a launched next lead. */
function stepFrom(tx: OgeTx, chat: string, since: number): Step {
  const next = continuedBy(tx, chat)
  if (next.length > 0) {
    return { chats: next, at: since }
  }
  const row = tx.get('chat', chat)
  // Why the whole chain: a handover may stand on the id of an earlier chat of this conversation.
  const chain = earlierOf(tx, chat)
  // Why only later ones: with A → B → A the first record still stands here, and A leads.
  const handover = tx.all(
    `SELECT to_chat, at FROM works_handover WHERE from_ref IN (SELECT value FROM json_each(?))
       AND to_chat NOT IN (SELECT value FROM json_each(?)) AND at > ? ORDER BY at DESC LIMIT 1`,
    JSON.stringify(row?.address ? [...chain, row.address] : chain),
    JSON.stringify(chain),
    since
  )[0]
  if (handover) {
    return { chats: [String(handover.to_chat)], at: Number(handover.at) }
  }
  const launched = row ? launchedSuccessor(tx, row) : null
  return { chats: launched ? [launched] : [], at: since }
}

/** The open chat at the end of what `start` handed on; null when it is closed or there are two. */
export function liveSuccessorOf(tx: OgeTx, start: string): string | null {
  const ends = new Set<string>()
  const seen = new Set<string>()
  let queue: { chat: string; since: number }[] = [{ chat: start, since: 0 }]
  for (let hop = 0; hop < MAX_HOPS && queue.length > 0; hop++) {
    const following: typeof queue = []
    for (const { chat, since } of queue) {
      seen.add(chat)
      const step = stepFrom(tx, chat, since)
      const fresh = step.chats.filter((next) => !seen.has(next))
      if (fresh.length === 0) {
        // Why the last of a circle: A → B → A ends where the newest record points.
        ends.add(step.chats.at(0) ?? chat)
      }
      following.push(...fresh.map((next) => ({ chat: next, since: step.at })))
    }
    queue = following
  }
  const open = [...ends].filter((chat) => isOpenChat(tx, tx.get('chat', chat)))
  if (open.length > 0) {
    return open.length === 1 ? open[0]! : null
  }
  // The conversation goes on in another chat under the very same address; two of them say nothing.
  const address = tx.get('chat', start)?.address
  const same = address
    ? tx
        .all('SELECT * FROM chat WHERE address = ?', String(address))
        .filter((row) => isOpenChat(tx, row))
    : []
  const current = same.filter((row) => continuedBy(tx, String(row.id)).length === 0)
  return current.length === 1 ? String(current[0]!.id) : null
}

/** Who leads this chat, now or at the moment `at`: the lead it was moved to, else the chat that launched it. */
export function leadOfChat(tx: OgeTx, chat: string, at: number | null = null): string | null {
  const move = tx.all(
    `SELECT lead FROM works_move WHERE chat IN (SELECT value FROM json_each(?)) AND at <= ?
     ORDER BY at DESC LIMIT 1`,
    JSON.stringify(chainOf(tx, chat)),
    at ?? Number.MAX_SAFE_INTEGER
  )[0]
  return move
    ? move.lead === null
      ? null
      : String(move.lead)
    : (originOf(tx, earlierOf(tx, chat).at(-1)!)?.launchedBy ?? null)
}

const servesWork = (tx: OgeTx, chat: string, work: string): boolean =>
  tx.all(
    `SELECT 1 FROM works_chat WHERE chat = ?1 AND work_id = ?2
     UNION SELECT 1 FROM works_lead WHERE chat = ?1 AND work_id = ?2`,
    chat,
    work
  ).length > 0

/** The chat that carries `work` on now. Pass `chat` — who wrote in this place last — whenever it is known.
 *  Null: no record leads to an open chat, or it leads to two. */
export function liveChatOfWork(
  tx: OgeTx,
  work: string,
  options: { chat?: string | null } = {}
): LiveChat | null {
  const own = isOwnWork(work)
  const last = options.chat ?? (work.startsWith('chat:') ? work.slice(5) : null)
  if (last) {
    const next = liveSuccessorOf(tx, last)
    if (next) {
      return { chat: next, via: next === last ? 'same' : 'successor' }
    }
    const lead = leadOfChat(tx, last)
    // Why the check: the lead of a chat that moved on may lead another work by now.
    const live = lead && (own || servesWork(tx, lead, work)) ? liveSuccessorOf(tx, lead) : null
    if (live) {
      return { chat: live, via: 'lead' }
    }
  }
  const plan = own ? null : tx.all('SELECT lead FROM works_plan WHERE work_id = ?', work)[0]?.lead
  const live = plan ? liveSuccessorOf(tx, String(plan)) : null
  return live ? { chat: live, via: 'work-lead' } : null
}

/** A guess, never an address: the one open lead whose name is like `address`; two alike → null. */
export function guessLeadByName(tx: OgeTx, address: string): string | null {
  const alike = tx
    .all("SELECT * FROM chat WHERE address LIKE '%lead-%' AND closed_at IS NULL")
    .filter(
      (row) =>
        isOpenChat(tx, row) && row.address && hqLikelySameLeadWork(address, String(row.address))
    )
  const live = new Set(alike.map((row) => liveSuccessorOf(tx, String(row.id))))
  live.delete(null)
  return live.size === 1 ? [...live][0]! : null
}
