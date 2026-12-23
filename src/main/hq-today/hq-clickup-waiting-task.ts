import type { ClickUpComment } from '../../shared/clickup-types'
import type { ClickUpTaskRef, ClickUpWaitingRef } from '../../shared/hq-clickup-waiting-source'
import { parseClickUpCommentRef } from '../../shared/hq-waiting-replies'
import { hqAskedAt, hqReplySpeech } from '../../shared/hq-waiting-intent'
import { clickUpCommentForOwner, clickUpTaggedNames } from '../../shared/hq-reply-addressee'
import type { PulseWaiting } from '../../shared/pulse-types'
import type { AnswerRead } from './hq-clickup-waiting-contest'
import type { HqClickUpWaitingDeps } from './hq-clickup-waiting-replies'

export class ClickUpQuestionUnavailable extends Error {}

/** Codex 02.12 (as Slack's ownerCutOf): the owner's first comment in the question's place after the
 *  answer the waiting took — from there on the talk is his, and nothing more is forwarded. Remembered,
 *  since a later read may no longer list it. */
function ownerCutOf(
  waitingId: string,
  took: number | null,
  ownerAt: readonly number[],
  ownerCut: Map<string, number>
): number | null {
  const known = ownerCut.get(waitingId)
  if (known !== undefined || took === null) {
    return known ?? null
  }
  const first = ownerAt.filter((at) => at > took).sort((a, b) => a - b)[0]
  if (first !== undefined) {
    ownerCut.set(waitingId, first)
  }
  return first ?? null
}

/** The comments after `after` that answer the owner, oldest first. */
function answerComments(
  comments: readonly ClickUpComment[],
  after: number,
  viewer: { id: string; username: string },
  askedIn: string | null,
  ownAccounts?: ReadonlySet<string>
): ClickUpComment[] {
  const seen = new Set<string>()
  return comments
    .filter((comment) => {
      // Why: the owner's own comments and the question itself are not answers; a reply may be
      // listed both under its comment and on the task.
      if (
        (comment.createdAt ?? 0) <= after ||
        comment.id === askedIn ||
        comment.author?.id === viewer.id ||
        (comment.author && ownAccounts?.has(comment.author.id)) ||
        seen.has(comment.id)
      ) {
        return false
      }
      seen.add(comment.id)
      // Custom build (hq-reply-addressee): a comment to someone else is their conversation.
      return clickUpCommentForOwner(comment.body, viewer.username)
    })
    .sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))
}

/** Why: on a busy task only what is addressed to the owner answers him — anyone's text reaches the chat. */
function addressedTo(comment: ClickUpComment, username: string): boolean {
  return (
    clickUpTaggedNames(comment.body).length > 0 && clickUpCommentForOwner(comment.body, username)
  )
}

/** Custom build (hq-clickup-new-ask, owner 04.11): a comment on the task that @mentions the owner with
 *  a question of its own gets its own card. */
export function isNewAskOnTask(comment: ClickUpComment, username: string): boolean {
  return addressedTo(comment, username) && hqReplySpeech(comment.body) === 'question'
}

/** A compact id can name a root or reply. Null means absent, undefined means an incomplete scan. */
async function questionRoot(
  deps: HqClickUpWaitingDeps,
  comments: readonly ClickUpComment[],
  questionId: string,
  parents: Map<string, string | null>
): Promise<string | null | undefined> {
  if (comments.some((comment) => comment.id === questionId)) {
    return questionId
  }
  const known = parents.get(questionId)
  if (known !== undefined) {
    return known
  }
  let incomplete = false
  for (const comment of comments.toReversed()) {
    if (comment.replyCount === 0) {
      continue
    }
    const replies = await deps.listReplies(comment.id).catch(() => null)
    if (!replies) {
      incomplete = true
      continue
    }
    if (replies.some((reply) => reply.id === questionId)) {
      // Why: a thread never moves, and the search costs a call per thread.
      parents.set(questionId, comment.id)
      return comment.id
    }
  }
  return incomplete ? undefined : null
}

export function listQuestionComments(
  deps: HqClickUpWaitingDeps,
  taskId: string,
  group: readonly { waiting: PulseWaiting; ref: ClickUpWaitingRef; raw: string | null }[],
  parents: Map<string, string | null>
): Promise<ClickUpComment[]> {
  const after = Math.min(
    ...group.map(({ waiting }) => Math.max(hqAskedAt(waiting), Number(waiting.replyTs ?? 0) * 1000))
  )
  const roots: string[] = []
  const compact: string[] = []
  for (const { ref, raw } of group) {
    if ('taskRef' in ref && ref.commentId) {
      const parent = ref.parentId ?? parents.get(ref.commentId)
      if (!parent && raw?.startsWith('clickup:')) {
        compact.push(ref.commentId)
      } else {
        roots.push(parent ?? ref.commentId)
      }
    }
  }
  return deps.listComments(taskId, after, roots, async (history) => {
    for (const id of compact) {
      if (!(await questionRoot(deps, history, id, parents))) {
        return false
      }
    }
    return true
  })
}

/** Reads one waiting's answers since its last one; the owner's takeover in the question's place is
 *  remembered in `ownerCut`. */
