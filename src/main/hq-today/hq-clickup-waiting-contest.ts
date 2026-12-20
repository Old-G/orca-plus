import { withIncomingOrigin } from './hq-incoming-origin'
// Custom build (clickup-waiting-queue, T5 16.12): where several open ClickUp waitings share a task, each
// comment any of them could take is given to one before any answer is recorded.
import { hqClickUpCardIds } from '../../shared/hq-intake-external'
import type { ClickUpComment } from '../../shared/clickup-types'
import type { PulseWaiting, PulseWaitingReply } from '../../shared/pulse-types'
import { fitBodies, HQ_WAITING_REPLY_MAX, slackTsAt } from '../../shared/hq-waiting-replies'

/** One waiting's read of its task this pass. */
export type AnswerRead = {
  waiting: PulseWaiting
  taskId: string
  recipient: string | null
  after: number
  chat?: { workspaceId: string; channelId: string; threadId: string | null }
  parentId?: string | null
  /** Its answers since its last one, oldest first, before the contest with other waitings. */
  fresh: ClickUpComment[]
  /** The replies in the thread its question sits in — answers to it before any other. */
  own: ReadonlySet<string>
  /** The owner's comment that asked, for the answer's card. */
  asked: string | null
  /** Drops what the owner's takeover cuts from the comments the contest gave it (Codex 16.12). */
  keep?: (awarded: readonly ClickUpComment[]) => ClickUpComment[]
}

/** The first claim survives newer answers, unread queues and process restarts. */
export function restoreClickUpClaims(
  taken: Map<string, string>,
  claims: readonly { waitingId: string; link: string }[],
  waitings: readonly PulseWaiting[]
): void {
  const claim = (id: string, link?: string | null) => {
    for (const key of hqClickUpCardIds(link ?? null)) {
      if (!taken.has(key)) {
        taken.set(key, id)
      }
    }
  }
  for (const { waitingId, link } of claims) {
    claim(waitingId, link)
  }
  for (const waiting of waitings) {
    claim(waiting.id, waiting.replyLink)
    claim(waiting.id, waiting.replyNext?.link)
  }
}

export function clickUpClaimKey(read: AnswerRead, id: string): string {
  return `${read.chat ? read.taskId : 'comment'}:${id}`
}

export function clickUpAnswerLink(read: AnswerRead, answers: readonly ClickUpComment[]): string {
  const answer = answers.at(-1)
  if (!answer) {
    throw new Error('No ClickUp reply to link')
  }
  const link = read.chat
    ? `https://app.clickup.com/${read.chat.workspaceId}/chat/r/${read.chat.channelId}/t/${answer.id}`
    : read.parentId && read.own.has(answer.id)
      ? `https://app.clickup.com/t/${read.taskId}?comment=${read.parentId}&threadedComment=${answer.id}`
      : `https://app.clickup.com/t/${read.taskId}?comment=${answer.id}`
  const older = answers.slice(0, -1).map((comment) => comment.id)
  return older.length ? `${link + (read.chat ? '?' : '&')}also=${older.join(',')}` : link
}

/** T5 (Codex 16.12): which waiting each comment several of them could take goes to — a reply in a
 *  waiting's own thread to it (the newest such waiting asked before the reply); a task comment to the oldest waiting with no
 *  answer yet, else to the newest one asked before it. Comments one waiting alone sees are its own. */
