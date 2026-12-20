import { withIncomingOrigin } from './hq-incoming-origin'
import { clickUpTaggedNames } from '../../shared/hq-reply-addressee'
import type { PulseWaiting } from '../../shared/pulse-types'
import type { ClickUpComment } from '../../shared/clickup-types'
import {
  hqReplyCandidates,
  hqReplyGroups,
  hqReplyIntent,
  type HqReplyCandidate,
  type HqReplyPart
} from '../../shared/hq-waiting-intent'
import { clickUpAnswerLink, clickUpClaimKey, type AnswerRead } from './hq-clickup-waiting-contest'
import type { HqClickUpWaitingDeps } from './hq-clickup-waiting-replies'

type Entry = { comment: ClickUpComment; reads: AnswerRead[] }
type Part = HqReplyPart & { comment: ClickUpComment; read: AnswerRead }

function candidate(read: AnswerRead, id: string): HqReplyCandidate {
  return {
    waiting: read.waiting,
    asked: read.asked,
    recipient: read.recipient,
    place: read.own.has(id) ? 'thread' : 'conversation'
  }
}

/** Mechanical claims are disjoint before the unread queue sees them. A rejected claim never
 * falls through to another waiting. Full mode retains its own manual contest. */
export async function matchClickUpAnswers(
  reads: readonly AnswerRead[],
  open: readonly PulseWaiting[],
  deps: HqClickUpWaitingDeps,
  taken: ReadonlyMap<string, string>,
  sourceAccount?: string
): Promise<readonly AnswerRead[]> {
  if (!reads.some((read) => read.fresh.length)) {
    return reads
  }
  const reviews = deps.reviews?.(Math.min(...reads.map((read) => read.after)))
  const available = reads.map((read) => ({
    ...read,
    fresh: read.fresh.filter(
      (comment) => !reviews?.held('clickup', clickUpClaimKey(read, comment.id))
    )
  }))
  if (!deps.mechanical?.()) {
    return available
  }
  const entries = new Map<string, Entry>()
  const assigned = new Map<string, string>()
  for (const read of available) {
    for (const comment of read.fresh) {
      const key = clickUpClaimKey(read, comment.id)
      const previous = taken.get(key)
      if (previous && !read.chat) {
        assigned.set(key, previous)
        continue
      }
      if (previous && previous !== read.waiting.id) {
        continue
      }
      const entry: Entry = entries.get(key) ?? { comment, reads: [] }
      entry.reads.push(read)
      entries.set(key, entry)
    }
  }
  const others: HqReplyCandidate[] = open.map((waiting) => ({
    waiting,
    recipient: waiting.personId ? deps.clickUpUserId(waiting.personId) : null,
    place: 'elsewhere'
  }))
  const parts: Part[] = []
  for (const { comment, reads: seen } of entries.values()) {
    const read = seen.find((item) => item.own.has(comment.id)) ?? seen[0]
    const addressed = clickUpTaggedNames(comment.body).length > 0
    const local = seen.map((item) => ({ ...candidate(item, comment.id), addressed }))
    const at = comment.createdAt ?? 0
    const adjacent = available
      .filter(
        (item) =>
          item.taskId === read.taskId &&
          item.after < at &&
          !seen.includes(item) &&
          (!item.recipient || item.recipient === comment.author?.id)
      )
      .map((item): HqReplyCandidate => ({ ...candidate(item, comment.id), place: 'elsewhere' }))
    const candidates = hqReplyCandidates([...local, ...adjacent], others, at)
    const thread = read.own.has(comment.id)
      ? (read.parentId ?? read.chat?.threadId ?? read.waiting.sourceRef)
      : ''
    parts.push({
      read,
      comment,
      candidates,
      at,
      text: comment.body.trim(),
      author: comment.author?.id ?? null,
      place: `${read.taskId}:${thread}`
    })
  }
  for (const group of hqReplyGroups(parts)) {
    const { read, author, candidates } = group[0]
    const text = group.map((part) => part.text).join('\n')
    const decision = hqReplyIntent(text, author, candidates)
    if (!decision || decision.kind === 'question') {
      continue
    }
    if (decision.kind === 'ambiguous') {
      const last = group.at(-1) ?? group[0]
      await reviews?.show(
        withIncomingOrigin(
          {
            channel: 'clickup',
            sourceAccount,
            ts: clickUpClaimKey(read, last.comment.id),
            threadTs: null,
            authorSlackId: null,
            venue: 'channel',
            author: last.comment.author?.username || 'Someone',
            at: last.at,
            text,
            permalink: clickUpAnswerLink(
              read,
              group.map((part) => part.comment)
            )
          },
          {
            sourceAccount,
            sourceAuthorId: last.comment.author?.id,
            sourceThread: read.own.has(last.comment.id)
              ? (read.chat?.threadId ?? read.parentId ?? null)
              : null
          }
        ),
        decision,
        deps.accountCurrent
      )
      continue
    }
    for (const { comment } of group) {
      assigned.set(clickUpClaimKey(read, comment.id), decision.waiting.id)
    }
  }
  return available.map((read) => ({
    ...read,
    fresh: read.fresh.filter(
      (comment) => assigned.get(clickUpClaimKey(read, comment.id)) === read.waiting.id
    )
  }))
}