export async function readAnswers(
  deps: HqClickUpWaitingDeps,
  waiting: PulseWaiting,
  ref: ClickUpTaskRef,
  taskId: string,
  comments: readonly ClickUpComment[],
  viewer: { id: string; username: string; workspaceId?: string },
  parents: Map<string, string | null>,
  ownerCut: Map<string, number>,
  takenBy: ReadonlyMap<string, string>,
  baseline: number,
  ownAccounts?: ReadonlySet<string>
): Promise<AnswerRead> {
  const root =
    ref.parentId ??
    (ref.commentId ? await questionRoot(deps, comments, ref.commentId, parents) : null)
  if (root === undefined) {
    throw new Error('Could not read all candidate ClickUp threads')
  }
  const thread = root === ref.commentId ? null : root
  // The replies endpoint takes just an ID, so verify that its parent belongs to this task first.
  if (
    ref.commentId &&
    (viewer.workspaceId || ref.parentId) &&
    !comments.some((item) => item.id === (thread ?? ref.commentId))
  ) {
    throw new ClickUpQuestionUnavailable()
  }
  const replies = ref.commentId ? await deps.listReplies(thread ?? ref.commentId) : []
  const question = ref.commentId
    ? (thread ? replies : comments).find((c) => c.id === ref.commentId)
    : null
  if (
    ref.commentId &&
    (viewer.workspaceId || question || !waiting.sourceRef?.startsWith('clickup:')) &&
    question?.author?.id !== viewer.id
  ) {
    throw new ClickUpQuestionUnavailable()
  }
  const after = Math.max(
    baseline,
    question?.author?.id === viewer.id
      ? (question.createdAt ?? hqAskedAt(waiting))
      : hqAskedAt(waiting)
  )
  const since = Math.max(after, Math.round(Number(waiting.replyTs ?? 0) * 1000))
  const awaited = waiting.personId ? deps.clickUpUserId(waiting.personId) : null
  const counts = (comment: ClickUpComment): boolean =>
    (awaited !== null && comment.author?.id === awaited) || addressedTo(comment, viewer.username)
  // Anyone's reply under the asking comment; beside it in a thread and on the task, only the
  // person it waits on or a comment that @mentions the owner.
  const onTask = (comment: ClickUpComment): boolean =>
    (ref.commentId ? counts(comment) : comment.author?.id === awaited) &&
    !isNewAskOnTask(comment, viewer.username)
  const candidates = thread
    ? [...replies.filter(counts), ...comments.filter(onTask)]
    : [...replies, ...comments.filter(onTask)]
  const answering = answerComments(candidates, after, viewer, ref.commentId, ownAccounts)
  if (deps.accountCurrent && !deps.accountCurrent()) {
    throw new Error('ClickUp account changed')
  }
  if (!deps.mechanical?.()) {
    deps.observe?.(waiting.id, answering, taskId)
  }
  const claimant = (id: string) => takenBy.get(`comment:${id}`) ?? takenBy.get(id)
  const mine = answering.filter((comment) => (claimant(comment.id) ?? waiting.id) === waiting.id)
  // Why the place (Codex 02.12): the owner's follow-up in the thread cuts only the thread's answers,
  // counted from an answer taken there — a task update beside it is another conversation.
  const place = ref.commentId ? replies : comments
  const inPlace = new Set(place.map((comment) => comment.id))
  const tookId = parseClickUpCommentRef(waiting.replyLink)?.commentId
  const tookAt =
    waiting.replyTs && tookId && inPlace.has(tookId)
      ? Math.round(Number(waiting.replyTs) * 1000)
      : null
  const ownerAt = place.flatMap((comment) =>
    comment.author?.id === viewer.id && comment.id !== ref.commentId ? [comment.createdAt ?? 0] : []
  )
  const mechanical = deps.mechanical?.() ?? false
  const bodied = (comment: ClickUpComment): boolean =>
    inPlace.has(comment.id) && comment.body.trim() !== ''
  // Why always counted (Codex 03.12): a takeover seen in Full mode must still cut after a switch to
  // the mechanical feed, when newer answers have moved the waiting's reply past it.
  // Why only a claimed answer (Codex 16.12 e-cfcce530): a reply other waitings also see may go to one of
  // them in the contest; a cutoff counted from it would drop this waiting's own later answer.
  const takeover = ownerCutOf(
    waiting.id,
    // Why a body: an attachment-only comment is no answer the waiting could take.
    tookAt ??
      mine.find((comment) => bodied(comment) && claimant(comment.id) === waiting.id)?.createdAt ??
      null,
    ownerAt,
    ownerCut
  )
  const before = (cut: number | null) => (comment: ClickUpComment) =>
    cut === null || !inPlace.has(comment.id) || (comment.createdAt ?? 0) < cut
  const fresh = mine.filter(
    (comment) =>
      // Why a body (Codex 03.12): a later attachment-only reply must not hide the text answer.
      comment.body.trim() !== '' &&
      (comment.createdAt ?? 0) > since &&
      before(mechanical ? takeover : null)(comment)
  )
  // Codex 16.12 e-cfcce530: with no answer claimed yet, the cutoff counts from the first one the
  // contest gives this waiting.
  const keep = (awarded: readonly ClickUpComment[]): ClickUpComment[] => {
    if (takeover !== null) {
      return [...awarded]
    }
    const cut = ownerCutOf(waiting.id, awarded.find(bodied)?.createdAt ?? null, ownerAt, ownerCut)
    return awarded.filter(before(mechanical ? cut : null))
  }
  // Custom build (hq-plus-cards): the owner's comment that asked, shown on the answer's card.
  const asked = question?.author?.id === viewer.id ? question.body.trim() || null : null
  // Why the thread's replies only: on the task, a comment may answer any question asked there.
  const own = new Set(ref.commentId ? replies.map((comment) => comment.id) : [])
  const parentId = viewer.workspaceId && question ? (thread ?? question.id) : null
  return { waiting, taskId, fresh, own, asked, keep, parentId, recipient: awaited, after }
}
