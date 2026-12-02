// Custom build (hq-owner-autoclose, T1 02.12): a chat's whole last reply, read from its own journal.
// Why not the journal's report row: that keeps one flattened line of ≤ ~300 characters, which loses the
// last line of a long reply — and the last line is what says «Чат можно закрывать».
import { isTextBlock } from '../../shared/native-chat/native-chat-types'
import { readStructuredJournalPage } from '../runtime/orchestration/workers/archives/structured-worker-journal-page'

/** The newest items are enough: a reply is followed by at most a few rows (turn end, status). */
const TAIL_ITEMS = 60

export type HqLastReply = { text: string; at: number }

/** The last assistant text and when it was seen; null when none is in the tail, the journal cannot be read,
 *  or a prompt came after it (the reply is then no longer the chat's last word). */
export async function readHqLastReply(sessionId: string): Promise<HqLastReply | null> {
  const page = await readStructuredJournalPage(sessionId, TAIL_ITEMS)
  if (!page) {
    return null
  }
  const messages = page.items
    .filter((item) => item.body.kind === 'message')
    .toSorted((a, b) => a.sequence - b.sequence || (a.sequenceIndex ?? 0) - (b.sequenceIndex ?? 0))
  for (const item of messages.toReversed()) {
    if (item.body.kind !== 'message') {
      continue
    }
    if (item.body.role === 'user') {
      return null
    }
    if (item.body.role !== 'assistant') {
      continue
    }
    const text = item.body.blocks
      .filter(isTextBlock)
      .map((block) => block.text)
      .join('\n')
      .trim()
    if (text) {
      return { text, at: item.body.completedAt ?? item.observedAt }
    }
  }
  return null
}
