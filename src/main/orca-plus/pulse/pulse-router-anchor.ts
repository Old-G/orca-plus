// Custom build (router v4 T3, owner 08.12 «делай»): the chat for a 👾, found without a model, from the chat
// event log. The anchor is our message the person answers: ours in the same thread; in a DM with no thread,
// our last message there before the answer. From its sender: the work it wrote for, that work's live chat
// (handoffs, chat 2, a Lead's handover); closed → its live Lead, else brought back (`--revive`).
// No anchor, or more than one work wrote in the DM since the person's last word → no answer (the dispatcher).
// Read only.
import {
  hqAnchorNoneWhy,
  hqAnchorWhy,
  type HqAnchorPlace,
  type HqAnchorResolution,
  type HqAnchorStep
} from '../../../shared/hq-router-anchor'
import { liveChainOf } from './pulse-chat-chain'
import type { PulseCore } from './pulse-core'
import { leadOfChat } from './pulse-router'
import { routerChatName } from './pulse-router-feed'
import { liveChatOf, ownerTaskOf, taskOfChat } from './pulse-router-graph'
import { isClosed } from './pulse-router-succession'

export type HqAnchorLookup = {
  channel: string
  /** The answer's own ts. */
  ts: string
  /** The thread's root when the answer is a reply. */
  threadTs: string | null
  venue: 'dm' | 'group' | 'channel'
  /** The answer's author (a DM's earlier word is theirs). */
  authorId: string | null
  /** The answer's own time: our message must be before it. */
  at: number
  /** In a DM, leave out what we sent inside its threads. */
  topLevelOnly?: boolean
}

type Send = { session: string | null; ts: string; at: number; work: string | null }

/** A DM with no earlier word of the person: our sends this long before our last one count as one talk. */
const DM_TALK_MS = 24 * 60 * 60_000
/** Their messages this close to the answer are one reply with it. */
const BURST_MS = 10 * 60_000

const tsMs = (ts: string): number => Math.round(Number.parseFloat(ts) * 1000)

function sendRow(core: PulseCore, channel: string, row: Record<string, unknown>): Send {
  // Why the binding: it holds the work the owner confirmed on the Approve card (a one-off's parent).
  const bound = core.db
    .prepare("SELECT task FROM router_bindings WHERE channel = ? AND ts = ? AND source = 'approve'")
    .get(channel, String(row.ts))
  return {
    session: typeof row.session_id === 'string' && row.session_id ? row.session_id : null,
    ts: String(row.ts),
    at: Number(row.at),
    work: typeof bound?.task === 'string' && bound.task ? bound.task : null
  }
}

/** Our newest message in the thread (its root included) before the answer. */
function threadAnchor(core: PulseCore, lookup: HqAnchorLookup, root: string): Send | null {
  const row = core.db
    .prepare(
      "SELECT session_id, ts, at FROM chat_events WHERE kind = 'send' AND channel = ? AND " +
        '(thread_ts = ? OR ts = ?) AND at <= ? AND ts IS NOT NULL AND ts <> ? ORDER BY at DESC, id DESC LIMIT 1'
    )
    .get(lookup.channel, root, root, lookup.at, lookup.ts)
  return row ? sendRow(core, lookup.channel, row) : null
}

/** The person's word in this DM before the answer, newest: a message the ledger kept or an earlier 👾. */
function lastWordBefore(core: PulseCore, lookup: HqAnchorLookup): number | null {
  const said = lookup.authorId
    ? core.db
        .prepare(
          'SELECT MAX(m.at) AS at FROM conversation_messages m JOIN conversations c ON c.id = m.conversation_id ' +
            "WHERE c.key LIKE ? AND m.direction = 'in' AND m.author_id = ? AND m.at < ? AND m.ts <> ?"
        )
        .get(`slack:${lookup.channel}:%`, lookup.authorId, lookup.at, lookup.ts)
    : undefined
  // Codex T3b r1: the cutoff in the query — a mark inside the burst must not hide an older one.
  // r2: rounded like tsMs, so the mark MAX picks is never dropped by the filter below.
  // Codex 08.12: only a mark on their own message is their word — the owner marking one of ours is not,
  // and taking it would hide an earlier chat's send. A mark keeps its message's author on the `mark` event.
  const marked = lookup.authorId
    ? core.db
        .prepare(
          "SELECT MAX(ts) AS ts FROM chat_events WHERE kind = 'mark' AND channel = ? AND ts < ? " +
            "AND ROUND(CAST(ts AS REAL) * 1000) < ? AND json_extract(detail, '$.authorId') = ?"
        )
        .get(lookup.channel, lookup.ts, lookup.at, lookup.authorId)
    : undefined
  const times = [
    typeof said?.at === 'number' ? said.at : null,
    typeof marked?.ts === 'string' ? tsMs(marked.ts) : null
  ].filter((at): at is number => at !== null && at < lookup.at)
  return times.length > 0 ? Math.max(...times) : null
}

