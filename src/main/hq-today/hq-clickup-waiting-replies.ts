// Read ClickUp questions in their verified task, conversation or thread.
import { hqReaderInterval } from './hq-reader-interval'
import type { ClickUpComment } from '../../shared/clickup-types'
import {
  clickUpQuestionRef,
  clickUpReadPlan,
  clickUpWaitingUrl,
  parseClickUpWaitingRef
} from '../../shared/hq-clickup-waiting-source'
import type { clickUpChecks } from '../orca-plus/pulse/pulse-clickup-checks'
import type { getClickUpChat } from '../clickup/clickup-waiting'
import { chatAnswers } from './hq-clickup-waiting-chat'
import type { PulseWaiting, PulseWaitingReply } from '../../shared/pulse-types'
import { ClickUpQuestionUnavailable, readAnswers } from './hq-clickup-waiting-task'
import { createDebouncedSingleFlight } from '../orca-plus/debounced-single-flight'
import { hqClickUpWaitingDueIds } from './hq-clickup-waiting-cadence'
import { recordContested, type AnswerRead } from './hq-clickup-waiting-contest'
import { claudeBackgroundAllows } from '../claude-limit-guard/claude-background-gate'
export { isNewAskOnTask } from './hq-clickup-waiting-task'

// Why: ClickUp has no push for comments here; three minutes keeps two calls per question cheap.
const POLL_MS = 3 * 60_000
const FIRST_POLL_MS = 30_000

export type HqClickUpWaitingDeps = {
  listOpen: () => PulseWaiting[]
  /** The task's own id for a custom id such as DEV-123. */
  taskId: (taskRef: string, workspaceId?: string) => Promise<string | null>
  listComments: (
    taskId: string,
    after: number,
    roots: readonly string[]
  ) => Promise<ClickUpComment[]>
  listReplies: (commentId: string) => Promise<ClickUpComment[]>
  /** The owner — the account ClickUp is connected with. */
  viewer: () => Promise<{ id: string; username: string; workspaceId?: string }>
  chat?: typeof getClickUpChat
  recipientName?: (personId: string) => string | null
  checks?: () => ReturnType<typeof clickUpChecks>
  startedAt?: number
  accountCurrent?: (viewer: { id: string; workspaceId?: string }) => boolean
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
  const ref = parseClickUpWaitingRef(link)
  return !ref ? null : 'channelId' in ref ? ref.messageId : ref.commentId
}

/** Codex 16.12: every comment one reply carries — the linked newest plus the older ones in `also=`,
 *  so a claim on each survives a restart through the reply's link. */
