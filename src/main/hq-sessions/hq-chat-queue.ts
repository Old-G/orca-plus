// Custom build (hq-close-keeps-messages, T2c 22.12): what keeps a chat open, whoever closes it. A message no turn
// took does: a restart or a failed turn pauses a chat's queue, and in History nobody finds what waits there.
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import { isUnsettledQueuedMessage } from '../native-chat/agent-session-journal/queued-messages/queued-message-table'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { hqSubagentsHold } from './hq-live-subagents'

/** Why bounded: opening a chat waits for its start or stop, and one that hangs would stop every later close. */
const CHAT_READ_MS = 10_000

/** `waiting`: how many messages; 0 when its turn or its subagents hold it, null when nobody could read it. */
export type HqChatHold = { why: string; waiting: number | null }

const unread = (reason: string): HqChatHold => ({
  why: `undelivered: its queue could not be read: ${reason}`,
  waiting: null
})

/** Why the chat must stay open: a message waiting in it, its own turn, its subagents; null when nothing holds it. */
export function hqChatHold(
  sessionId: string,
  host = getStructuredAgentSessionHost()
): Promise<HqChatHold | null> {
  return withTimeout(readChatHold(sessionId, host), CHAT_READ_MS, unread('it does not answer'))
}

async function readChatHold(
  sessionId: string,
  host: ReturnType<typeof getStructuredAgentSessionHost>
): Promise<HqChatHold | null> {
  try {
    if (!host) {
      throw new Error('native chats are not running')
    }
    // Why: a tab whose chat never started has no queue.
    if (!host.deps.store.getConversation(sessionId)) {
      return null
    }
    const { journal } = await host.conversation(sessionId)
    // Why in the journal's order: whatever was sent before this look is in the queue or in a turn, not on its way.
    const [work, cards] = await journal.readInOrder(() =>
      Promise.all([host.currentWork(sessionId), journal.queuedMessages.list()])
    )
    const waiting = cards.filter(isUnsettledQueuedMessage).length
    if (waiting > 0) {
      return { why: `undelivered: ${waiting} in its queue`, waiting }
    }
    // Last and without waiting: what began while the journal was read.
    const status = host.readStatusSummary(sessionId)?.status
    const passing =
      work?.working() || status === 'working' || status === 'attention'
        ? 'its turn has not ended'
        : hqSubagentsHold(sessionId, (id) => host.reads.readChildWork(id))
    return passing ? { why: passing, waiting: 0 } : null
  } catch (error) {
    return unread(error instanceof Error ? error.message : String(error))
  }
}
