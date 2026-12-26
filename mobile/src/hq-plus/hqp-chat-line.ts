// Custom build (DQ1f): which chat took over from which, by the handoffs the Mac has on record. Never by
// address: unrelated chats may report under one.
import type { HqChatContinuation } from '../../../src/shared/hq-chat-links'
import type { HqPlusCard } from '../../../src/shared/hq-plus-log'

/** Who asks on this card. A background job has no session; its name is one job's alone in a room. */
export function hqpChatName(card: HqPlusCard): string | null {
  if (card.type !== 'move') {
    return null
  }
  return card.job ? `${card.room} job/${card.job}` : card.sessionId
}

export class HqpChatLine {
  private readonly from = new Map<string, string>()

  /** Whether anything here was new. */
  learn(steps: readonly HqChatContinuation[]): boolean {
    const news = steps.filter((step) => this.from.get(step.sessionId) !== step.fromSessionId)
    news.forEach((step) => this.from.set(step.sessionId, step.fromSessionId))
    return news.length > 0
  }

  /** These chats and every one they continue; a set, so a loop ends. */
  behind(chats: readonly string[]): ReadonlySet<string> {
    const line = new Set(chats)
    for (const chat of line) {
      const from = this.from.get(chat)
      if (from) {
        line.add(from)
      }
    }
    return line
  }

  /** One chat, or one that took over from the other. */
  same(a: readonly string[], b: readonly string[]): boolean {
    const [before, otherBefore] = [this.behind(a), this.behind(b)]
    return a.some((chat) => otherBefore.has(chat)) || b.some((chat) => before.has(chat))
  }
}
