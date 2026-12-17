// Custom build (hq-clickup-waiting): a question asked in a ClickUp comment waits for its answer like a
// Slack one — Orca+ reads the replies under that comment (or beside it, when it was itself a reply in a
// thread) and the task's comments (no model), records each answer from someone else in order, and the
// waiting-reply relay hands it to the chat as quoted data.
import { hqReaderInterval } from './hq-reader-interval'
import type { ClickUpComment } from '../../shared/clickup-types'
import { parseClickUpCommentRef } from '../../shared/hq-waiting-replies'
import type { PulseWaiting, PulseWaitingReply } from '../../shared/pulse-types'
import { clickUpCommentForOwner } from '../../shared/hq-reply-addressee'
import { createDebouncedSingleFlight } from '../orca-plus/debounced-single-flight'
import { hqClickUpWaitingDueIds } from './hq-clickup-waiting-cadence'
import { recordContested, type AnswerRead } from './hq-clickup-waiting-contest'
import { claudeBackgroundAllows } from '../claude-limit-guard/claude-background-gate'

// Why: ClickUp has no push for comments here; three minutes keeps two calls per question cheap.
const POLL_MS = 3 * 60_000
const FIRST_POLL_MS = 30_000

export type HqClickUpWaitingDeps = {
  listOpen: () => PulseWaiting[]
  /** The task's own id for a custom id such as DEV-123. */
  taskId: (taskRef: string) => Promise<string | null>
  listComments: (taskId: string) => Promise<ClickUpComment[]>
  listReplies: (commentId: string) => Promise<ClickUpComment[]>
  /** The owner — the account ClickUp is connected with. */
  viewer: () => Promise<{ id: string; username: string }>
  /** The ClickUp user id of the person a waiting is on, when known. */
  clickUpUserId: (personId: string) => string | null
  recordReply: (id: string, reply: PulseWaitingReply) => PulseWaiting | null
  /** Custom build (hq-ledger-answers): the comments that answer a waiting since it was asked, for
   *  the ledger's answers in shadow. */
  observe?: (waitingId: string, answers: readonly ClickUpComment[], taskId: string) => void
  /** Codex 02.12 (as Slack's): in the mechanical feed every answer goes straight to its chat, so once the
   *  owner writes in the question's place the talk is his; in Full mode each answer is a card he reads. */
  mechanical?: () => boolean
  /** Codex 02.12: closed waitings that took an answer lately; the comment each took stays its own. */
  listTaken?: () => PulseWaiting[]
  /** Codex 03.12: every answer link a waiting took lately, oldest first — kept across restarts, since a
   *  waiting's record names only its newest answer. */
  listClaims?: () => readonly { waitingId: string; link: string }[]
}