export function contestOwners(
  reads: readonly AnswerRead[],
  takenBy: ReadonlyMap<string, string>
): Map<string, string> {
  const contenders = new Map<string, AnswerRead[]>()
  const at = new Map<string, number>()
  for (const read of reads) {
    for (const comment of read.fresh) {
      const key = clickUpClaimKey(read, comment.id)
      if (!takenBy.has(key)) {
        contenders.set(key, [...(contenders.get(key) ?? []), read])
        at.set(key, comment.createdAt ?? 0)
      }
    }
  }
  const byAge = (a: AnswerRead, b: AnswerRead): number => a.waiting.createdAt - b.waiting.createdAt
  const owners = new Map<string, string>()
  // T5s (Codex 16.12 S2 r2): awards go oldest comment first whatever order the waitings were read in, so
  // the oldest answer takes the oldest waiting and a newer one never takes it from the older's turn.
  const ordered = [...contenders].toSorted(
    ([a], [b]) => (at.get(a) ?? 0) - (at.get(b) ?? 0) || (a < b ? -1 : a > b ? 1 : 0)
  )
  // Thread replies first (T5): a reply answers the newest question asked in its thread before it, so a
  // newer question asked in an older one's thread takes the replies after it.
  for (const [id, list] of ordered) {
    const inThread = list
      .filter((read) => read.own.has(id.slice(id.lastIndexOf(':') + 1)))
      .toSorted(byAge)
    const owner =
      inThread.findLast((read) => read.waiting.createdAt <= (at.get(id) ?? 0)) ?? inThread[0]
    if (owner) {
      owners.set(id, owner.waiting.id)
    }
  }
  // Why the awarded replies (Codex 16.12 r1): a reply two waitings see answers only the one it went to.
  const hasAnswer = (read: AnswerRead): boolean =>
    read.waiting.replyTs !== null ||
    read.fresh.some((comment) => owners.get(clickUpClaimKey(read, comment.id)) === read.waiting.id)
  for (const [id, list] of ordered) {
    if (owners.has(id)) {
      continue
    }
    const sorted = list.toSorted(byAge)
    const owner = sorted.find((read) => !hasAnswer(read)) ?? sorted.at(-1)
    if (owner) {
      owners.set(id, owner.waiting.id)
    }
  }
  return owners
}

/** Records each read's answers as one reply, once every shared comment is given to one waiting; returns
 *  the waitings that took one. */
export function recordContested(
  reads: readonly AnswerRead[],
  takenBy: Map<string, string>,
  recordReply: (id: string, reply: PulseWaitingReply) => PulseWaiting | null,
  observe?: (id: string, answers: readonly ClickUpComment[], taskId: string) => void,
  sourceAccount?: string
): Set<string> {
  const answered = new Set<string>()
  let left: readonly AnswerRead[] = reads
  for (let round = 0; left.length > 0 && round <= reads.length; round += 1) {
    const owners = contestOwners(left, takenBy)
    const refused: AnswerRead[] = []
    for (const read of left) {
      const awarded = read.fresh.filter(
        (comment) =>
          (takenBy.get(clickUpClaimKey(read, comment.id)) ??
            owners.get(clickUpClaimKey(read, comment.id))) === read.waiting.id
      )
      const answers = read.keep ? read.keep(awarded) : awarded
      const answer = answers.at(-1)
      if (!answer) {
        continue
      }
      const authors = new Set(answers.map((comment) => comment.author?.id ?? ''))
      // Why after (Codex 02.12): a waiting that closed meanwhile took nothing; another may take it.
      const took = recordReply(
        read.waiting.id,
        withIncomingOrigin(
          {
            text: fitBodies(
              answers.map((comment) =>
                authors.size === 1
                  ? comment.body.trim()
                  : `${comment.author?.username ?? 'Someone'} (${
                      comment.author?.id ?? '?'
                    }): ${comment.body.trim()}`
              )
            ),
            author: authors.size === 1 ? (answer.author?.username ?? null) : null,
            ts: slackTsAt(answer.createdAt ?? Date.now()),
            link: clickUpAnswerLink(read, answers),
            // Why one author only: the asking chat may get the answer by itself only when one person said it.
            authorId: authors.size === 1 ? (answer.author?.id ?? null) : null,
            asked: read.asked?.slice(0, HQ_WAITING_REPLY_MAX) ?? null,
            // T5: an answer still unread is kept; this one waits behind it, not in its place.
            keepUnread: true,
            // Codex 16.12 r1: which comments it is made of, so a later held batch shows what it carries.
            parts: answers.map((comment) => slackTsAt(comment.createdAt ?? Date.now()))
          },
          {
            sourceAccount,
            sourceAuthorId: answer.author?.id,
            sourceThread: read.own.has(answer.id)
              ? (read.chat?.threadId ?? read.parentId ?? null)
              : null
          }
        )
      )
      if (took) {
        for (const comment of answers) {
          takenBy.set(clickUpClaimKey(read, comment.id), read.waiting.id)
        }
        answered.add(read.waiting.id)
        if (!read.chat) {
          observe?.(read.waiting.id, answers, read.taskId)
        }
      } else {
        refused.push(read)
      }
    }
    if (refused.length === 0) {
      break
    }
    const closed = new Set(refused.map((read) => read.waiting.id))
    left = left.filter((read) => !answered.has(read.waiting.id) && !closed.has(read.waiting.id))
  }
  return answered
}
