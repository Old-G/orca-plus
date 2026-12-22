// Custom build (hq-close-keeps-messages, T2c 22.12): a message no turn took keeps its chat open, whoever closes
// it. A restart or a failed turn pauses a chat's queue, and in History nobody finds what waits there.
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import { isUnsettledQueuedMessage } from '../native-chat/agent-session-journal/queued-messages/queued-message-table'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'

/** Why bounded: opening a chat waits for its start or stop, and one that hangs would stop every later close. */
const QUEUE_READ_MS = 10_000

/** `waiting`: how many messages; null for a queue nobody could read, which holds the chat too. */
export type HqQueueHold = { why: string; waiting: number | null }

const unread = (reason: string): HqQueueHold => ({
  why: `undelivered: its queue could not be read: ${reason}`,
  waiting: null
})

/** Why the chat must stay open for its queue; null when nothing waits there. */
export function hqQueueHold(
  sessionId: string,
  host = getStructuredAgentSessionHost()
): Promise<HqQueueHold | null> {
  return withTimeout(readQueueHold(sessionId, host), QUEUE_READ_MS, unread('it does not answer'))
}

async function readQueueHold(
  sessionId: string,
  host: ReturnType<typeof getStructuredAgentSessionHost>
): Promise<HqQueueHold | null> {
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
    return waiting > 0 ? { why: `undelivered: ${waiting} in its queue`, waiting } : null
  } catch (error) {
    return unread(error instanceof Error ? error.message : String(error))
  }
}

/** The chat's own turn runs, or waits for an answer. Read without waiting, so none starts before the caller acts. */
export function hqTurnRuns(sessionId: string, host = getStructuredAgentSessionHost()): boolean {
  const status = host?.readStatusSummary(sessionId)?.status
  return status === 'working' || status === 'attention'
}
