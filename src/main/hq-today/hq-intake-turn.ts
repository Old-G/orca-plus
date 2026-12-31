import { holdIntake } from './hq-incoming-hold'
import { requireHqRouterMaySend } from './hq-router-mode'
import type { AgentSessionSendResult } from '../../shared/agent-session/agent-session-wire'
import {
  HQ_INTAKE_KIND,
  hqIntakeBellItem,
  readHqIntake,
  type HqIntake
} from '../../shared/hq-slack-intake'
import { guardTurn, joinTurn, releaseTurn, type SendPresses } from './hq-send-presses'
import { hqDmParts, hqJoinDm } from '../../shared/hq-dm-burst'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { mintAgentSessionOperationId } from '../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import {
  HQ_ROUTER_OWNER_SENDER,
  submitNativeTurn
} from '../orca-plus/waiting-replies/deliver-waiting-reply'
import {
  turnEvents,
  type IntakeTurn,
  type intakeTurns
} from '../orca-plus/pulse/pulse-intake-turns'

type TakenOf = (parts: HqIntake[]) => HqIntake[]
type TurnStore = ReturnType<typeof intakeTurns>
type Destination = { sessionId: string; tabId?: string }
type Outcome =
  | ({ state: 'accepted'; admitted: HqIntake; recovered: boolean } & Destination)
  /** `submitted`: by this very request, not an earlier send it found. */
  /** `cut`: the chat took a project's part of a card without all of its messages. */
  /** `unpaired`: it came from a phone that is no longer paired. */
  | ({
      state: 'pending' | 'rejected'
      submitted?: true
      cut?: true
      unpaired?: true
    } & Partial<Destination>)
  /** `stopped`: what the last check threw; absent when the chat itself refused. */
  | ({ state: 'refused'; stopped?: unknown } & Partial<Destination>)

type Request = {
  card: HqIntake
  scope: string
  validate: () => void
  target: string | (() => Promise<Destination | null>)
  prompt: string
  owner?: boolean
  /** Whose presses these are; none: nothing about the send can lapse. */
  presses?: SendPresses
  /** Every send of the router's own sets it: its receipt settles it, never as the owner's choice. */
  settleReceipt?: boolean
  /** What a recovered turn of several messages really carried; null: it cannot be read now. */
  carried?: (prior: IntakeTurn) => Promise<TakenOf | null>
  discardUnused?: (destination: Destination) => Promise<void>
}

/** When the turn was submitted: an operation id opens with the time it was minted. */
export function turnSentAt(operation: string): number | null {
  return Number(operation.split('-')[0]) || null
}

export function dispatchResult(
  reply?: AgentSessionSendResult
): 'accepted' | 'pending' | 'rejected' {
  if (!reply) {
    return 'pending'
  }
  if ('queued' in reply) {
    return reply.queued.state === 'withdrawn' || reply.queued.state === 'returned'
      ? 'rejected'
      : 'pending'
  }
  const state = reply.submission.dispatchState
  return state === 'accepted' || state === 'rejected' ? state : 'pending'
}

type NativeTurns = {
  recover: (prior: IntakeTurn) => Promise<AgentSessionSendResult | null | undefined>
  submit: (
    sessionId: string,
    prompt: string,
    operation: string,
    validate: () => void,
    owner: boolean
  ) => Promise<AgentSessionSendResult | null | undefined>
}

