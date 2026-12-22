// Custom build (agent-permission): where an answer handed to a native chat stands, and taking it back.
import { envelope } from '../../external-conversations/external-conversation-chat'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { PermissionTurnState } from './outgoing-permission-delivery'

const STATE_WAIT_MS = 60_000
const STATE_PAUSE_MS = 1_000

export async function permissionTurnState(
  sessionId: string,
  operationId: string
): Promise<PermissionTurnState> {
  const host = getStructuredAgentSessionHost()
  // Why the async wrapper: the wait throws at once for a chat whose journal is unloaded.
  const read = await (async () =>
    host?.waitForSendSettlement(sessionId, operationId, { budgetMs: STATE_WAIT_MS }) ??
    null)().catch(() => null)
  if (read === null) {
    return 'unknown'
  }
  if (!read) {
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
    (await host
      .queuedMessageDelete(
        { callerKey: `trusted-local:hq-chat-send:${sessionId}` },
        { envelope: request, ...fields }
      )
      .catch(() => null))
  return Boolean(result?.ok && (result.value.deleted || result.value.disposition === 'withdrawn'))
}
