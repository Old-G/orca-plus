// Custom build (agent-permission): where an answer handed to a native chat stands, and taking it back.
import { envelope } from '../../external-conversations/external-conversation-chat'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { queuePauseHolding } from '../../native-chat/agent-session-journal/queued-messages/queued-message-pause'
import { structuredQueuePauses } from '../../native-chat/agent-session-wire/delivery/structured-agent-session-queued-pause'
import type { PermissionTurnState } from './outgoing-permission-delivery'

const STATE_WAIT_MS = 60_000
const STATE_PAUSE_MS = 1_000

/** Whether the chat's queue holds the answer (Stop, a failed turn, a restart), so no wait ends it. */
async function queueHolds(sessionId: string, operationId: string): Promise<boolean> {
  const opened = await getStructuredAgentSessionHost()?.conversation(sessionId)
  if (!opened) {
    return false
  }
  const [card, pauses] = await Promise.all([
    opened.journal.queuedMessages.get(operationId),
    structuredQueuePauses(opened.journal)
  ])
  return Boolean(
    card?.state === 'waiting' && (card.holdReason !== null || queuePauseHolding(pauses, card))
  )
}

export async function permissionTurnState(
  sessionId: string,
  operationId: string,
  budgetMs = STATE_WAIT_MS
): Promise<PermissionTurnState> {
  const host = getStructuredAgentSessionHost()
  // Why the async wrapper: the wait throws at once for a chat whose journal is unloaded.
  const read = await (async () =>
    host?.waitForSendSettlement(sessionId, operationId, { budgetMs }) ?? null)().catch(() => null)
  if (read === null) {
    return 'unknown'
  }
  if (!read) {
    if (await queueHolds(sessionId, operationId).catch(() => false)) {
      return 'held'
    }
    // Why: with too many waiters the host answers at once.
    await new Promise((resolve) => setTimeout(resolve, STATE_PAUSE_MS))
    return 'waiting'
  }
  if ('queued' in read.value) {
    return read.value.queued.state === 'withdrawn' ? 'rejected' : 'held'
  }
  const { dispatchState, queuedMessageId, keptAsQueuedMessageId } = read.value.submission
  if (dispatchState === 'rejected') {
    return queuedMessageId || keptAsQueuedMessageId ? 'held' : 'rejected'
  }
  return dispatchState === 'accepted' ? 'accepted' : 'unknown'
}

export async function withdrawPermissionTurn(
  sessionId: string,
  operationId: string
): Promise<boolean> {
  const host = getStructuredAgentSessionHost()
  const fields = { messageId: operationId }
  const request = host && envelope(host, { sessionId }, 'agentSession.queuedMessageDelete', fields)
  const result =
    request &&
    (await host.queued
      .queuedMessageDelete(
        { callerKey: `trusted-local:hq-chat-send:${sessionId}` },
        { envelope: request, ...fields }
      )
      .catch(() => null))
  return Boolean(result?.ok && (result.value.deleted || result.value.disposition === 'withdrawn'))
}
