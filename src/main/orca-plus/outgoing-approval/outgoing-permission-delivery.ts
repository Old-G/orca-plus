// Custom build (agent-permission, Codex 19.12 P1): the owner's answer to an agent's go-ahead request is
// saved first — with its full text and one delivery id — and the card asks nothing more. Orca+ then
// carries it to the chat that asked under that id until the chat takes it, across a restart too. Only an
// answer the chat did not take comes back to the owner, to send the same answer again.
import { readOutgoingSentContext } from '../../../shared/outgoing-approval/outgoing-sent-context'
import type {
  OutgoingSentContext,
  PermissionPhone
} from '../../../shared/outgoing-approval/outgoing-sent-context'
import { pulsePermissionAuthor, samePermissionAnswer } from '../../../shared/pulse-permission'
import type { PulseDecision } from '../../../shared/pulse-types'
import type { PulseDb } from '../pulse/pulse-db'
import type { PhoneDecision } from '../pulse/pulse-decisions'
import {
  NotDelivered,
  recallWords,
  type WordsStanding
} from '../../hq-journal/hq-owner-words-attempt'
import {
  NativeTurnQueuedError,
  NativeTurnRejectedError
} from '../waiting-replies/deliver-waiting-reply'
import { mintAgentSessionOperationId } from '../../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { answerMayGo, type PhoneMay } from './permission-phone'

// Why (Codex 19.12): the native host takes only its own operation id format.
const newDeliveryId = (): string => mintAgentSessionOperationId(Date.now())

type Pulse = Pick<
  PulseDb,
  'getDraft' | 'decideDraft' | 'listDecisions' | 'setDecisionContextNotified'
>

function decisionOf(pulse: Pulse, draftId: string): PulseDecision | null {
  return pulse.listDecisions({ kind: 'approval', draftId, limit: 1 })[0] ?? null
}

const phoneOf = ({ deviceId, pairedAt, grant }: PhoneDecision): PermissionPhone => ({
  deviceId,
  pairedAt,
  grant
})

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
        permissionText: text,
        ...(phone ? { permissionPhone: phoneOf(phone) } : {})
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
  /** Where an answer sent earlier is; `none`: proven not with the chat. */
  standing: (sessionId: string, operationId: string) => Promise<WordsStanding>
  /** The chat takes that send only while `mayGo`; null lets it go like any other. */
  onlyWhile: (operationId: string, mayGo: (() => boolean | null) | null) => void
  /** Whether the phone an answer came from may still answer. */
  phoneMay: PhoneMay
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

type Carrying = {
  /** Pressed again by the owner: a copy held in the chat's queue is taken out first. */
  takeBack?: boolean
  /** Whether an earlier try may have sent this id. */
  sent?: boolean
  /** The earlier try was a phone's. */
  fromPhone?: boolean
}

const TRIES = 2
// Why: right after a start the chats are still coming back.
const TRIES_AFTER_START = 6

