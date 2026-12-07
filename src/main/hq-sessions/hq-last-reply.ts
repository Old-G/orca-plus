// Custom build (hq-owner-autoclose, T1 02.12): a chat's whole last reply, read from its own journal.
// Why not the journal's report row: that keeps one flattened line of ≤ ~300 characters, which loses the
// last line of a long reply — and the last line is what says «Чат можно закрывать».
import { agentSessionCurrentContextRows } from '../../shared/agent-session/conversation-context/agent-session-context-clear'
import { isTextBlock } from '../../shared/native-chat/native-chat-types'
import { readStructuredJournalPage } from '../runtime/orchestration/workers/archives/structured-worker-journal-page'

/** The newest items are enough: a reply is followed by at most a few rows (turn end, status). Custom build
 *  (hq-smart-close, Codex 07.12): a long worker turn's tool rows can fill that tail before its prompt, so a
 *  tail that falls short is read once more, deeper. */
const TAIL_ITEMS = [200, 2000] as const

export type HqLastReply = { text: string; at: number }

/** The last assistant text and when it was seen; null when the turn has none or a prompt came after it.
 *  Throws when the journal cannot be read or its tail does not reach the turn's prompt. A reply of several parts is joined, so a «Не закрывай» in any part is seen. */
export async function readHqLastReply(sessionId: string): Promise<HqLastReply | null> {
  for (const limit of TAIL_ITEMS) {
    const reply = await readTail(sessionId, limit)
    if (reply !== SHORT) {
      return reply
    }
  }
  throw new Error('the last turn is longer than the journal tail read')
}

const SHORT = Symbol('short')

async function readTail(
  sessionId: string,
  limit: number
): Promise<HqLastReply | null | typeof SHORT> {
  const page = await readStructuredJournalPage(sessionId, limit)
  if (!page) {
    // Why: unreadable is not «no reply»: the caller tries again on the next sweep.
    throw new Error('the chat journal cannot be read')
  }
  // Why: rows before a /clear are another conversation; the reply is the assistant text after the last prompt.
  const current = agentSessionCurrentContextRows(page.items).items
  const messages = current
    .toSorted((a, b) => a.sequence - b.sequence || (a.sequenceIndex ?? 0) - (b.sequenceIndex ?? 0))
    .flatMap((item) => (item.body.kind === 'message' ? [{ item, body: item.body }] : []))
  const parts: string[] = []
  let at = 0
  let reachedPrompt = false
  for (const { item, body } of messages.toReversed()) {
    if (body.role === 'user') {
      reachedPrompt = true
      break
    }
    if (body.role !== 'assistant') {
      continue
    }
    const text = body.blocks
      .filter(isTextBlock)
      .map((block) => block.text)
      .join('\n')
      .trim()
    if (text) {
      parts.unshift(text)
      at = Math.max(at, body.completedAt ?? item.observedAt)
    }
  }
  // Why: a tail that ends before the turn's prompt may hide an earlier part saying «Не закрывай»; unverified stays open.
  // Custom build (hq-smart-close, Codex 07.12): thrown, not null — null reads as «no reply», which closes a chat.
  if (!reachedPrompt && page.hasOlder) {
    return SHORT
  }
  return parts.length > 0 ? { text: parts.join('\n'), at } : null
}
