// Custom build (hq-clickup-waiting): a question asked in a ClickUp comment waits for its answer like a
// Slack one — Orca+ reads the replies under that comment (or beside it, when it was itself a reply in a
// thread) and the task's comments (no model), records the newest from someone else, and the
// waiting-reply relay hands it to the chat as quoted data.
import type { ClickUpComment } from '../../shared/clickup-types'
import {
  HQ_WAITING_REPLY_MAX,
  parseClickUpCommentRef,
  slackTsAt
} from '../../shared/hq-waiting-replies'
import type { PulseWaiting, PulseWaitingReply } from '../../shared/pulse-types'
import { clickUpCommentForOwner } from '../../shared/hq-reply-addressee'
import { createDebouncedSingleFlight } from '../orca-plus/debounced-single-flight'
import { hqClickUpWaitingDueIds } from './hq-clickup-waiting-cadence'
import { claudeBackgroundAllows } from '../claude-limit-guard/claude-background-gate'
import { allotShared, replyText, withinCap, type WaitingRead } from './hq-clickup-waiting-allot'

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

const takenCommentId = (waiting: PulseWaiting) => commentIdOf(waiting.replyLink ?? null)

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

async function readWaiting(
  deps: HqClickUpWaitingDeps,
  waiting: PulseWaiting,
  ref: NonNullable<ReturnType<typeof parseClickUpCommentRef>>,
  viewer: { id: string; username: string },
  takenBy: Map<string, string>,
  parents: Map<string, string | null>,
  ownerCut: Map<string, number>
): Promise<WaitingRead | null> {
  const taskId = await deps.taskId(ref.taskRef)
  if (!taskId) {
    return null
  }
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
  // Why all of them (Codex P1 16.12): a waiting read every half hour can find two answers at once;
  // the record keeps one answer, so both go in it, oldest first, or the older never reaches the chat.
  const unread = mine.filter(
    (comment) =>
      // Why a body (Codex 03.12): a later attachment-only reply must not hide the text answer.
      comment.body.trim() !== '' && (comment.createdAt ?? 0) > since
  )
  const earlier = mine.filter((comment) => (comment.createdAt ?? 0) <= since)
  const ownerAt = place.flatMap((comment) =>
    comment.author?.id === viewer.id && comment.id !== ref.commentId ? [comment.createdAt ?? 0] : []
  )
  // Why after the allotment (Codex 16.12 r3): a comment another waiting got starts no takeover here.
  const settle = (own: readonly ClickUpComment[]): ClickUpComment[] => {
    // Why always counted (Codex 03.12): a takeover seen in Full mode must still cut after a switch to
    // the mechanical feed, when newer answers have moved the waiting's reply past it.
    const takeover = ownerCutOf(
      waiting.id,
      // Why a body: an attachment-only comment is no answer the waiting could take.
      tookAt ??
        [...earlier, ...own].find((comment) => inPlace.has(comment.id) && comment.body.trim())
          ?.createdAt ??
        null,
      ownerAt,
      ownerCut
    )
    const cut = deps.mechanical?.() ? takeover : null
    return own.filter(
      (comment) => cut === null || !inPlace.has(comment.id) || (comment.createdAt ?? 0) < cut
    )
  }
  // Custom build (hq-plus-cards): the owner's comment that asked, shown on the answer's card.
  const asked = ref.commentId
    ? [...comments, ...replies].find((comment) => comment.id === ref.commentId)?.body.trim() || null
    : null
  return { waiting, taskId, unread, inPlace, asked, settle }
}

/** Records each open ClickUp waiting's newest answer; returns how many were new. */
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
  const due = lastRead ? hqClickUpWaitingDueIds(open, lastRead, now) : null
  const watched = open.flatMap((waiting) => {
    const ref = waiting.direction === 'on-them' ? parseClickUpCommentRef(waiting.sourceRef) : null
    return ref && waiting.status === 'open' && (!due || due.has(waiting.id))
      ? [{ waiting, ref }]
      : []
  })
  if (watched.length === 0) {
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
    const id = commentIdOf(claim.link)
    if (id && !takenBy.has(id)) {
      takenBy.set(id, claim.waitingId)
    }
  }
  for (const taken of [...(deps.listTaken?.() ?? []), ...deps.listOpen()]) {
    const id = takenCommentId(taken)
    if (id && !takenBy.has(id)) {
      takenBy.set(id, taken.id)
    }
  }
  const reads: WaitingRead[] = []
  for (const { waiting, ref } of watched) {
    try {
      const read = await readWaiting(deps, waiting, ref, viewer, takenBy, parents, ownerCut)
      if (read) {
        reads.push(read)
      } else {
        lastRead?.set(waiting.id, now)
      }
    } catch (error) {
      // Why marked read: a gone thread would otherwise be read again on every pass.
      lastRead?.set(waiting.id, now)
      console.warn(`[hq-clickup-waiting] reading ${waiting.id} failed:`, error)
    }
  }
  const owner = allotShared(reads)
  // Why (Codex 02.12): what a waiting that closed meanwhile could not take goes to the next that sees it.
  const released = new Set<string>()
  let recorded = 0
  for (const read of reads) {
    const { waiting } = read
    const own = read.unread.filter(
      (comment) => owner.get(comment.id) === read || released.has(comment.id)
    )
    const settled = read.settle(own)
    // Why: what the owner's takeover cut here is still another waiting's to take.
    own.forEach((comment) => !settled.includes(comment) && released.add(comment.id))
    const unread = withinCap(settled)
    const answer = unread.at(-1)
    let answered = false
    if (answer) {
      // Why after (Codex 02.12): a waiting that closed meanwhile took nothing; another may take it.
      const authors = new Set(unread.map((comment) => comment.author?.id ?? ''))
      const oneAuthor = authors.size === 1
      const took = deps.recordReply(waiting.id, {
        text: replyText(unread, oneAuthor),
        author: answer.author?.username ?? null,
        ts: slackTsAt(answer.createdAt ?? Date.now()),
        link: `https://app.clickup.com/t/${read.taskId}?comment=${answer.id}`,
        // Why: the asking chat may get the answer by itself only when one known person said all of it.
        authorId: oneAuthor ? (answer.author?.id ?? null) : null,
        asked: read.asked?.slice(0, HQ_WAITING_REPLY_MAX) ?? null
      })
      if (took) {
        for (const comment of unread) {
          takenBy.set(comment.id, waiting.id)
          released.delete(comment.id)
        }
        recorded += 1
        answered = true
      } else {
        unread.forEach((comment) => released.add(comment.id))
      }
    }
    // Why not after an answer: the next answer to the same thread is read on the next pass.
    if (answered) {
      lastRead?.delete(waiting.id)
    } else {
      lastRead?.set(waiting.id, now)
    }
  }
  return recorded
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
  const timer = setInterval(() => void flight.runNow(), POLL_MS)
  timer.unref?.()
  flight.schedule()
  return () => {
    clearInterval(timer)
    flight.dispose()
  }
}
