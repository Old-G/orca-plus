// Custom build (hq-owner-autoclose, T1 02.12): a chat's whole last reply, read from its own journal.
// Why not the journal's report row: that keeps one flattened line of ≤ ~300 characters, which loses the
// last line of a long reply — and the last line is what says «Чат можно закрывать».
import { agentSessionCurrentContextRows } from '../../shared/agent-session/conversation-context/agent-session-context-clear'
import { isTextBlock } from '../../shared/native-chat/native-chat-types'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { readStructuredLineageJournalPage } from '../runtime/orchestration/workers/archives/structured-worker-journal-page'

/** Custom build (hq-smart-close, Codex 07.12): a long worker turn's tool rows fill one page before its prompt,
 *  so the journal is paged back until its turn row or a /clear is in, at most this many rows. */
const MAX_ITEMS = 2000

function reachesTurnStart(items: readonly AgentJournalRenderItem[]): boolean {
  const current = agentSessionCurrentContextRows(items)
  return (
    items.length >= MAX_ITEMS ||
    current.sequence > 0 ||
    // Why not a prompt (T23b): a message sent into the turn comes after the turn row that says when it ended.
    current.items.some(({ body }) => body.kind === 'turn')
  )
}

export type HqLastReply = { text: string; at: number }

/** The last assistant text and when it was seen; null when the turn has none or a prompt came after it.
 *  Throws when the journal cannot be read or its tail does not reach the turn's prompt. A reply of several parts is joined, so a «Не закрывай» in any part is seen. */
export async function readHqLastReply(
  sessionId: string,
  requireCompletedTurn = false
): Promise<HqLastReply | null> {
  const page = await readStructuredLineageJournalPage([sessionId], reachesTurnStart)
  if (!page) {
    // Why: unreadable is not «no reply»: the caller tries again on the next sweep.
    throw new Error('the chat journal cannot be read')
  }
  // Why: rows before a /clear are another conversation; the reply is the assistant text after the last prompt.
  const context = agentSessionCurrentContextRows(page.items)
  const current = context.items
  const ordered = current.toSorted(
    (a, b) => a.sequence - b.sequence || (a.sequenceIndex ?? 0) - (b.sequenceIndex ?? 0)
  )
  const turn = ordered.findLast((item) => item.body.kind === 'turn')
  if (requireCompletedTurn) {
    if (
      !turn ||
      turn.body.kind !== 'turn' ||
      turn.body.state !== 'completed' ||
      turn.body.outcome !== 'success' ||
      ordered.some(
        (item) =>
          item.sequence > turn.sequence && item.body.kind === 'message' && item.body.role === 'user'
      )
    ) {
      return null
    }
  }
  const parts: string[] = []
  // Why (T23): a text row keeps the time its first words came; the reply ends with its turn, even when a
  // message inside that turn stands between them.
  let at = turn?.body.kind === 'turn' ? (turn.body.completedAt ?? 0) : 0
  let reachedStart = false
  for (const item of ordered.toReversed()) {
    const body = item.body
    // A background event opens its own turn without another user message.
    if (body.kind === 'turn') {
      if (body.state !== 'completed' || body.outcome !== 'success' || parts.length === 0) {
        throw new Error('the latest turn has no confirmed reply')
      }
      reachedStart = true
      break
    }
    if (body.kind !== 'message') {
      continue
    }
    if (body.role === 'user') {
      reachedStart = true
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
  // Custom build (hq-smart-close, Codex 07.12): thrown, not null — null reads as «no reply», which closes a chat;
  // a /clear in the page bounds the turn as a prompt does.
  if (!reachedStart && context.sequence === 0 && page.hasOlder) {
    throw new Error('the last turn is longer than the journal read')
  }
  return parts.length > 0 ? { text: parts.join('\n'), at } : null
}
