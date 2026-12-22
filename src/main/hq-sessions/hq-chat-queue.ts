// Custom build (hq-close-keeps-messages, T2c 22.12): a message no turn took keeps its chat open, whoever closes
// it. A restart or a failed turn pauses a chat's queue, and in History nobody finds what waits there.
import { isUnsettledQueuedMessage } from '../native-chat/agent-session-journal/queued-messages/queued-message-table'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'

/** Why the chat must stay open for its queue; null when nothing waits there. A queue nobody could read holds too. */
export async function hqQueueHold(
  sessionId: string,
  host = getStructuredAgentSessionHost()
): Promise<string | null> {
  try {
    if (!host) {
      throw new Error('native chats are not running')
    }
    // Why: a tab whose chat never started has no queue.
    if (!host.deps.store.getConversation(sessionId)) {
      return null
    }
    const cards = await (await host.conversation(sessionId)).journal.queuedMessages.list()
    const waiting = cards.filter(isUnsettledQueuedMessage).length
    return waiting > 0 ? `undelivered: ${waiting} in its queue` : null
  } catch (error) {
    return `undelivered: its queue could not be read: ${error instanceof Error ? error.message : String(error)}`
  }
}