export function createPermissionCourier(deps: PermissionCourierDeps): PermissionCourier {
  const carrying = new Set<string>()

  const current = (draftId: string): Delivery | null =>
    undelivered(decisionOf(deps.pulse(), draftId))

  // Why read anew: the Mac may confirm the answer while it is on its way.
  const save = (draftId: string, change: Partial<OutgoingSentContext>): void => {
    const now = current(draftId)
    if (now) {
      deps.pulse().setDecisionContextNotified(now.decisionId, { ...now.context, ...change })
    }
  }

  const sendAndFollow = async (
    { author, context }: Delivery,
    mayGo: () => boolean | null
  ): Promise<PermissionTurnState> => {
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
    while (state === 'waiting' && mayGo() !== false) {
      state = await deps.state(author, operationId)
    }
    return state === 'unknown' ? refused : state
  }

  /** Whether the chat turned out to have an answer that may not go any more. */
  const recall = async (
    { author, context }: Delivery,
    sent: boolean,
    tries: number
  ): Promise<'accepted' | 'out' | 'unsure'> => {
    try {
      await recallWords(deps, author, context.permissionDeliveryId ?? '', sent, tries)
      return 'accepted'
    } catch (error) {
      if (!(error instanceof NotDelivered)) {
        throw error
      }
      return error.unsure ? 'unsure' : 'out'
    }
  }

  const carry = async (draftId: string, tries: number, how: Carrying): Promise<void> => {
    const mayGo = (): boolean | null => answerMayGo(current(draftId)?.context, deps.phoneMay)
    let { takeBack = false, sent = true } = how
    let left = tries - 1
    const delivered = (id: string): void => {
      save(draftId, { permissionDelivery: 'delivered', permissionPhone: undefined })
      deps.onlyWhile(id, null)
    }
    /** For a send proven not to be with the chat. */
    const renew = (id: string): void => {
      save(draftId, { permissionDeliveryId: newDeliveryId() })
      deps.onlyWhile(id, null)
      sent = false
    }
    const failed = (context: OutgoingSentContext, change: Partial<OutgoingSentContext>): void =>
      save(draftId, {
        permissionDelivery: 'failed',
        permissionFailures: (context.permissionFailures ?? 0) + 1,
        ...change
      })
    for (let delivery = current(draftId); delivery; delivery = current(draftId)) {
      const { author, context } = delivery
      const id = context.permissionDeliveryId ?? ''
      deps.onlyWhile(id, context.permissionPhone ? mayGo : null)
      if (how.fromPhone) {
        how = { ...how, fromPhone: false }
        // Why: the chat's queue may have dropped the unpaired phone's send, and its id only replays that.
        if ((await deps.standing(author, id)) === 'none') {
          renew(id)
          continue
        }
      }
      const may = mayGo()
      if (may === null) {
        await deps.wait()
        continue
      }
      if (!may) {
        const end = await recall(delivery, sent, tries)
        if (end === 'accepted') {
          delivered(id)
          return
        }
        if (end === 'out') {
          renew(id)
        }
        if (mayGo() === false) {
          failed(context, { permissionStopped: end === 'out' ? 'phone' : 'phone-unsure' })
          return
        }
        continue
      }
      const state = await sendAndFollow(delivery, mayGo)
      sent = true
      if (state === 'accepted') {
        delivered(id)
        return
      }
      if (mayGo() === false) {
        continue
      }
      if (
        state === 'rejected' &&
        context.permissionPhone &&
        !current(draftId)?.context.permissionPhone
      ) {
        // Why: the queue dropped the phone's send just before the Mac confirmed the same answer.
        renew(id)
        continue
      }
      if (state === 'unknown' && left > 0) {
        left -= 1
        await deps.wait()
        continue
      }
      if (state === 'held' && takeBack && (await deps.withdraw(author, id))) {
        takeBack = false
        renew(id)
        continue
      }
      failed(context, {})
      if (state === 'rejected') {
        // Why: a refused id only replays its refusal; any other may still reach the chat, so it stays.
        renew(id)
      }
      return
    }
  }

  const start = (draftId: string, tries: number, how: Carrying = {}): void => {
    if (carrying.has(draftId)) {
      return
    }
    carrying.add(draftId)
    void carry(draftId, tries, how)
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
        start(id, TRIES, { sent: false })
        return
      }
      if (!known || (outcome !== 'again' && outcome !== draft?.status)) {
        throw new Error(`outgoing-approval: ${id} was already decided`)
      }
      const fromPhone = !!known.context.permissionPhone
      if (
        fromPhone &&
        outcome !== 'again' &&
        !samePermissionAnswer(text, known.context.permissionText ?? '')
      ) {
        throw new Error('This request was already answered from a phone in other words.')
      }
      if (known.context.permissionDelivery === 'failed') {
        save(id, {
          permissionDelivery: 'pending',
          permissionStopped: undefined,
          permissionPhone: phone && phoneOf(phone)
        })
        start(id, TRIES, { takeBack: true, fromPhone })
        return
      }
      if (fromPhone && !phone) {
        // Why: pressed on the Mac too, so the answer no longer depends on the phone.
        save(id, { permissionPhone: undefined })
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
