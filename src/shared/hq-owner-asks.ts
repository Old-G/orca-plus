// Custom build (owner-asks, F1 25.12): the owner's own messages in the chats and what became of each. One
// record per message; a turn an agent's or an automation's message started is never an answer to him.

export type HqOwnerAskState = 'waiting' | 'answered' | 'stopped' | 'notSent'

export type HqOwnerAsk = {
  /** The message as he sent it: a queued one keeps this id once the queue sends it. */
  askId: string
  sessionId: string
  askedAt: number
  state: HqOwnerAskState
  answeredAt: number | null
  /** The message in the chat's history; null while it waits in the queue. */
  itemId: string | null
  /** The last words of the turn that answered it; null when it ended without any. */
  answerItemId: string | null
}

/** `seenAt`: when he had this very outcome in front of him. */
export type HqOwnerAskSeen = HqOwnerAsk & { seenAt: number | null }

/** Four days: an answer to a question of Friday is still there on Monday. */
export const HQ_OWNER_ASKS_WINDOW_MS = 4 * 24 * 60 * 60_000

/** What became of the message, as one name: what he saw of a refused send is not the answer to its retry. */
export const hqOwnerAskOutcome = (
  ask: Pick<HqOwnerAsk, 'state' | 'answerItemId' | 'itemId'>
): string => `${ask.state}:${ask.answerItemId ?? ask.itemId ?? ''}`

/** An answer, or word that there will be none, he has not had in front of him. */
export const hqOwnerAskUnread = (ask: HqOwnerAskSeen): boolean =>
  ask.state !== 'waiting' && ask.seenAt === null

export type HqChatOutline = 'answer' | 'waiting'

/** The outline of each chat in the Feed; a chat without one has nothing of his open. */
export function hqChatOutlines(asks: readonly HqOwnerAskSeen[]): Map<string, HqChatOutline> {
  const outlines = new Map<string, HqChatOutline>()
  for (const ask of asks) {
    if (ask.state === 'answered' && ask.seenAt === null) {
      outlines.set(ask.sessionId, 'answer')
    } else if ((ask.state === 'waiting' || hqOwnerAskUnread(ask)) && !outlines.has(ask.sessionId)) {
      outlines.set(ask.sessionId, 'waiting')
    }
  }
  return outlines
}
