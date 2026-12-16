// Custom build (hq-clickup-waiting): how one pass shares the unread ClickUp answers out among the
// waitings that see them, and what of them fits one reply.
import type { ClickUpComment } from '../../shared/clickup-types'
import { HQ_WAITING_REPLY_MAX } from '../../shared/hq-waiting-replies'
import type { PulseWaiting } from '../../shared/pulse-types'

/** One waiting's read of its task: the answers it may take, before shared ones are allotted. */
export type WaitingRead = {
  waiting: PulseWaiting
  taskId: string
  /** Unread answers with text, oldest first, before the takeover cut. */
  unread: ClickUpComment[]
  /** The comments of the question's own place: its thread, or the task for a task-level question. */
  inPlace: Set<string>
  asked: string | null
  /** The owned answers left once the owner's takeover cut, if any, is applied. */
  settle: (own: readonly ClickUpComment[]) => ClickUpComment[]
}

/** Why (Codex P1 16.12, r2): with every unread answer in one reply, the first waiting read took every
 *  comment two waitings on a task both see. A shared comment goes to the waiting whose own place
 *  (thread or task) it is in, else to the first that sees it. */
export function allotShared(reads: readonly WaitingRead[]): Map<string, WaitingRead> {
  const owner = new Map<string, WaitingRead>()
  for (const read of reads) {
    for (const comment of read.unread) {
      const known = owner.get(comment.id)
      if (!known || (!known.inPlace.has(comment.id) && read.inPlace.has(comment.id))) {
        owner.set(comment.id, read)
      }
    }
  }
  return owner
}

export function replyText(unread: readonly ClickUpComment[], oneAuthor: boolean): string {
  return unread
    .map((comment) =>
      oneAuthor
        ? comment.body.trim()
        : `${comment.author?.username ?? 'Someone'}: ${comment.body.trim()}`
    )
    .join('\n\n')
    .slice(0, HQ_WAITING_REPLY_MAX)
}

/** Why (Codex P2 16.12): a reply past the text cap would be claimed but never shown; the oldest answers
 *  that fit go now, the rest on the next pass, after the newest one taken. */
export function withinCap(unread: readonly ClickUpComment[]): ClickUpComment[] {
  let size = 0
  const fit: ClickUpComment[] = []
  for (const comment of unread) {
    // Why the prefix: with several authors each part gets «Name: ».
    size += comment.body.trim().length + (comment.author?.username?.length ?? 7) + 4
    if (fit.length > 0 && size > HQ_WAITING_REPLY_MAX) {
      break
    }
    fit.push(comment)
  }
  return fit
}