const native: NativeTurns = {
  recover: async (prior) => {
    const host = getStructuredAgentSessionHost()
    if (!host) {
      return undefined
    }
    const settlement = await host.waitForSendSettlement(prior.chat, prior.message, {
      budgetMs: 1200
    })
    if (host !== getStructuredAgentSessionHost()) {
      return undefined
    }
    if (settlement?.value) {
      return settlement.value
    }
    // A process exit can leave the local reservation ahead of the host's admission.
    const proof = await host.deps.store.readCommandReceipt({ kind: 'global' }, prior.operation)
    if (host !== getStructuredAgentSessionHost() || proof.verdict === 'unreadable') {
      return undefined
    }
    if (proof.verdict === 'absent') {
      return null
    }
    return proof.receipt.status === 'rejected' && proof.receipt.sessionId === prior.chat
      ? null
      : undefined
  },
  submit: async (chat, prompt, operation, validate, owner) => {
    const sender = owner ? HQ_ROUTER_OWNER_SENDER : 'hq-router'
    const reply = await submitNativeTurn(chat, prompt, sender, operation, validate)
    if (!reply || reply.kind === 'refused') {
      return null
    }
    if (reply.kind === 'queued') {
      return { clientMessageId: reply.clientMessageId, queued: reply.queued }
    }
    return reply.submission
      ? { clientMessageId: reply.clientMessageId, submission: reply.submission }
      : undefined
  }
}
const busy = new Set<string>()

/** One reservation covers launch and submission. A retry can only inspect its unsettled predecessor. */
export async function runIntakeTurn(
  store: TurnStore,
  request: Request,
  host: NativeTurns = native
): Promise<Outcome> {
  const { card, scope, target, prompt } = request
  const validate = () => {
    if (holdIntake(card)) {
      throw new Error('Review this incoming message in Feed first.')
    }
    if (!request.owner) {
      requireHqRouterMaySend(card)
    }
    request.validate()
  }
  const keys = [...turnEvents(card).keys()]
  if (keys.some((key) => busy.has(key))) {
    return { state: 'pending' }
  }
  keys.forEach((key) => busy.add(key))
  try {
    const prior = store.lookup(card)
    if (prior) {
      if (prior.scope !== scope) {
        return { state: 'pending' }
      }
      const reply = await host.recover(prior).catch(() => undefined)
      const state = reply === null ? 'rejected' : dispatchResult(reply)
      if (state === 'pending') {
        joinTurn(prior.operation, request.presses)
        return { state, sessionId: prior.chat }
      }
      const unpaired = releaseTurn(prior.operation)
      if (state === 'rejected') {
        store.forget(prior.operation)
        return { state, sessionId: prior.chat, ...(unpaired ? { unpaired } : {}) }
      }
      if (prior.legacy) {
        return { state: 'pending', sessionId: prior.chat }
      }
      const parts = hqDmParts(card).filter((part) =>
        [...turnEvents(part).values()].every((ts) => prior.matched.has(ts))
      )
      if (
        !parts.length ||
        (!request.owner &&
          (typeof target !== 'string' ||
            target !== prior.chat ||
            parts.length !== hqDmParts(card).length))
      ) {
        return { state: 'pending', sessionId: prior.chat }
      }
      const carried =
        request.carried && (card.splitPart || store.size(prior.operation) > 1)
          ? await request.carried(prior).catch(() => null)
          : undefined
      if (carried === null) {
        return { state: 'pending', sessionId: prior.chat }
      }
      const took = carried ? carried(parts) : parts
      if (card.splitPart && took.length < parts.length) {
        // Why the whole turn: its other lines may stand on a card of their own by now, and ask later.
        store.forget(prior.operation)
        return { state: 'rejected', cut: true, sessionId: prior.chat }
      }
      store.acknowledge(prior.operation, hqJoinDm(parts), prior)
      // Why: the owner cut these messages out of the draft while it waited; they are his to send again.
      if (!took.length) {
        return { state: 'rejected', sessionId: prior.chat }
      }
      return { state, sessionId: prior.chat, admitted: hqJoinDm(took), recovered: true }
    }
    validate()
    const where = typeof target === 'string' ? { sessionId: target } : await target()
    if (!where) {
      return { state: 'refused' }
    }
    try {
      validate()
    } catch (error) {
      if (typeof target !== 'string') {
        await request.discardUnused?.(where)
      }
      throw error
    }
    const operation = mintAgentSessionOperationId(Date.now())
    const turn = { operation, message: operation, chat: where.sessionId, scope }
    if (!store.claim(card, turn, request.settleReceipt)) {
      return { state: 'pending' }
    }
    guardTurn(operation, request.presses)
    let stopped: unknown
    const current = () => {
      try {
        validate()
      } catch (error) {
        stopped = error
        throw error
      }
    }
    const reply = await host
      .submit(where.sessionId, prompt, operation, current, request.owner === true)
      .catch(() => (stopped === undefined ? undefined : null))
    const message = reply && 'queued' in reply ? reply.queued.messageId : reply?.clientMessageId
    if (message && message !== operation) {
      store.message(operation, message)
    }
    const state = reply === null ? 'refused' : dispatchResult(reply)
    const unpaired = state !== 'pending' && releaseTurn(operation)
    if (state === 'accepted' && card.splitPart) {
      store.acknowledge(operation, card, { chat: where.sessionId, scope })
    } else if (state !== 'pending') {
      store.forget(operation)
    }
    if (typeof target !== 'string' && (state === 'refused' || state === 'rejected')) {
      await request.discardUnused?.(where)
    }
    if (state === 'accepted') {
      return { ...where, state, admitted: card, recovered: false }
    }
    return state === 'refused' && stopped !== undefined
      ? { ...where, state, stopped }
      : state === 'pending'
        ? { ...where, state, submitted: true }
        : { ...where, state, ...(state === 'rejected' && unpaired ? { unpaired } : {}) }
  } finally {
    keys.forEach((key) => busy.delete(key))
  }
}