/** Our sends in the DM since the person's last word (or within a day of our last), newest first. */
function dmSends(core: PulseCore, lookup: HqAnchorLookup): Send[] {
  const rows = core.db
    .prepare(
      "SELECT session_id, ts, at FROM chat_events WHERE kind = 'send' AND channel = ? AND at <= ? " +
        `AND ts IS NOT NULL ${lookup.topLevelOnly ? 'AND (thread_ts IS NULL OR thread_ts = ts) ' : ''}` +
        'ORDER BY at DESC, id DESC LIMIT 50'
    )
    .all(lookup.channel, lookup.at)
    .map((row) => sendRow(core, lookup.channel, row))
  if (rows.length === 0) {
    return []
  }
  const word = lastWordBefore(core, { ...lookup, at: lookup.at - BURST_MS })
  // Why: they spoke after our last message (not in this burst) — they answered it; this is a new word.
  if (word !== null && word > rows[0].at) {
    return []
  }
  const since = word ?? rows[0].at - DM_TALK_MS
  return rows.filter((send, index) => index === 0 || send.at > since)
}

/** `live`: the work's chat before the closed-chat fallback (its Lead or a revive) — one work, one live. */
type Resolved = {
  target: string
  revive: boolean
  /** The sender wrote for another chat's work: its answer is never sent without the owner. */
  otherWork: boolean
  chain: HqAnchorStep[]
  live: string
}

/** `from`, the chats it handed off to and the Lead it was handed over to; the last one is live. */
function successorsOf(core: PulseCore, from: string): { live: string; steps: HqAnchorStep[] } {
  const handoffs = liveChainOf(core, from)
  const steps = handoffs.slice(1).map((chat): HqAnchorStep => ({ kind: 'handoff', chat }))
  const live = liveChatOf(core, from)
  if (live !== (handoffs.at(-1) ?? from)) {
    steps.push({ kind: 'lead-handover', chat: live })
  }
  return { live, steps }
}

/** From the chat that sent our message to the chat that takes the answer now: who asked, or the chat that
 *  carries it on; only when none is open, the work it wrote for. */
export function routerAnchorChain(
  core: PulseCore,
  sender: string,
  confirmed: string | null = null
): Resolved {
  const chain: HqAnchorStep[] = [{ kind: 'anchor', chat: sender }]
  const work = confirmed ?? ownerTaskOf(core, sender)
  // Why the work: a one-off chat (an «ask HQ», a «send this as is») writes for its parent's work.
  const otherWork = work !== sender && work !== taskOfChat(core, sender)
  const { live, steps } = successorsOf(core, otherWork ? work : sender)
  if (otherWork) {
    const asked = successorsOf(core, sender)
    if (!isClosed(core, asked.live)) {
      chain.push(...asked.steps)
      return { target: asked.live, revive: false, otherWork, chain, live }
    }
    chain.push({ kind: 'work', chat: work })
  }
  chain.push(...steps)
  if (!isClosed(core, live)) {
    return { target: live, revive: false, otherWork, chain, live }
  }
  const lead = leadOfChat(core, live)
  if (lead && lead !== live && !isClosed(core, lead)) {
    chain.push({ kind: 'lead', chat: lead })
    return { target: lead, revive: false, otherWork, chain, live }
  }
  chain.push({ kind: 'revive', chat: live })
  return { target: live, revive: true, otherWork, chain, live }
}

/**
 * Custom build (router v4 T3): the chat a 👾 goes to by its anchor, with the chain as one line; or no
 * answer and why (no-anchor / two-chats / no-chat), for the dispatcher.
 */
export function routerAnchorResolve(core: PulseCore, given: HqAnchorLookup): HqAnchorResolution {
  // Why the ts too: a draft may carry the routing time; our message must be before the answer itself.
  const own = tsMs(given.ts)
  const lookup = { ...given, at: Number.isFinite(own) ? Math.min(given.at, own) : given.at }
  const names = (id: string): string => routerChatName(core, id)
  const none = (
    reason: 'no-anchor' | 'two-chats' | 'no-chat',
    anchor: HqAnchorPlace | null,
    candidates: string[] = []
  ): HqAnchorResolution => ({
    ok: false,
    reason,
    anchor,
    candidates,
    why: hqAnchorNoneWhy(reason, candidates, names)
  })
  const root = lookup.threadTs && lookup.threadTs !== lookup.ts ? lookup.threadTs : null
  let send: Send | null = null
  let via: HqAnchorPlace['via'] = 'thread'
  if (root) {
    send = threadAnchor(core, lookup, root)
  } else if (lookup.venue !== 'channel') {
    via = 'dm'
    const sends = dmSends(core, lookup)
    send = sends[0] ?? null
    // Why by the work's live chat, not the sender: a chat and its chat 2 writing to them are one work.
    // Codex T3b r1: not by the final target — two closed works under one Lead are still two works.
    const chains = sends
      .filter((s) => s.session)
      .map((s) => routerAnchorChain(core, s.session!, s.work))
    const works = new Set(chains.map((chain) => chain.live))
    if (works.size > 1) {
      // Codex T3b r2: name the works' chats, not the Lead both may fall back to.
      return none('two-chats', send ? placeOf(lookup.channel, send, via) : null, [...works])
    }
  }
  if (!send) {
    return none('no-anchor', null)
  }
  const anchor = placeOf(lookup.channel, send, via)
  if (!send.session) {
    return none('no-chat', anchor)
  }
  const resolved = routerAnchorChain(core, send.session, send.work)
  return {
    ok: true,
    target: resolved.target,
    revive: resolved.revive,
    ...(resolved.otherWork ? { otherWork: true } : {}),
    anchor,
    chain: resolved.chain,
    why: hqAnchorWhy(anchor, resolved.chain, names)
  }
}

function placeOf(channel: string, send: Send, via: HqAnchorPlace['via']): HqAnchorPlace {
  return { channel, ts: send.ts, via, at: send.at }
}
