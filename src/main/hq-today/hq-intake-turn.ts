import { holdIntake } from './hq-incoming-hold'
import type { AgentSessionSendResult } from '../../shared/agent-session/agent-session-wire'
import {
  HQ_INTAKE_KIND,
  hqIntakeBellItem,
  readHqIntake,
  type HqIntake
} from '../../shared/hq-slack-intake'
import { hqDmParts, hqJoinDm } from '../../shared/hq-dm-burst'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { mintAgentSessionOperationId } from '../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { submitNativeTurn } from '../orca-plus/waiting-replies/deliver-waiting-reply'
import {
  turnEvents,
  type IntakeTurn,
  type intakeTurns
} from '../orca-plus/pulse/pulse-intake-turns'

type TurnStore = ReturnType<typeof intakeTurns>
type Destination = { sessionId: string; tabId?: string }
type Outcome =
  | ({ state: 'accepted'; admitted: HqIntake; recovered: boolean } & Destination)
  | ({ state: 'pending' | 'rejected' } & Partial<Destination>)
  /** `stopped`: what the last check threw; absent when the chat itself refused. */
  | ({ state: 'refused'; stopped?: unknown } & Partial<Destination>)

type Request = {
  card: HqIntake
  scope: string
  validate: () => void
  target: string | (() => Promise<Destination | null>)
  prompt: string
  owner?: boolean
  /** The router's own send: a pending one is settled from its receipt (hq-project-receipts). */
  settleReceipt?: boolean
  discardUnused?: (destination: Destination) => Promise<void>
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
    validate: () => void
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
  submit: async (chat, prompt, operation, validate) => {
    const reply = await submitNativeTurn(chat, prompt, 'hq-router', operation, validate)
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
      throw new Error('Review this incoming message on the Board first.')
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
        return { state, sessionId: prior.chat }
      }
      if (state === 'rejected') {
        store.forget(prior.operation)
        return { state, sessionId: prior.chat }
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
      const admitted = hqJoinDm(parts)
      store.acknowledge(prior.operation, admitted)
      return { state, sessionId: prior.chat, admitted, recovered: true }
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
      .submit(where.sessionId, prompt, operation, current)
      .catch(() => (stopped === undefined ? undefined : null))
    const message = reply && 'queued' in reply ? reply.queued.messageId : reply?.clientMessageId
    if (message && message !== operation) {
      store.message(operation, message)
    }
    const state = reply === null ? 'refused' : dispatchResult(reply)
    if (state !== 'pending') {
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
      : { ...where, state }
  } finally {
    keys.forEach((key) => busy.delete(key))
  }
}

export async function intakeTurn(runtime: OrcaRuntimeService, request: Request) {
  const store = runtime.pulseIntake().turns
  const result = await runIntakeTurn(store, request)
  if (result.state === 'pending' || result.state === 'rejected') {
    const events = turnEvents(request.card)
    for (const item of runtime.pulseListInbox(false, { kind: HQ_INTAKE_KIND })) {
      const open = readHqIntake(item.refId)
      if (!open || ![...turnEvents(open).keys()].some((key) => events.has(key))) {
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
  return result
}

/** The «Delivering» badge follows the recorded turn: a poll's older copy neither drops nor revives it. */
export function withTurnBadge<T extends { refId?: string | null; body?: string | null }>(
  store: Pick<TurnStore, 'any' | 'lookup'>,
  item: T
): T {
  const card = readHqIntake(item.refId ?? null)
  const pending = !!card && store.any() && !!store.lookup(card)
  if (!card || pending === !!card.deliveryPending) {
    return item
  }
  const { body, refId } = hqIntakeBellItem({
    ...card,
    deliveryPending: pending ? true : undefined
  })
  return { ...item, body, refId }
}

/** The poll's cards as the bell should take them. A copy whose badge disagrees with the recorded turn is
 *  older than the turn's last change, so an open row that agrees with it stays as it is. */
export function syncedIntakes<
  T extends { dedupeKey: string; refId?: string | null; body?: string | null; replaces?: string }
>(
  store: Pick<TurnStore, 'any' | 'lookup'>,
  items: readonly T[],
  open: readonly { dedupeKey: string | null; refId: string | null }[]
): T[] {
  return items.map((item) => {
    const shown = withTurnBadge(store, item)
    const pending = !!readHqIntake(shown.refId ?? null)?.deliveryPending
    if (shown === item) {
      return pending ? { ...item, replaces: item.dedupeKey } : item
    }
    const live = readHqIntake(open.find((row) => row.dedupeKey === item.dedupeKey)?.refId ?? null)
    return live && !!live.deliveryPending === pending
      ? { ...item, replaces: undefined }
      : { ...shown, replaces: item.dedupeKey }
  })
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