function commentIdsOf(link: string | null): string[] {
  const newest = commentIdOf(link)
  const also = newest && link ? (/[?&]also=([a-zA-Z0-9_,-]+)/.exec(link)?.[1] ?? '') : ''
  return [...(newest ? [newest] : []), ...also.split(',').filter(Boolean)]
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
    const raw = clickUpQuestionRef(waiting)
    const ref = parseClickUpWaitingRef(raw)
    if (!ref || waiting.direction !== 'on-them' || waiting.status !== 'open') {
      return []
    }
    const recipient = waiting.personId ? deps.clickUpUserId(waiting.personId) : null
    const plan = clickUpReadPlan(ref, recipient)
    return !plan.reason ? [{ waiting, ref, raw, recipient, scope: plan.scope }] : []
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
  const checks = deps.checks?.()
  const viewer = await deps.viewer().catch(() => null)
  if (!viewer) {
    for (const { waiting } of asking) {
      checks?.record(waiting.id, now, 'ClickUp account unavailable')
    }
    return 0
  }
  const account = JSON.stringify([viewer.workspaceId, viewer.id])
  const allowed = asking.flatMap((item) => {
    const { ref, waiting, raw } = item
    const prior = checks?.previous(waiting.id)
    if (
      (ref.workspaceId && ref.workspaceId !== viewer.workspaceId) ||
      (prior?.account && prior.account !== account)
    ) {
      checks?.record(waiting.id, now, 'Different ClickUp account or workspace')
      return []
    }
    const legacy = 'taskRef' in ref && raw?.startsWith('clickup:')
    const startedAt = deps.startedAt ?? 0
    const baseline =
      prior?.since ?? (waiting.createdAt < startedAt ? (legacy ? waiting.createdAt : startedAt) : 0)
    return [{ ...item, baseline }]
  })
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
  for (const taken of [...(deps.listTaken?.() ?? []), ...open]) {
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
  for (const { ref } of allowed) {
    if ('taskRef' in ref && !taskIds.has(ref.taskRef)) {
      if (deps.accountCurrent && !deps.accountCurrent(viewer)) {
        break
      }
      taskIds.set(ref.taskRef, await deps.taskId(ref.taskRef, viewer.workspaceId).catch(() => null))
    }
  }
  const source = deps
  const assertCurrent = () => {
    if (source.accountCurrent && !source.accountCurrent(viewer)) {
      throw new Error('ClickUp account changed')
    }
  }
  deps = {
    ...source,
    listComments: (taskId) =>
      once(comments, taskId, () => {
        assertCurrent()
        const group = allowed.filter(
          ({ ref }) => 'taskRef' in ref && taskIds.get(ref.taskRef) === taskId
        )
        const after = Math.min(
          ...group.map(({ waiting }) =>
            Math.max(waiting.createdAt, Number(waiting.replyTs ?? 0) * 1000)
          )
        )
        const roots = group.flatMap(({ ref }) =>
          'taskRef' in ref && ref.commentId ? [ref.parentId ?? ref.commentId] : []
        )
        return source.listComments(taskId, after, roots)
      }),
    listReplies: (commentId) =>
      once(replies, commentId, () => {
        assertCurrent()
        return source.listReplies(commentId)
      })
  }
  const due = lastRead
    ? hqClickUpWaitingDueIds(
        allowed.map(({ waiting }) => waiting),
        lastRead,
        now,
        (ref) => taskIds.get(ref) ?? null
      )
    : null
  const reads: AnswerRead[] = []
  for (const { waiting, ref, raw, recipient, baseline, scope } of allowed) {
    if (due && !due.has(waiting.id)) {
      continue
    }
    try {
      let read: AnswerRead
      let questionLink = clickUpWaitingUrl(raw, viewer.workspaceId ?? null)
      let checked = scope
      if ('channelId' in ref) {
        if (!deps.chat || !viewer.workspaceId || !recipient) {
          checks?.record(waiting.id, now, 'ClickUp Chat reader unavailable')
          continue
        }
        const identity = { id: viewer.id, workspaceId: viewer.workspaceId, recipient }
        const chat = await deps.chat(ref, identity, waiting.createdAt)
        const name = waiting.personId ? (deps.recipientName?.(waiting.personId) ?? null) : null
        read = chatAnswers(
          waiting,
          ref,
          identity,
          recipient,
          name,
          chat,
          baseline,
          !!deps.mechanical?.()
        )
        checked =
          !chat.direct || chat.question?.parentId
            ? 'Chat thread'
            : ref.messageId
              ? 'Direct messages and question thread'
              : 'Direct messages'
      } else {
        const taskId = taskIds.get(ref.taskRef)
        if (!taskId) {
          checks?.record(waiting.id, now, 'Task unavailable in this workspace')
          continue
        }
        read = await readAnswers(
          deps,
          waiting,
          ref,
          taskId,
          viewer,
          parents,
          ownerCut,
          takenBy,
          baseline
        )
        if (read.parentId && ref.commentId && read.parentId !== ref.commentId) {
          questionLink = `https://app.clickup.com/t/${taskId}?comment=${read.parentId}&threadedComment=${ref.commentId}`
        }
      }
      if (deps.accountCurrent && !deps.accountCurrent(viewer)) {
        checks?.record(waiting.id, now, 'ClickUp account changed')
        continue
      }
      checks?.record(waiting.id, now, { account, since: baseline, questionLink, scope: checked })
      reads.push(read)
    } catch (error) {
      checks?.record(
        waiting.id,
        now,
        error instanceof ClickUpQuestionUnavailable
          ? 'Original comment not verified on this task'
          : 'channelId' in ref
            ? 'Could not verify the chat or its replies'
            : 'Could not read the task or its thread'
      )
    }
  }
  // Why all of them as one reply (Codex 16.12): a slow pass can find an answer and its correction;
  // taking only the newest lost the older, and taking one per pass left the next to a poll the waiting
  // may not stay open for. Together, in order, the chat reads both.
  // Why a contest first (T5, Codex 16.12): where waitings share a task, each comment is given to one of
  // them before any batch is recorded; a waiting that closed meanwhile takes nothing, and the comments
  // it was given go to the others in the next round.
  if (deps.accountCurrent && !deps.accountCurrent(viewer)) {
    for (const { waiting } of reads) {
      checks?.record(waiting.id, now, 'ClickUp account changed')
    }
    return 0
  }
  const answered = recordContested(reads, takenBy, deps.recordReply)
  for (const { waiting } of allowed) {
    if (due && !due.has(waiting.id)) {
      continue
    }
    // Why not after an answer: the next answer to the same thread is read on the next pass.
    if (answered.has(waiting.id)) {
      lastRead?.delete(waiting.id)
    } else {
      lastRead?.set(waiting.id, now)
    }
  }
  return answered.size
}

// Why: not on every pulse change — those are frequent, and each pass costs ClickUp calls.
export function startHqClickUpWaitingReplies(deps: HqClickUpWaitingDeps): () => void {
  deps = { ...deps, startedAt: deps.startedAt ?? Date.now() }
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
