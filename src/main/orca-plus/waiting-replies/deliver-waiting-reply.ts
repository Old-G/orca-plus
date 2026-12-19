// Custom build (hq-waiting-replies): hands a person's answer to the native chat that waits for it,
// through the composer's own send (queued while a turn runs). Never typed into a terminal: once its
// agent exits, the pane is a shell and someone else's words would run as commands.
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { PulseWaiting } from '../../../shared/pulse-types'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  sendAgentTurn,
  type StructuredSessionTurnOutcome
} from '../../runtime/orchestration/turn-delivery/send-agent-turn'
import { mintAgentSessionOperationId } from '../../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { showNativeChatTab } from './native-chat-tab-reveal'
import {
  admitWaitingReply,
  readWaitingReplyReceipt,
  WAITING_REPLY_SENDER,
  type WaitingAdmission,
  type WaitingReceipt
} from './waiting-reply-admission'

/** `operationId` is the send's idempotency key: reuse it on a retry of the same message. */
export async function deliverToNativeChat(
  sessionId: string,
  prompt: string,
  sender = 'hq-waiting-replies',
  operationId = mintAgentSessionOperationId(Date.now()),
  validate?: () => void
): Promise<boolean> {
  const outcome = await submitNativeTurn(sessionId, prompt, sender, operationId, validate)
  return !!outcome && outcome.kind !== 'refused'
}

/** The chat refused the turn after admission; the same operation id would replay that refusal. */
export class NativeTurnRejectedError extends Error {
  readonly turnRejected = true
}

/** Custom build (agent-permission, Codex 19.12 P1): like deliverToNativeChat, under the caller's own
 *  operation id, and a turn the provider rejected after admission throws instead of counting as taken. */
export async function deliverAcceptedToNativeChat(
  sessionId: string,
  prompt: string,
  sender: string,
  operationId: string,
  validate?: () => void
): Promise<boolean> {
  const outcome = await submitNativeTurn(sessionId, prompt, sender, operationId, validate)
  if (outcome?.kind === 'sent' && outcome.submission?.dispatchState === 'rejected') {
    throw new NativeTurnRejectedError('The chat refused the message; press it again to resend.')
  }
  // Why (Codex 19.12): a send still pending or unknown is not taken yet; a retry under the same id replays.
  return (
    outcome?.kind === 'queued' ||
    (outcome?.kind === 'sent' && outcome.submission?.dispatchState === 'accepted')
  )
}

/** `orca chat send`'s delivery: under the sender's own operation id when it gives one. */
export function hqChatSendDelivery(
  sessionId: string,
  prompt: string,
  validate?: () => void,
  operationId?: string
): Promise<boolean> {
  return operationId
    ? deliverAcceptedToNativeChat(sessionId, prompt, 'hq-chat-send', operationId, validate)
    : deliverToNativeChat(sessionId, prompt, 'hq-chat-send', undefined, validate)
}

export async function submitNativeTurn(
  sessionId: string,
  prompt: string,
  sender: string,
  operationId: string,
  validate?: () => void
): Promise<StructuredSessionTurnOutcome | null> {
  const host = getStructuredAgentSessionHost()
  const fence = host?.deps.store.getRecord(sessionId)?.lease.runtimeFence
  // Why: a chat with no live lease cannot take input; the relay tries again once it is open.
  if (!host || !fence) {
    return null
  }
  const body: AgentJournalMessageItem = {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: prompt }]
  }
  const outcome = await sendAgentTurn({
    kind: 'structured-session',
    host,
    sessionId,
    callerKey: `trusted-local:${sender}:${sessionId}`,
    turn: {
      body,
      operationId,
      expectedRuntimeFence: fence,
      delivery: 'queue',
      ...(validate ? { beforeRun: validate, admitting: validate } : {})
    }
  })
  if (outcome.kind === 'refused') {
    return outcome
  }
  // Custom build (chat-tab-reveal): a chat whose tab was closed still took the turn; it works
  // where the owner can see it, not unseen.
  await showNativeChatTab(sessionId)
  return outcome
}

export async function deliverWaitingReply(
  waiting: PulseWaiting,
  prompt: string,
  valid: () => boolean
): Promise<WaitingAdmission> {
  const sessionId = waiting.agentSessionId
  const host = getStructuredAgentSessionHost()
  if (!sessionId || !host) {
    return null
  }
  return admitWaitingReply(
    waiting,
    () => getStructuredAgentSessionHost() === host && valid(),
    (operationId) => host.deps.store.readCommandReceipt({ kind: 'global' }, operationId),
    (operationId, validate) =>
      deliverToNativeChat(sessionId, prompt, WAITING_REPLY_SENDER, operationId, validate)
  )
}

export const waitingReplyDelivery = {
  deliver: deliverWaitingReply,
  async receipt(waiting: PulseWaiting): Promise<WaitingReceipt> {
    const host = getStructuredAgentSessionHost()
    if (!host) {
      return null
    }
    const prior = await readWaitingReplyReceipt(waiting, (id) =>
      host.deps.store.readCommandReceipt({ kind: 'global' }, id)
    )
    return getStructuredAgentSessionHost() === host ? prior : null
  }
}