export async function intakeTurn(runtime: OrcaRuntimeService, request: Request) {
  const result = await runIntakeTurn(runtime.pulseIntake().turns, request)
  if (result.state === 'pending' || result.state === 'rejected' || request.carried) {
    showTurnBadges(runtime, request.card)
  }
  return result
}

/** The «Delivering» badge follows the recorded turn: on every open card, or on those with `about`'s messages. */
export function showTurnBadges(runtime: OrcaRuntimeService, about?: HqIntake): void {
  const store = runtime.pulseIntake().turns
  const events = about && turnEvents(about)
  for (const item of runtime.pulseListInbox(false, { kind: HQ_INTAKE_KIND })) {
    const open = readHqIntake(item.refId)
    if (!open || (events && ![...turnEvents(open).keys()].some((key) => events.has(key)))) {
      continue
    }
    const pending = !!store.lookup(open)
    if (pending !== !!open.deliveryPending) {
      const next = hqIntakeBellItem({ ...open, deliveryPending: pending ? true : undefined })
      runtime.pulseSetInboxCard(item.id, {
        title: next.title,
        body: next.body ?? null,
        refId: next.refId ?? null
      })
    }
  }
}

export function canLaunchIntake(runtime: OrcaRuntimeService, card: HqIntake) {
  return (
    !runtime.pulseIntake().turns.lookup(card) &&
    ![...turnEvents(card).keys()].some((key) => busy.has(key))
  )
}

/** Reconcile only the original admission. Never submit a second turn from a poll. */
export async function checkProjectTurn(
  store: TurnStore,
  card: HqIntake,
  recover: NativeTurns['recover'] = native.recover
) {
  const prior = store.lookup(card)
  const keys = [...turnEvents(card).keys()]
  if (
    !prior ||
    prior.legacy ||
    !store.hasProject(prior.operation) ||
    keys.some((key) => busy.has(key)) ||
    prior.matched.size !== keys.length ||
    (card.sourceScope ?? card.route?.scope) !== prior.scope
  ) {
    return null
  }
  keys.forEach((key) => busy.add(key))
  try {
    const result = await recover(prior).catch(() => undefined)
    const state = result === null ? 'rejected' : dispatchResult(result)
    if (state === 'pending' || store.lookup(card)?.operation !== prior.operation) {
      return null
    }
    return { state, prior }
  } finally {
    keys.forEach((key) => busy.delete(key))
  }
}
