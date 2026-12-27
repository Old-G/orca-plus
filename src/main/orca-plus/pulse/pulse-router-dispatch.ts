// Custom build (router v4 T4, owner 08.12 «делай», variant а): the dispatcher for a 👾 the router could only
// guess (Jev's pick, a topic, the fallback). The anchor resolver's answer (T3b) is the evidence: it sends by
// itself only when that evidence is direct and fresh and no other chat of the same work is alive to dispute
// it; anything else stays the owner's card. A wrong send costs more than a card, so every doubt is a card.
// Measured on the gold set: `node scripts/router-offline-eval.mjs gold.jsonl --replay --dispatch`.
// Read only.
import type { HqAnchorResolution, HqAnchorStepKind } from '../../../shared/hq-router-anchor'
import type { PulseCore } from './pulse-core'
import type { SqliteRow } from '../../sqlite/sqlite-statement'
import { optionalText } from './pulse-row-fields'
import { isClosed, liveChatOf } from './pulse-router-succession'

/** Our message older than this is not what they answer (T4 gold: the misses were 23.6 h and 37.3 h). */
export const DISPATCH_MAX_AGE_MS = 12 * 60 * 60_000
/** Another chat of the target's work active this close to the answer disputes it (two live chats). */
export const DISPATCH_SIBLING_MS = 2 * 60 * 60_000

/** Direct steps only: a one-off's parent (`work`), a closed chat's Lead or a revive are guesses. */
const DIRECT: ReadonlySet<HqAnchorStepKind> = new Set(['anchor', 'handoff', 'lead-handover'])

export type HqDispatchWhyNot =
  /** The resolver had no answer (no-anchor / two-chats / no-chat). */
  | 'no-anchor'
  /** A group DM with no thread: our last message there is not by the person's reply. */
  | 'group'
  /** A DM with no thread: who wrote last there is only offered (lead 27.12). */
  | 'dm'
  | 'stale'
  /** The chain goes through a one-off's work, a Lead fallback or a revive. */
  | 'indirect'
  /** Another chat of the same work was active near the answer. */
  | 'contested'
  /** The hint's chat closed or passed its work on (a handoff, a Lead handover) since the hint was made. */
  | 'moved'

export type HqDispatch =
  | { auto: true; target: string; why: string }
  | { auto: false; whyNot: HqDispatchWhyNot }

/** «lead-orca-…-3» and «lead-orca-…» are one work's chats (chat 2, chat 3). Only a one- or two-digit
 *  chat suffix is cut: «w-dev-12345» keeps its task number, so «w-dev-12345-2» is its chat 2. */
export function dispatchAddressBase(address: string | null | undefined): string | null {
  const base = address?.trim().replace(/-\d{0,2}$/, '')
  return base ? base : null
}

const text = (row: SqliteRow | undefined, column: string): string | null =>
  (row ? optionalText(row, column)?.trim() : null) || null

/** The live chats of the target's work, other than it, active since `since`: the same address base or the
 *  same recorded task. */
function siblingsOf(core: PulseCore, target: string, since: number): string[] {
  const own = core.db
    .prepare('SELECT address, task_ref FROM sessions WHERE session_id = ?')
    .get(target)
  const base = dispatchAddressBase(text(own, 'address'))
  const task = text(own, 'task_ref')
  if (!base && !task) {
    return []
  }
  return core.db
    .prepare(
      "SELECT session_id, address, task_ref FROM sessions WHERE session_id <> ? AND closed_at IS NULL AND state <> 'closed' " +
        'AND last_activity_at >= ?'
    )
    .all(target, since)
    .filter(
      (row) =>
        (base !== null && dispatchAddressBase(text(row, 'address')) === base) ||
        (task !== null && text(row, 'task_ref') === task)
    )
    .flatMap((row) => text(row, 'session_id') ?? [])
}

/**
 * The dispatcher's call for one 👾 by its anchor hint: send to the hint's chat, or leave the card (and why).
 * `at` is the answer's own time; `venue` its place.
 */
export function routerDispatch(
  core: PulseCore,
  hint: HqAnchorResolution | null,
  answer: { at: number; venue: 'dm' | 'group' | 'channel' }
): HqDispatch {
  if (!hint?.ok) {
    return { auto: false, whyNot: 'no-anchor' }
  }
  if (hint.anchor.via === 'dm') {
    return { auto: false, whyNot: answer.venue === 'group' ? 'group' : 'dm' }
  }
  if (answer.at - hint.anchor.at > DISPATCH_MAX_AGE_MS) {
    return { auto: false, whyNot: 'stale' }
  }
  if (hint.revive || hint.otherWork || !hint.chain.every((step) => DIRECT.has(step.kind))) {
    return { auto: false, whyNot: 'indirect' }
  }
  // Codex 08.12: the hint was made before the model ran; the chat may have closed or handed over since.
  if (isClosed(core, hint.target) || liveChatOf(core, hint.target) !== hint.target) {
    return { auto: false, whyNot: 'moved' }
  }
  if (siblingsOf(core, hint.target, answer.at - DISPATCH_SIBLING_MS).length > 0) {
    return { auto: false, whyNot: 'contested' }
  }
  return { auto: true, target: hint.target, why: hint.why }
}
