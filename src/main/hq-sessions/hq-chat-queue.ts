// Custom build (hq-close-keeps-messages, T2c 22.12): a native chat's own queue, as the close of a finished chat
// reads and hands it on (hq-undelivered.ts).
import type { MoveRunChat } from '../automations/run-history/run-writer'
import { carryQueuedMessages } from '../bots/bot-chat-queued-carry'
import {
  isUnsettledQueuedMessage,
  type QueuedMessageRow
} from '../native-chat/agent-session-journal/queued-messages/queued-message-table'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { HqChatQueue } from './hq-undelivered'

/** Another chat's plain words. The owner's, a file, an automation's run or mail with a reply owed lose
 *  something as text in a letter. */
function relayable({ body, unattended }: QueuedMessageRow): boolean {
  return (
    unattended === true &&
    body.blocks.every((block) => block.type === 'text') &&
    !body.from &&
    !body.automationRun &&
    !body.connectorClaim &&
    !body.connectorDelivery &&
    !body.command &&
    !body.skills?.length
  )
}

function textOf({ body }: QueuedMessageRow): string {
  return body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n')
}

export function hqChatQueue(
  running: () => StructuredAgentSessionHost | null,
  moveRunChat: MoveRunChat
): HqChatQueue {
  const opened = (): StructuredAgentSessionHost => {
    const host = running()
    if (!host) {
      throw new Error('native chats are not running')
    }
    return host
  }
  return {
    async undelivered(sessionId) {
      const host = opened()
      // Why: a terminal chat has no queue here; its close has nothing to look at.
      if (!host.deps.store.getConversation(sessionId)) {
        return []
      }
      const cards = await (await host.conversation(sessionId)).journal.queuedMessages.list()
      return cards
        .filter(isUnsettledQueuedMessage)
        .map((card) => ({ id: card.messageId, text: textOf(card), relayable: relayable(card) }))
    },
    move: (from, to, ids) =>
      // Why not a connector's: the carry would withdraw it, telling its sender the work stopped.
      carryQueuedMessages(
        opened(),
        from,
        to,
        moveRunChat,
        (card) => ids.has(card.messageId) && !card.body.connectorDelivery
      ),
    async withdraw(sessionId, ids) {
      const host = opened()
      const queue = (await host.conversation(sessionId)).journal.queuedMessages
      await host.serialize(sessionId, async () => {
        for (const id of ids) {
          // Why: the text being typed over it is somebody's own, not what the letter carried.
          if (!(await queue.editHeld(id))) {
            await queue.withdraw([id])
          }
        }
      })
    }
  }
}
