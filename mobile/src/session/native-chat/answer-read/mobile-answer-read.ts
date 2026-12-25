// Custom build (owner-asks, F3): follows the owner's messages of the one chat open on the phone and tells the
// Mac which answers he read there. It asks only while there is something to wait for or to read.
import { createHqAnswerReader } from '../../../../../src/shared/hq-answer-read'
import {
  hqOwnerAskOutcome,
  hqOwnerAskUnread,
  type HqOwnerAskSeen
} from '../../../../../src/shared/hq-owner-asks'
import type { NativeChatMessage } from '../../../../../src/shared/native-chat/native-chat-types'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { isMobileMethodUnavailableError } from '../../../transport/rpc/mobile-method-unavailable'
import { runRpcOperation } from '../../../transport/rpc/rpc-operation'
import { RpcRefusedError } from '../../../transport/rpc/rpc-refused-error'
import { hqAskSeen, hqOwnerAsksRead } from './mobile-answer-read-operations'

const ASK_AGAIN_MS = 5_000
/** Why a second look: the Mac answers from a read up to 1.5 s old, and closes the turn a moment later. */
const ASK_TO_CONFIRM_MS = 3_000
const READ_TIMEOUT_MS = 15_000

/** The phone lags, or holds a long answer cut short: it is read only once its end is there too. */
export function phoneHasOutcome(
  ask: HqOwnerAskSeen,
  messages: readonly Pick<NativeChatMessage, 'id' | 'timestamp' | 'role'>[],
  cutShort: (messageId: string) => boolean
): boolean {
  const itemId = ask.answerItemId ?? ask.itemId
  const at = messages.findIndex((message) => message.id === itemId)
  if (itemId === null || at !== -1) {
    // Why his next message lifts it: he went on from the answer, and reads the chat from its end.
    return (
      ask.answerItemId === null ||
      !cutShort(ask.answerItemId) ||
      messages.slice(at + 1).some((message) => message.role === 'user')
    )
  }
  // Not loaded because it is older than all that is: he sees what came after it.
  const oldest = messages.find((message) => message.timestamp !== null)?.timestamp ?? null
  return oldest !== null && ask.answeredAt !== null && oldest > ask.answeredAt
}

export function createMobileAnswerRead({
  client,
  sessionId
}: {
  client: Pick<RpcClient, 'sendRequest' | 'getState'>
  sessionId: string
}): {
  /** The chat got a message, or its agent started or stopped. */
  chatChanged: () => void
  /** `readAfter` is null while the owner cannot be looking: a dark screen, the app in the background. */
  look: (readAfter: ((ask: HqOwnerAskSeen) => number | null) | null, now: number) => void
} {
  let asks: HqOwnerAskSeen[] = []
  let unavailable = false
  let asking = false
  let changed = true
  let askAt = Infinity
  let confirmAt = Infinity

  const failed = (error: unknown): void => {
    // A Mac without the method, or one that does not take it from this phone: it stays as it was.
    unavailable ||=
      error instanceof RpcRefusedError && isMobileMethodUnavailableError(error.code, error.message)
  }

  const ask = async (now: number): Promise<void> => {
    asking = true
    askAt = now + ASK_AGAIN_MS
    try {
      const answer = await runRpcOperation(
        client,
        hqOwnerAsksRead,
        { sessionId },
        { timeoutMs: READ_TIMEOUT_MS, failWhenDisconnected: true }
      )
      // Why the filter: an older Mac ignores the chat it was asked for and answers with all of them.
      asks = answer.asks.filter((one) => one.sessionId === sessionId)
      if (!asks.some((one) => one.state === 'waiting' || hqOwnerAskUnread(one))) {
        askAt = Infinity
      }
    } catch (error) {
      failed(error)
    } finally {
      asking = false
    }
  }

  const reader = createHqAnswerReader(async (_sessionId, read) => {
    const outcomes = read.map((one) => ({ askId: one.askId, outcome: hqOwnerAskOutcome(one) }))
    try {
      // Late is fine: the note names the outcome he saw, so it never clears a newer one.
      await runRpcOperation(client, hqAskSeen, { sessionId, asks: outcomes })
    } catch (error) {
      failed(error)
      return
    }
    const seenAt = Date.now()
    asks = asks.map((one) =>
      outcomes.some((o) => o.askId === one.askId && o.outcome === hqOwnerAskOutcome(one))
        ? { ...one, seenAt }
        : one
    )
  })

  return {
    chatChanged: () => {
      changed = true
    },
    look: (readAfter, now) => {
      if (unavailable) {
        return
      }
      if (readAfter === null) {
        reader([], () => null, now)
        return
      }
      if (changed) {
        changed = false
        askAt = now
        confirmAt = now + ASK_TO_CONFIRM_MS
      }
      if (!asking && client.getState() === 'connected' && now >= Math.min(askAt, confirmAt)) {
        if (now >= confirmAt) {
          confirmAt = Infinity
        }
        void ask(now)
      }
      reader(asks.filter(hqOwnerAskUnread), readAfter, now)
    }
  }
}
