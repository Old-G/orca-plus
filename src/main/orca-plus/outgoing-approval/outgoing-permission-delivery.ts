// Custom build (agent-permission, Codex 19.12 P1): the owner's answer to an agent's go-ahead request is
// saved first, then delivered to the chat that asked. Until that chat takes it the decision is kept
// «pending», so the card stays open and the same answer can be sent again; a different one is refused.
import { readOutgoingSentContext } from '../../../shared/outgoing-approval/outgoing-sent-context'
import { pulsePermissionAuthor } from '../../../shared/pulse-permission'
import type { PulseDecision } from '../../../shared/pulse-types'
import type { PulseDb } from '../pulse/pulse-db'

type Pulse = Pick<PulseDb, 'getDraft' | 'decideDraft' | 'listDecisions' | 'setDecisionContext'>

const DEPTH = 500

function decisionOf(pulse: Pulse, draftId: string): PulseDecision | null {
  return (
    pulse
      .listDecisions({ kind: 'approval', limit: DEPTH })
      .find((decision) => decision.draftId === draftId) ?? null
  )
}

/** Settles an agent's own draft (no held call). Throws when it was already answered otherwise. */
export function settleAgentDraft(pulse: Pulse, id: string, outcome: 'approved' | 'rejected'): void {
  const draft = pulse.getDraft(id)
  if (draft && !draft.call && draft.status === outcome) {
    const delivery = decisionOf(pulse, id)?.sentContext?.permissionDelivery
    if (delivery === 'pending') {
      return
    }
    if (delivery === 'delivered') {
      throw new Error(`outgoing-approval: ${id} was already answered and delivered`)
    }
  }
  if (!draft || draft.call || draft.status !== 'pending') {
    throw new Error(`outgoing-approval: ${id} is not a pending agent draft`)
  }
  const author = pulsePermissionAuthor(draft)
  pulse.decideDraft(
    id,
    outcome,
    undefined,
    author
      ? readOutgoingSentContext({ agentSessionId: author, permissionDelivery: 'pending' })
      : null
  )
}

/** The asking chat took the owner's answer: the card may close. */
export function markPermissionDelivered(pulse: Pulse, id: string): void {
  const decision = decisionOf(pulse, id)
  const context = decision?.sentContext
  if (!decision || context?.permissionDelivery !== 'pending') {
    return
  }
  pulse.setDecisionContext(decision.id, { ...context, permissionDelivery: 'delivered' })
}
