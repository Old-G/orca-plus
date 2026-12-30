// Custom build (hq-lead-successor, R3a 29.11): a Lead's address outlives a handover. What `orca chat send`
// or a held batch brings to a Lead whose plan names a new Lead goes to the new one (hq-lead-of decides).
// LB1 (31.12): one rule for direct and held messages — the open chat that has the work by the records.
import type { HqLeadResult } from '../../shared/hq-lead-of'
import type { HqThreadsDeps } from './hq-journal-threads'

/** Custom build (hq-lead-successor, R3a): the line that tells the new Lead whom a message was for. */
export function hqLeadPassedOnLine(oldLead: string): string {
  return `(sent to ${oldLead}, which no longer leads this plan; Orca+ passed it to you, its Lead now)`
}

/**
 * Custom build (hq-lead-successor, R3a 29.11): the Lead that took over from `target`, when its plan says
 * so. Not for a message from the new Lead itself (it may still ask the old one something) nor the old
 * Lead's own. A plan that cannot be read changes nothing: the message goes as before.
 */
export async function hqLeadSuccessorOf(
  deps: Pick<HqThreadsDeps, 'leadSuccessor'> & {
    pulse: Pick<HqThreadsDeps['pulse'], 'getSession' | 'liveSessionOf'>
  },
  target: { sessionId: string },
  from: string | null
): Promise<HqLeadResult | null> {
  if (!deps.leadSuccessor) {
    return null
  }
  const address = deps.pulse.getSession(target.sessionId)?.address ?? null
  const next = await deps
    .leadSuccessor({ sessionId: target.sessionId, address })
    .catch((error: unknown) => {
      console.warn('[hq-lead-successor] plans not read:', error)
      return null
    })
  if (!next || next.sessionId === target.sessionId) {
    return null
  }
  const sender = from ? (deps.pulse.liveSessionOf?.(from) ?? from) : null
  if (sender && (sender === next.sessionId || from === target.sessionId)) {
    return null
  }
  return next
}

export type HqOpenChatDeps = Pick<HqThreadsDeps, 'openTabs'> & {
  pulse: Pick<HqThreadsDeps['pulse'], 'deliverySession' | 'liveSessionOf' | 'recordedChain'>
}

/**
 * LB1: the chat that has `id`'s work now: the end of its handoffs, or, when that one is closed, the last
 * open chat its records name. With none open, the end as before; null when no single chat continues it.
 */
export function hqOpenChatOf(deps: HqOpenChatDeps, id: string): string | null {
  const { pulse } = deps
  const end = pulse.deliverySession ? pulse.deliverySession(id) : (pulse.liveSessionOf?.(id) ?? id)
  const open = deps.openTabs?.() ?? null
  if (!open || (end && open.has(end))) {
    return end
  }
  return pulse.recordedChain?.(id)?.findLast((chat) => open.has(chat)) ?? end
}

/**
 * LB1: who gets a message for `target` — the Lead its plan names now, unless only `target`'s own chain is
 * open. `recordedOnly`: a chat known by its thread alone does not count, as it may be a stranger there.
 */
export async function hqRecipientOf(
  deps: Parameters<typeof hqLeadSuccessorOf>[0] & HqOpenChatDeps,
  target: string,
  from: string | null,
  recordedOnly = false
): Promise<{ sessionId: string | null; tookOver: HqLeadResult | null }> {
  const own = hqOpenChatOf(deps, target)
  const successor =
    (await hqLeadSuccessorOf(deps, { sessionId: target }, from)) ??
    // Why again (Codex 22.12): the plan can name the Lead by its chat after a handoff.
    (own && own !== target ? await hqLeadSuccessorOf(deps, { sessionId: own }, from) : null)
  const tookOver = recordedOnly && successor?.byThreadOnly ? null : successor
  const next = tookOver && hqOpenChatOf(deps, tookOver.sessionId)
  const open = deps.openTabs?.()
  return next && (!open || open.has(next) || !own || !open.has(own))
    ? { sessionId: next, tookOver }
    : { sessionId: own, tookOver: null }
}
