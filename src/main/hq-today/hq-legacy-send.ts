import { pickedWaitingOutcome } from './hq-incoming-legacy'
import type { PulseWaiting } from '../../shared/pulse-types'
import {
  deliverWaitingReply,
  submitNativeTurn
} from '../orca-plus/waiting-replies/deliver-waiting-reply'
import {
  closedLegacyTurn,
  legacyChatOpen,
  legacyOperation,
  legacyTurn,
  legacyTurnSaid,
  pendingLegacyStart,
  type LegacyRows
} from './hq-legacy-turn'
import { legacyGeneration } from './hq-incoming-hold'

export type LegacyCheck = (() => boolean) & {
  waiting?: PulseWaiting
  scoutTake?: boolean
  key?: string
  rows?: LegacyRows
}

const gone = { ok: false, reason: 'gone' } as const
const closed = { ok: false, reason: 'chat-closed' } as const
const pendingTurn = { ok: false, reason: 'no-chat', intakeStatus: 'pending' } as const
/** `waitingFor` names the chat whose confirmation the card waits on. */
const pendingIn = (waitingFor: string) => ({ ...pendingTurn, waitingFor })

/** Where a card's earlier turn, left pending in its chat, stands after one more replay there. */
export async function settleEarlierTurn(current: LegacyCheck) {
  const earlier = pendingLegacyStart.get(current.key)
  if (!earlier) {
    return 'none' as const
  }
  // Why: a replay would reopen a chat the owner closed; its receipt alone says where the turn stands.
  const result = legacyChatOpen(earlier.sessionId)
    ? await sendLegacyTurn(earlier.sessionId, earlier.prompt, current)
    : current()
      ? closed
      : gone
  if (!result.ok && result.reason === 'gone') {
    return 'gone' as const
  }
  if (!result.ok && result.reason === 'chat-closed') {
    // Why (owner 21.12): a closed chat never confirms; with no admission receipt the card goes elsewhere once.
    const settled = await closedLegacyTurn(earlier.sessionId, earlier.prompt)
    if (settled === 'accepted' || settled === 'dropped') {
      pendingLegacyStart.set(current.key, null)
      return settled
    }
  }
  // Why (Codex 21.12 P1): only a confirmed refusal frees the card; an unreadable outcome may have been taken.
  if (!result.ok && !('intakeStatus' in result && result.intakeStatus === 'rejected')) {
    return 'pending' as const
  }
  pendingLegacyStart.set(current.key, null)
  return result.ok ? ('accepted' as const) : ('dropped' as const)
}

/** Settles what the same lines still wait on under another fold; null when this card is free to go. */
export async function settleSharedTurns(current: LegacyCheck) {
  for (const { key, start, rows } of pendingLegacyStart.sharing(current.key, current.rows)) {
    const { sessionId, prompt } = start
    const operation = legacyOperation(sessionId, prompt)
    const open = legacyChatOpen(sessionId)
    const state = await settleEarlierTurn(Object.assign(() => current(), { key }))
    // A closed chat's turn was already compared; an open one may have run words the owner changed.
    const said =
      state === 'accepted' && open ? await legacyTurnSaid(sessionId, prompt, operation) : state
    if (said === 'unknown') {
      pendingLegacyStart.set(key, start)
      return { state: 'pending' as const, sessionId, rows }
    }
    if (said === 'dropped') {
      continue
    }
    if (state === 'accepted' || state === 'pending' || state === 'gone') {
      return { state, sessionId, rows }
    }
  }
  return null
}

export async function deliverLegacyRoute(
  sessionId: string,
  prompt: string,
  current: LegacyCheck,
  chat?: { worktreeId: string; tabId?: string }
) {
  if (current.waiting) {
    return sendLegacyTurn(sessionId, prompt, current)
  }
  // Why (Codex 21.12 P1): both picker modes share one record; a card's pending turn settles in its own chat first.
  const earlier = pendingLegacyStart.get(current.key)
  if (earlier && (earlier.sessionId !== sessionId || earlier.prompt !== prompt)) {
    const state = await settleEarlierTurn(current)
    if (state === 'gone') {
      return gone
    }
    if (state === 'pending') {
      return pendingIn(earlier.sessionId)
    }
    if (state === 'accepted' && earlier.sessionId !== sessionId) {
      return { ok: true, deliveredTo: earlier.sessionId } as const
    }
  }
  const result = await sendLegacyTurn(sessionId, prompt, current)
  const kept = earlier?.sessionId === sessionId ? earlier : undefined
  if (!result.ok && result.reason === 'chat-closed' && kept) {
    return result
  }
  pendingLegacyStart.set(
    current.key,
    !result.ok && 'intakeStatus' in result && result.intakeStatus === 'pending'
      ? {
          worktreeId: chat?.worktreeId ?? kept?.worktreeId,
          tabId: chat?.tabId ?? kept?.tabId,
          sessionId,
          prompt,
          rows: current.rows
        }
      : null
  )
  return result
}

async function sendLegacyTurn(sessionId: string, prompt: string, current: LegacyCheck) {
  let blocked = false
  const generation = legacyGeneration()
  const validate = () => {
    if (generation !== legacyGeneration() || !current()) {
      blocked = true
      throw new Error('Reopen this message in Board Approve.')
    }
  }
  if (!current()) {
    return gone
  }
  if (current.waiting) {
    // Share the legacy receipt with Pass and Board even if the picker switches modes before Skip.
    let pending = pendingIn(sessionId)
    try {
      const receipt = await deliverWaitingReply(
        { ...current.waiting, agentSessionId: sessionId },
        prompt,
        () => generation === legacyGeneration() && current()
      )
      if (receipt === false) {
        return current() ? closed : gone
      }
      if (!receipt) {
        return current() ? pending : gone
      }
      const destination = receipt === true ? sessionId : receipt.sessionId
      pending = pendingIn(destination)
      const state = await pickedWaitingOutcome(current.waiting, destination)
      if (state === 'withdrawn') {
        return { ok: false, reason: 'no-chat', intakeStatus: 'rejected' } as const
      }
      if (state !== 'accepted' || !current()) {
        return pending
      }
      return receipt === true
        ? ({ ok: true } as const)
        : ({ ok: true, deliveredTo: destination } as const)
    } catch {
      return pending
    }
  }
  const turn = legacyTurn(sessionId, prompt)
  try {
    const outcome = await submitNativeTurn(
      sessionId,
      prompt,
      'hq-slack-intake',
      turn.operationId,
      validate
    )
    if (blocked) {
      return gone
    }
    if (!outcome || outcome.kind === 'refused') {
      return current() ? closed : gone
    }
    const state = await turn.settle(outcome)
    // A turn the provider refused was not delivered; one still queued or pending is not taken either.
    // Both keep the card open, and a retry of the pending one replays its operation id.
    if (state === 'accepted') {
      return { ok: true } as const
    }
    return state === 'rejected'
      ? ({ ok: false, reason: 'no-chat', intakeStatus: 'rejected' } as const)
      : pendingIn(sessionId)
  } catch (error) {
    if (blocked) {
      return gone
    }
    throw error
  }
}
