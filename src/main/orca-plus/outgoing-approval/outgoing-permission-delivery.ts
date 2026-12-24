// Custom build (agent-permission, Codex 19.12 P1): the owner's answer to an agent's go-ahead request is
// saved first — with its full text and one delivery id — and the card asks nothing more. Orca+ then
// carries it to the chat that asked under that id until the chat takes it, across a restart too. Only an
// answer the chat did not take comes back to the owner, to send the same answer again.
import { readOutgoingSentContext } from '../../../shared/outgoing-approval/outgoing-sent-context'
import type { OutgoingSentContext } from '../../../shared/outgoing-approval/outgoing-sent-context'
import { pulsePermissionAuthor } from '../../../shared/pulse-permission'
import type { PulseDecision } from '../../../shared/pulse-types'
import type { PulseDb } from '../pulse/pulse-db'
import type { PhoneDecision } from '../pulse/pulse-decisions'
import {
  NativeTurnQueuedError,
  NativeTurnRejectedError
} from '../waiting-replies/deliver-waiting-reply'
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

function undelivered(decision: PulseDecision | null): Delivery | null {
  const context = decision?.sentContext
  return decision &&
    (context?.permissionDelivery === 'pending' || context?.permissionDelivery === 'failed') &&
    context.agentSessionId &&
    context.permissionDeliveryId &&
    context.permissionText
    ? { decisionId: decision.id, author: context.agentSessionId, context }
    : null
}

/** Settles an agent's own draft (no held call). With `text`, a permission answer: the decision keeps the
 *  text and a delivery id until the chat takes it. */
export function settleAgentDraft(
  pulse: Pulse,
  id: string,
  outcome: 'approved' | 'rejected',
  text?: string,
  phone?: PhoneDecision
): void {
  const draft = pulse.getDraft(id)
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
  pulse.decideDraft(id, outcome, undefined, context, phone)
}

/** Where a sent answer stands. `held`: the chat's queue keeps it until someone acts; `unknown`: the chat
 *  cannot say, so only the same id is safe to send again. */
export type PermissionTurnState = 'accepted' | 'rejected' | 'held' | 'waiting' | 'unknown'

export type PermissionCourierDeps = {
  pulse: () => Pulse & Pick<PulseDb, 'listUndeliveredPermissions'>
  /** Sends `text` to that chat itself under `operationId`; throws when the chat has not taken it. */
  send: (sessionId: string, text: string, operationId: string) => Promise<void>
  /** Waits a while for the sent answer to settle; `waiting` when it has not. */
  state: (sessionId: string, operationId: string) => Promise<PermissionTurnState>
  /** Takes a held answer out of the chat's queue; true only once it is out. */
  withdraw: (sessionId: string, operationId: string) => Promise<boolean>
  /** His decision is on its way to a chat with a note; only that one may settle the request. */
  deciding: (draftId: string) => boolean
  /** The pause before the same answer is tried again. */
  wait: () => Promise<void>
}

export type PermissionCourier = {
  /** Saves the owner's answer, or takes up one the chat did not take (`again`), and carries it on. */
  answer: (
    id: string,
    outcome: 'approved' | 'rejected' | 'again',
    text: string,
    phone?: PhoneDecision
  ) => void
  /** After a start: carries on the answers the last run did not finish. */
  resume: () => void
}

const TRIES = 2
// Why: right after a start the chats are still coming back.
const TRIES_AFTER_START = 6

export function createPermissionCourier(deps: PermissionCourierDeps): PermissionCourier {
  const carrying = new Set<string>()

  const save = (delivery: Delivery, change: Partial<OutgoingSentContext>): Delivery => {
    const context = { ...delivery.context, ...change }
    deps.pulse().setDecisionContextNotified(delivery.decisionId, context)
    return { ...delivery, context }
  }

  const sendAndFollow = async ({ author, context }: Delivery): Promise<PermissionTurnState> => {
    const operationId = context.permissionDeliveryId ?? ''
    let refused: PermissionTurnState = 'unknown'
    try {
      await deps.send(author, context.permissionText ?? '', operationId)
      return 'accepted'
    } catch (error) {
      if (error instanceof NativeTurnRejectedError) {
        refused = 'rejected'
      } else if (!(error instanceof NativeTurnQueuedError)) {
        console.warn('[agent-permission] the chat did not take the answer yet:', error)
      }
    }
    // Why ask after a refusal too: the chat's queue may have kept the refused answer to retry it.
    let state = await deps.state(author, operationId)
    while (state === 'waiting') {
      state = await deps.state(author, operationId)
    }
    return state === 'unknown' ? refused : state
  }

  const carry = async (draftId: string, tries: number, pressed: boolean): Promise<void> => {
    let delivery = undelivered(decisionOf(deps.pulse(), draftId))
    let takeBack = pressed
    for (let left = tries - 1; delivery;) {
      const state = await sendAndFollow(delivery)
      if (state === 'accepted') {
        save(delivery, { permissionDelivery: 'delivered' })
        return
      }
      if (state === 'unknown' && left > 0) {
        left -= 1
        await deps.wait()
        continue
      }
      if (
        state === 'held' &&
        takeBack &&
        (await deps.withdraw(delivery.author, delivery.context.permissionDeliveryId ?? ''))
      ) {
        takeBack = false
        delivery = save(delivery, { permissionDeliveryId: newDeliveryId() })
        continue
      }
      save(delivery, {
        permissionDelivery: 'failed',
        permissionFailures: (delivery.context.permissionFailures ?? 0) + 1,
        // Why: a refused id only replays its refusal; any other may still reach the chat, so it stays.
        ...(state === 'rejected' ? { permissionDeliveryId: newDeliveryId() } : {})
      })
      return
    }
  }

  const start = (draftId: string, tries: number, pressed = false): void => {
    if (carrying.has(draftId)) {
      return
    }
    carrying.add(draftId)
    void carry(draftId, tries, pressed)
      // Why only a log: the answer stays saved as pending, and the next start carries it on.
      .catch((error: unknown) => console.warn('[agent-permission] delivery stopped:', error))
      .finally(() => carrying.delete(draftId))
  }

  return {
    answer(id, outcome, text, phone) {
      if (outcome !== 'again' && deps.deciding(id)) {
        throw new Error('Your earlier answer to this request is still on its way.')
      }
      const draft = deps.pulse().getDraft(id)
      const known = undelivered(decisionOf(deps.pulse(), id))
      if (outcome !== 'again' && draft?.status === 'pending') {
        settleAgentDraft(deps.pulse(), id, outcome, text, phone)
      } else if (!known || (outcome !== 'again' && outcome !== draft?.status)) {
        throw new Error(`outgoing-approval: ${id} was already decided`)
      } else if (known.context.permissionDelivery === 'failed') {
        save(known, { permissionDelivery: 'pending' })
        start(id, TRIES, true)
        return
      }
      start(id, TRIES)
    },
    resume() {
      for (const { draftId } of deps.pulse().listUndeliveredPermissions()) {
        if (draftId) {
          start(draftId, TRIES_AFTER_START)
        }
      }
    }
  }
}
