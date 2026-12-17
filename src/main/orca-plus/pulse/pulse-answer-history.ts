import { conflictingSlackReply } from '../../../shared/hq-waiting-replies'
import type { SqliteRow } from '../../sqlite/sqlite-statement'
import type { PulseCore } from './pulse-core'
import { optionalText, text } from './pulse-row-fields'
import { heldReply } from './pulse-headquarters-address'

export function readAnswerHistory(core: PulseCore, row: SqliteRow, mail: boolean) {
  const conflict = conflictingSlackReply(
    optionalText(row, 'source_ref'),
    optionalText(row, 'reply_link')
  )
  const messages = mail
    ? []
    : core.db
        .prepare('SELECT rowid,message,at,preview FROM hq_answers WHERE question=? ORDER BY rowid')
        .all(text(row, 'id'))
        .filter((m) => !conflict || m.message !== row.reply_ts)
  const seen = new Set<string>()
  const history = messages.map((answer) => {
    const message = text(answer, 'message')
    const correction = seen.has(message)
    seen.add(message)
    return {
      id: String(answer.rowid),
      at: Number(answer.at),
      text: text(answer, 'preview'),
      correction
    }
  })
  if (!mail && !conflict && !messages.length && typeof row.reply === 'string') {
    history.push({
      id: 'legacy',
      at: Number(row.replied_at ?? row.created_at),
      text: row.reply.slice(0, 560),
      correction: false
    })
  }
  if (!mail && !messages.length) {
    const held = heldReply(optionalText(row, 'reply_next'))
    if (held) {
      history.push({
        id: 'legacy-next',
        at: Number(row.replied_at ?? row.created_at),
        text: held.text.slice(0, 560),
        correction: false
      })
    }
  }
  const candidate = messages.filter((m) => m.message === row.reply_ts)
  // Pulse passes its current reply only. An edited or clipped body needs an explicit review in Feed.
  const pendingId = conflict
    ? undefined
    : candidate.length === 1 && candidate[0].preview === row.reply
      ? String(candidate[0].rowid)
      : !messages.length && history[0]?.text === row.reply
        ? 'legacy'
        : undefined
  const pendingTs = pendingId ? (optionalText(row, 'reply_ts') ?? undefined) : undefined
  return { history, pendingId, pendingTs }
}
