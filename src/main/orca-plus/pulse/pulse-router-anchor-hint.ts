// Custom build (router v4 T3b, owner 08.12 «давай А»): the anchor resolver as a hint, never a decision.
// On each 👾 the resolver's candidate chat and its chain «why here» (or «no answer: no-anchor / two-chats /
// no-chat») go to the chat event log as one `anchor_hint` event per message; the dispatcher (T4) and the
// card (T5) read it back. Nothing here sends, binds or changes the route — a failure only warns.
import type { HqAnchorResolution } from '../../../shared/hq-router-anchor'
import { appendChatEvent } from './pulse-chat-events'
import type { PulseCore } from './pulse-core'
import { routerAnchorResolve, type HqAnchorLookup } from './pulse-router-anchor'

export type HqAnchorHint = HqAnchorResolution & {
  at: number
  /** When the owner chose a chat for this thread; only a fresh hint reads it. */
  chosenAt?: number
}

function ownerChoiceAt(core: PulseCore, lookup: HqAnchorLookup): { chosenAt?: number } {
  const row = core.db
    .prepare("SELECT at FROM router_bindings WHERE channel = ? AND ts = ? AND source = 'choice'")
    .get(lookup.channel, `choice:${lookup.threadTs}`)
  return row ? { chosenAt: Number(row.at) } : {}
}

const dedupeOf = (channel: string, ts: string): string => `anchor_hint:${channel}:${ts}`

/** Resolves the 👾's chat by its anchor and logs it once per message; null when it could not be read. A
 *  message already hinted is not resolved again: the first hint is the one as of the mark. */
export function recordAnchorHint(
  core: PulseCore,
  lookup: HqAnchorLookup,
  at: number
): HqAnchorHint | null {
  try {
    const kept = anchorHintOf(core, lookup.channel, lookup.ts)
    if (kept) {
      return kept
    }
    const resolved = routerAnchorResolve(core, lookup)
    appendChatEvent(core, {
      kind: 'anchor_hint',
      at,
      sessionId: resolved.ok ? resolved.target : null,
      channel: lookup.channel,
      ts: lookup.ts,
      threadTs: lookup.threadTs && lookup.threadTs !== lookup.ts ? lookup.threadTs : null,
      ref: `slack:${lookup.channel}:${lookup.ts}`,
      detail: resolved,
      dedupe: dedupeOf(lookup.channel, lookup.ts)
    })
    return { ...resolved, at }
  } catch (error) {
    console.warn('[router-anchor] hint failed', lookup.channel, lookup.ts, error)
    return null
  }
}

/** The anchor resolved again as of now, logged nowhere (Codex 09.12): the send-time recheck must not trust
 *  the hint kept from the mark — another chat may have sent in that conversation since. Null when unread. */
export function freshAnchorHint(
  core: PulseCore,
  lookup: HqAnchorLookup,
  at: number
): HqAnchorHint | null {
  try {
    return { ...routerAnchorResolve(core, lookup), at, ...ownerChoiceAt(core, lookup) }
  } catch (error) {
    console.warn('[router-anchor] fresh resolve failed', lookup.channel, lookup.ts, error)
    return null
  }
}

/** The hint logged for a message, or null (none yet, no log table, or an unreadable row). */
export function anchorHintOf(core: PulseCore, channel: string, ts: string): HqAnchorHint | null {
  let row: Record<string, unknown> | undefined
  try {
    row = core.db
      .prepare('SELECT at, detail FROM chat_events WHERE dedupe = ?')
      .get(dedupeOf(channel, ts)) as Record<string, unknown> | undefined
  } catch {
    return null
  }
  if (!row || typeof row.detail !== 'string') {
    return null
  }
  try {
    const detail: unknown = JSON.parse(row.detail)
    return detail && typeof detail === 'object' && typeof Reflect.get(detail, 'ok') === 'boolean'
      ? { ...(detail as HqAnchorResolution), at: Number(row.at) }
      : null
  } catch {
    return null
  }
}
