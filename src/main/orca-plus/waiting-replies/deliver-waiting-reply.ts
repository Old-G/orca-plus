// Custom build (hq-waiting-replies): hands a person's answer to the native chat that waits for it,
// through the composer's own send (into the turn it runs). Never typed into a terminal: once its
// agent exits, the pane is a shell and someone else's words would run as commands.
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { PulseWaiting } from '../../../shared/pulse-types'
import type { AgentSessionSendResult } from '../../../shared/agent-session/agent-session-wire'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  sendAgentTurn,
  type AgentTurnDelivery,
  type StructuredSessionTurnOutcome
} from '../../runtime/orchestration/turn-delivery/send-agent-turn'
import { mintAgentSessionOperationId } from '../../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { showNativeChatTab } from './native-chat-tab-reveal'
import { chatFolderGone, chatFolderGoneError, turnFoundNoFolder } from './chat-folder-gone'
import { writtenByOrcaPlus } from './message-at-next-step'
import { earlierDelivery } from './native-turn-receipt'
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
  return (await sendToChat(sessionId, prompt, sender, operationId, validate)) === 'taken'
}

async function sendToChat(
  sessionId: string,
  prompt: string,
  sender: string,
  operationId: string,
  validate?: () => void
): Promise<'taken' | 'not-taken' | 'folder-gone'> {
  if (folderGoneNow(sessionId)) {
    return 'folder-gone'
  }
  const outcome = await submitNativeTurn(sessionId, prompt, sender, operationId, validate)
  if (turnFoundNoFolder(outcome)) {
    return 'folder-gone'
  }
  return outcome && outcome.kind !== 'refused' ? 'taken' : 'not-taken'
}

function folderGoneNow(sessionId: string): boolean {
  const host = getStructuredAgentSessionHost()
  return !!host && chatFolderGone(host, sessionId)
}

/** The chat refused the turn after admission; the same operation id would replay that refusal. */
export class NativeTurnRejectedError extends Error {
  readonly turnRejected = true
}

/** The chat holds the turn in its queue behind a running one; it is not taken until it is dispatched. */
export class NativeTurnQueuedError extends Error {
  readonly turnQueued = true
}

type DispatchState = 'accepted' | 'rejected' | 'pending' | 'queued'

/** Where an admitted turn stands; `settled` is its queued row's settlement read, when there is one. */
export function nativeTurnDispatch(
  outcome: StructuredSessionTurnOutcome | null,
  settled?: AgentSessionSendResult
): DispatchState {
  const read: AgentSessionSendResult | undefined =
    settled ??
    (outcome?.kind === 'queued'
      ? { clientMessageId: outcome.clientMessageId, queued: outcome.queued }
      : outcome?.kind === 'sent' && outcome.submission
        ? { clientMessageId: outcome.clientMessageId, submission: outcome.submission }
        : undefined)
  if (!read) {
    return 'pending'
  }
  if ('queued' in read) {
    // Why (Codex 20.12 P1): a returned row stays in the chat's queue with its own Retry; a new id would send twice.
    return read.queued.state === 'withdrawn' ? 'rejected' : 'queued'
  }
  const state = read.submission.dispatchState
  return state === 'accepted' || state === 'rejected' ? state : 'pending'
}

/** Custom build (agent-permission, Codex 19.12 + 20.12 P1): like deliverToNativeChat, under the caller's
 *  own operation id; only a turn the provider accepted counts as taken. A queued turn throws
 *  NativeTurnQueuedError and a rejected one NativeTurnRejectedError; a retry under the same id replays. */
export async function deliverAcceptedToNativeChat(
  sessionId: string,
  prompt: string,
  sender: string,
  operationId: string,
  validate?: () => void
): Promise<boolean> {
  const outcome = await submitNativeTurn(sessionId, prompt, sender, operationId, validate)
  let state = nativeTurnDispatch(outcome)
  if (state === 'queued' && outcome?.kind === 'queued') {
    // Why: a queued row dispatched since is followed to its submission, which says whether it was accepted.
    const host = getStructuredAgentSessionHost()
    const settled = await host
      ?.waitForSendSettlement(sessionId, outcome.queued.messageId, { budgetMs: 1_500 })
      .catch(() => undefined)
    state = nativeTurnDispatch(outcome, settled?.value)
  }
  if (state === 'rejected') {
    throw new NativeTurnRejectedError('The chat refused the message; press it again to resend.')
  }
  if (state === 'queued') {
    throw new NativeTurnQueuedError(
      "The answer waits in the chat's queue; if the chat holds it, use Retry there."
    )
  }
  // Why (Codex 19.12): a send still pending or unknown is not taken yet; a retry under the same id replays.
  return state === 'accepted'
}

/** `orca chat send`'s delivery: under the sender's own operation id when it gives one. Throws when the
 *  chat's folder is gone: reopening its tab would not help, and the sender must know at once. */
export async function hqChatSendDelivery(
  sessionId: string,
  prompt: string,
  validate?: () => void,
  operationId?: string
): Promise<boolean> {
  if (operationId) {
    if (folderGoneNow(sessionId)) {
      throw chatFolderGoneError()
    }
    return deliverAcceptedToNativeChat(sessionId, prompt, 'hq-chat-send', operationId, validate)
  }
  return hqPhoneSendDelivery(sessionId, prompt, validate, mintAgentSessionOperationId(Date.now()))
}

/** The same for a caller that follows the turn by its id: queued counts as taken. */
export async function hqPhoneSendDelivery(
  sessionId: string,
  prompt: string,
  validate: (() => void) | undefined,
  operationId: string
): Promise<boolean> {
  const sent = await sendToChat(sessionId, prompt, 'hq-chat-send', operationId, validate)
  if (sent === 'folder-gone') {
    throw chatFolderGoneError()
  }
  return sent === 'taken'
}

/** A chat at work reads our message in the turn it runs: behind it, 9 of the owner's 11 waited over an hour
 *  (31.12). Only Claude's: another agent may stop its answer for it. Only one with our head: any other
 *  text would cut Claude's running step. */
function deliveryTo(agent: string, prompt: string): AgentTurnDelivery {
  return agent === 'claude' && writtenByOrcaPlus(prompt) ? 'now' : 'queue'
}

export async function submitNativeTurn(
  sessionId: string,
  prompt: string,
  sender: string,
  operationId: string,
  validate?: () => void,
  enteringAdmission?: () => void
): Promise<StructuredSessionTurnOutcome | null> {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return null
  }
  const body: AgentJournalMessageItem = {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: prompt }]
  }
  const earlier = await earlierDelivery(host, sessionId, operationId, body)
  const record = host.deps.store.getRecord(sessionId)
  // Why: a chat with no live lease cannot take input; the relay tries again once it is open.
  if (!record?.lease.runtimeFence) {
    return null
  }
  const outcome = await sendAgentTurn({
    kind: 'structured-session',
    host,
    sessionId,
    callerKey: `trusted-local:${sender}:${sessionId}`,
    turn: {
      body,
      operationId,
      expectedRuntimeFence: record.lease.runtimeFence,
      delivery: earlier ?? deliveryTo(record.provider, prompt),
      ...(validate
        ? {
            beforeRun: validate,
            admitting: enteringAdmission
              ? () => {
                  validate()
                  enteringAdmission()
                }
              : validate
          }
        : {})
    }
  })
  if (outcome.kind === 'refused' || turnFoundNoFolder(outcome)) {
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
