// Custom build (hq-lead-successor, R3a 29.11): a Lead's address outlives a handover. What `orca chat send`
// or a held batch brings to a Lead whose plan names a new Lead goes to the new one (hq-lead-of decides).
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
  deps: Pick<HqThreadsDeps, 'leadSuccessor' | 'chatLeadOf'> & {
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
  // Why (Codex 02.12): a chat given to the old Lead after its handover reports to it; the handover
  // covers the team it handed on, not chats it leads now.
  const senderLead = sender ? (deps.chatLeadOf?.(sender) ?? null) : null
  if (senderLead && (deps.pulse.liveSessionOf?.(target.sessionId) ?? target.sessionId) === senderLead) {
    return null
  }
  return next
}