/** The comment id an answer's link names («…?comment=<id>»), null for none. */
function commentIdOf(link: string | null): string | null {
  return link ? (/[?&]comment=([^&#]+)/.exec(link)?.[1] ?? null) : null
}

function takenCommentId(waiting: PulseWaiting): string | null {
  return commentIdOf(waiting.replyLink ?? null)
}

/** Codex 16.12: every comment one reply carries — the linked newest plus the older ones in `also=`,
 *  so a claim on each survives a restart through the reply's link. */
function commentIdsOf(link: string | null): string[] {
  const newest = commentIdOf(link)
  const also = link ? (/[?&]also=([^&#]+)/.exec(link)?.[1] ?? '') : ''
  return [...(newest ? [newest] : []), ...also.split(',').filter(Boolean)]
}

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
  askedIn: string | null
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
  return comment.body.toLowerCase().includes(`@${username.toLowerCase()}`)
}

/** Custom build (hq-clickup-new-ask, owner 04.11): a comment on the task that @mentions the owner with
 *  a question of its own is a new request, not an answer to an old one — it gets its own card. Replies
 *  under the asking comment still answer it, whatever they say. */
export function isNewAskOnTask(comment: ClickUpComment, username: string): boolean {
  return addressedTo(comment, username) && comment.body.includes('?')
}

/** The thread a question sits in when it was itself a reply; ClickUp threads are one level deep, so
 *  its answers land beside it. Null for a top-level question or one not found among recent threads. */
async function threadOf(
  deps: HqClickUpWaitingDeps,
  comments: readonly ClickUpComment[],
  questionId: string,
  parents: Map<string, string | null>
): Promise<string | null> {
  if (comments.some((comment) => comment.id === questionId)) {
    return null
  }
  const known = parents.get(questionId)
  if (known !== undefined) {
    return known
  }
  let parent: string | null = null
  for (const comment of comments.toReversed()) {
    if (comment.replyCount === 0) {
      continue
    }
    const replies = await deps.listReplies(comment.id)
    if (replies.some((reply) => reply.id === questionId)) {
      parent = comment.id
      break
    }
  }
  // Why: a thread never moves, and the search costs a call per thread.
  parents.set(questionId, parent)
  return parent
}

/** Reads one waiting's answers since its last one; the owner's takeover in the question's place is
 *  remembered in `ownerCut`. */
async function readAnswers(
  deps: HqClickUpWaitingDeps,
  waiting: PulseWaiting,
  ref: { taskRef: string; commentId: string | null },
  taskId: string,
  viewer: { id: string; username: string },
  parents: Map<string, string | null>,
  ownerCut: Map<string, number>,
  takenBy: ReadonlyMap<string, string>
): Promise<AnswerRead> {
  const comments = await deps.listComments(taskId)
  const thread = ref.commentId ? await threadOf(deps, comments, ref.commentId, parents) : null
  const replies = ref.commentId ? await deps.listReplies(thread ?? ref.commentId) : []
  const since = Math.max(waiting.createdAt, Math.round(Number(waiting.replyTs ?? 0) * 1000))
  const awaited = waiting.personId ? deps.clickUpUserId(waiting.personId) : null
  const counts = (comment: ClickUpComment): boolean =>
    (awaited !== null && comment.author?.id === awaited) || addressedTo(comment, viewer.username)
  // Anyone's reply under the asking comment; beside it in a thread and on the task, only the
  // person it waits on or a comment that @mentions the owner.
  const onTask = (comment: ClickUpComment): boolean =>
    counts(comment) && !isNewAskOnTask(comment, viewer.username)
  const candidates = thread
    ? [...replies.filter(counts), ...comments.filter(onTask)]
    : [...replies, ...comments.filter(onTask)]
  const answering = answerComments(candidates, waiting.createdAt, viewer, ref.commentId)
  deps.observe?.(waiting.id, answering, taskId)
  const mine = answering.filter((comment) => (takenBy.get(comment.id) ?? waiting.id) === waiting.id)
  // Why the place (Codex 02.12): the owner's follow-up in the thread cuts only the thread's answers,
  // counted from an answer taken there — a task update beside it is another conversation.
  const place = ref.commentId ? replies : comments
  const inPlace = new Set(place.map((comment) => comment.id))
  const tookId = takenCommentId(waiting)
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
      mine.find((comment) => bodied(comment) && takenBy.get(comment.id) === waiting.id)
        ?.createdAt ??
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
  const asked = ref.commentId
    ? [...comments, ...replies].find((comment) => comment.id === ref.commentId)?.body.trim() || null
    : null
  // Why the thread's replies only: on the task, a comment may answer any question asked there.
  const own = new Set(ref.commentId ? replies.map((comment) => comment.id) : [])
  return { waiting, taskId, fresh, own, asked, keep }
}

/** Records each open ClickUp waiting's answers not taken yet, as one reply in order; returns how many
 *  waitings got one. */
export async function pollHqClickUpWaitingReplies(
  deps: HqClickUpWaitingDeps,
  parents = new Map<string, string | null>(),
  ownerCut = new Map<string, number>(),
  /** Codex 02.12: comment id → the waiting that took it, kept across polls — a waiting's link names
   *  only its newest answer, so an older one it took would lose its claim. */
  takenBy = new Map<string, string>(),
  /** Custom build (clickup-waiting-cadence): per waiting, when it was last read; absent = all read now. */
  lastRead?: Map<string, number>,
  now: number = Date.now()
): Promise<number> {
  const open = deps.listOpen()
  const openIds = new Set(open.map((waiting) => waiting.id))
  for (const id of lastRead?.keys() ?? []) {
    if (!openIds.has(id)) {
      lastRead?.delete(id)
    }
  }
  const asking = open.flatMap((waiting) => {
    const ref = waiting.direction === 'on-them' ? parseClickUpCommentRef(waiting.sourceRef) : null
    return ref && waiting.status === 'open' ? [{ waiting, ref }] : []
  })
  if (asking.length === 0) {
    return 0
  }
  // Why per pass: waitings on one task read its comments once, and one thread's replies once.
  const comments = new Map<string, Promise<ClickUpComment[]>>()
  const replies = new Map<string, Promise<ClickUpComment[]>>()
  const once = <T>(cache: Map<string, Promise<T>>, key: string, read: () => Promise<T>) => {
    const known = cache.get(key)
    if (known) {
      return known
    }
    const started = read()
    cache.set(key, started)
    return started
  }
  const source = deps
  deps = {
    ...source,
    listComments: (taskId) => once(comments, taskId, () => source.listComments(taskId)),
    listReplies: (commentId) => once(replies, commentId, () => source.listReplies(commentId))
  }
  const viewer = await deps.viewer()
  // Why (Codex 02.12): a comment two waitings both see (same task, same person) goes to one; the one
  // that took it keeps it, and a claim is made before the answer is forwarded.
  // Why first (Codex 03.12): the journal of answers taken keeps a claim its waiting's record lost to a
  // newer answer; the first waiting to take a comment keeps it.
  for (const claim of deps.listClaims?.() ?? []) {
    for (const id of commentIdsOf(claim.link)) {
      if (!takenBy.has(id)) {
        takenBy.set(id, claim.waitingId)
      }
    }
  }
  for (const taken of [...(deps.listTaken?.() ?? []), ...deps.listOpen()]) {
    // T5: an answer held behind an unread one took its comments too.
    const links = [taken.replyLink ?? null, taken.replyNext?.link ?? null]
    for (const id of links.flatMap(commentIdsOf)) {
      if (!takenBy.has(id)) {
        takenBy.set(id, taken.id)
      }
    }
  }
  // Why the resolved id, over every open waiting (Codex 16.12): a custom task ID and the internal one
  // name the same task, and every waiting on it contests its comments — T5: so they are read together.
  const taskIds = new Map<string, string | null>()
  for (const { ref } of asking) {
    if (!taskIds.has(ref.taskRef)) {
      taskIds.set(ref.taskRef, await deps.taskId(ref.taskRef).catch(() => null))
    }
  }
  const due = lastRead
    ? hqClickUpWaitingDueIds(open, lastRead, now, (ref) => taskIds.get(ref) ?? null)
    : null
  const failed = new Set<string>()
  const reads: AnswerRead[] = []
  for (const { waiting, ref } of asking) {
    if (due && !due.has(waiting.id)) {
      continue
    }
    try {
      const taskId = taskIds.get(ref.taskRef) ?? null
      const read = taskId
        ? await readAnswers(deps, waiting, ref, taskId, viewer, parents, ownerCut, takenBy)
        : null
      if (read) {
        reads.push(read)
      } else {
        lastRead?.set(waiting.id, now)
      }
    } catch (error) {
      failed.add(waiting.id)
      console.warn(`[hq-clickup-waiting] reading ${waiting.id} failed:`, error)
    }
  }
  // Why all of them as one reply (Codex 16.12): a slow pass can find an answer and its correction;
  // taking only the newest lost the older, and taking one per pass left the next to a poll the waiting
  // may not stay open for. Together, in order, the chat reads both.
  // Why a contest first (T5, Codex 16.12): where waitings share a task, each comment is given to one of
  // them before any batch is recorded; a waiting that closed meanwhile takes nothing, and the comments
  // it was given go to the others in the next round.
  const answered = recordContested(reads, takenBy, deps.recordReply)
  for (const { waiting } of asking) {
    if (due && !due.has(waiting.id)) {
      continue
    }
    // Why not after an answer: the next answer to the same thread is read on the next pass.
    if (failed.has(waiting.id) || answered.has(waiting.id)) {
      lastRead?.delete(waiting.id)
    } else {
      lastRead?.set(waiting.id, now)
    }
  }
  return answered.size
}

// Why: not on every pulse change — those are frequent, and each pass costs ClickUp calls.
export function startHqClickUpWaitingReplies(deps: HqClickUpWaitingDeps): () => void {
  const parents = new Map<string, string | null>()
  const ownerCut = new Map<string, number>()
  const takenBy = new Map<string, string>()
  const lastRead = new Map<string, number>()
  const flight = createDebouncedSingleFlight(
    async () => {
      if (claudeBackgroundAllows('ClickUp waiting replies')) {
        await pollHqClickUpWaitingReplies(deps, parents, ownerCut, takenBy, lastRead)
      }
    },
    (error) => console.warn('[hq-clickup-waiting] poll failed:', error),
    FIRST_POLL_MS
  )
  const stopInterval = hqReaderInterval(() => void flight.runNow(), POLL_MS)
  flight.schedule()
  return () => {
    stopInterval()
    flight.dispose()
  }
}
