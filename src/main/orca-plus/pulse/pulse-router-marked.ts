// Router v4 (Codex 08.12): the marked message as the intake saw it, kept on its `mark` chat event (T2) —
// author, words, thread root, its own time. The fallback for a 👾 the ledger never kept, so a gold line and
// `route explain` still have the routing inputs. Read only.
import type { PulseCore } from './pulse-core'

export type MarkedMessage = {
  author: string | null
  authorId: string | null
  text: string | null
  threadTs: string | null
  msgAt: number | null
}

const str = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value : null

export function markedMessageOf(
  core: PulseCore,
  channel: string,
  ts: string
): MarkedMessage | null {
  let row: Record<string, unknown> | undefined
  try {
    row = core.db
      .prepare(
        "SELECT thread_ts, detail FROM chat_events WHERE kind = 'mark' AND channel = ? AND ts = ? ORDER BY id LIMIT 1"
      )
      .get(channel, ts)
  } catch {
    // a database from before the chat event log
    return null
  }
  if (!row) {
    return null
  }
  let detail: Record<string, unknown> = {}
  try {
    const parsed: unknown = JSON.parse(typeof row.detail === 'string' ? row.detail : '{}')
    detail = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
  } catch {
    detail = {}
  }
  const thread = str(row.thread_ts)
  return {
    author: str(detail.author),
    authorId: str(detail.authorId),
    // Why: a card's text (`textIsCard`, true live, 1 from the backfill) is our summary, not the person's words.
    text: detail.textIsCard ? null : str(detail.text),
    threadTs: thread && thread !== ts ? thread : null,
    msgAt: typeof detail.msgAt === 'number' ? detail.msgAt : null
  }
}
