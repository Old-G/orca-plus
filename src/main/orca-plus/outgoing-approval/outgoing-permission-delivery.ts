// Custom build (agent-permission, Codex 19.12 P1): the owner's answer to an agent's go-ahead request is
// saved first — with its full text and one delivery id — then sent to the chat that asked under that id.
// Until that chat takes it the decision stays «pending»: the card stays open and a retry resends the
// saved answer under the same id, so the chat gets it once; a different answer is refused.
import { readOutgoingSentContext } from '../../../shared/outgoing-approval/outgoing-sent-context'
import type { OutgoingSentContext } from '../../../shared/outgoing-approval/outgoing-sent-context'
import { pulsePermissionAuthor } from '../../../shared/pulse-permission'
import type { PulseDecision } from '../../../shared/pulse-types'
import type { PulseDb } from '../pulse/pulse-db'
import { NativeTurnRejectedError } from '../waiting-replies/deliver-waiting-reply'
import { mintAgentSessionOperationId } from '../../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'

// Why (Codex 19.12): the native host takes only its own operation id format.
const newDeliveryId = (): string => mintAgentSessionOperationId(Date.now())

type Pulse = Pick<
  PulseDb,
  'getDraft' | 'decideDraft' | 'listDecisions' | 'setDecisionContextNotified'
>

function decisionOf(pulse: Pulse, draftId: string): PulseDecision | null {
  return pulse.listDecisions({ kind: 'approval', draftId, limit: 1 })[0] ?? null
}

type Delivery = { decisionId: string; author: string; context: OutgoingSentContext }

function pendingDelivery(decision: PulseDecision | null): Delivery | null {
  const context = decision?.sentContext
  return decision &&
    context?.permissionDelivery === 'pending' &&
    context.agentSessionId &&
    context.permissionDeliveryId &&
    context.permissionText
    ? { decisionId: decision.id, author: context.agentSessionId, context }
    : null
}

/**
 * Settles an agent's own draft (no held call). With `text`, a permission answer: the decision keeps the
 * text and a delivery id until the chat takes it. Returns what is still to deliver, else null.
 */
export function settleAgentDraft(
  pulse: Pulse,
  id: string,
  outcome: 'approved' | 'rejected',
  text?: string
): Delivery | null {
  const draft = pulse.getDraft(id)
  if (draft && !draft.call && draft.status === outcome) {
    const decision = decisionOf(pulse, id)
    const pending = pendingDelivery(decision)
    if (pending) {
      return pending
    }
    if (decision?.sentContext?.permissionDelivery === 'delivered') {
      throw new Error(`outgoing-approval: ${id} was already answered and delivered`)
    }
  }
  if (!draft || draft.call || draft.status !== 'pending') {
    throw new Error(`outgoing-approval: ${id} is not a pending agent draft`)
  }
  const author = text?.trim() ? pulsePermissionAuthor(draft) : null
  const context = author
    ? readOutgoingSentContext({
        agentSessionId: author,
        permissionDelivery: 'pending',
        permissionDeliveryId: newDeliveryId(),
        permissionText: text
      })
    : null
  const { decision } = pulse.decideDraft(id, outcome, undefined, context)
  return pendingDelivery(decision)
}

export type PermissionAnswerDeps = {
  pulse: Pulse
  /** Sends `text` to that chat itself under `operationId`; throws when the chat did not take it. */
  send: (sessionId: string, text: string, operationId: string) => Promise<void>
}

/** The owner's Approve / Reject on an agent's request: saved, then delivered to the chat that asked. */
export async function answerAgentPermission(
  deps: PermissionAnswerDeps,
  id: string,
  outcome: 'approved' | 'rejected',
  text: string
): Promise<void> {
  const delivery = settleAgentDraft(deps.pulse, id, outcome, text)
  if (!delivery) {
    return
  }
  const { decisionId, author, context } = delivery
  try {
    await deps.send(author, context.permissionText ?? text, context.permissionDeliveryId ?? id)
  } catch (error) {
    const current = pendingDelivery(decisionOf(deps.pulse, id))
    // Why: a fresh id lets the next press reach the chat; the old one only replays the refusal. Only the
    // attempt that used the current id rotates it, so overlapping attempts never send under a third.
    if (
      error instanceof NativeTurnRejectedError &&
      current &&
      current.context.permissionDeliveryId === context.permissionDeliveryId
    ) {
      deps.pulse.setDecisionContextNotified(decisionId, {
        ...current.context,
        permissionDeliveryId: newDeliveryId()
      })
    }
    throw error
  }
  deps.pulse.setDecisionContextNotified(decisionId, { ...context, permissionDelivery: 'delivered' })
}
