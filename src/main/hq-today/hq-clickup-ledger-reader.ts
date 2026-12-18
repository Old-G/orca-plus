// Custom build (hq-clickup-ledger, owner 03.11, plan stage 20.4): ClickUp comments straight into the
// request ledger, as Slack's are — every comment and thread reply on the owner's tasks and on the tasks
// ClickUp mails him about (he is tagged, watching or the author), both ways. Whose move: a tag is his
// move on any task; a question without a tag only on a task he is assigned to or wrote (С4), never on
// someone else's (С5). A comment linking a commit, MR or branch of one of his projects names that
// project (С6). It only proposes: cards and the owner's buttons stay as they are.
import { clickUpCardAccount } from './hq-router-scope'
import type { ClickUpComment, ClickUpTask, ClickUpTaskSummary } from '../../shared/clickup-types'
import { clickUpCommentForOwner, clickUpTaggedNames } from '../../shared/hq-reply-addressee'
import type { HqLedgerResult, HqLedgerSignal } from '../../shared/hq-ledger'
import { ORCA_FOOTER, clickUpCommentsOldestFirst } from './hq-clickup-requests'

/** The `reader` of the ledger messages this reader writes. */
export const HQ_CLICKUP_LEDGER_READER = 'clickup-api'

const TITLE_MAX = 100
const TEXT_MAX = 2_000
/** Why three days: the plan's live check reads that far back, and a slow thread is still one talk. */
const FIRST_LOOK_MS = 3 * 24 * 60 * 60_000
/** Why: ClickUp's `date_updated` and a comment's own time can trail a pass by a minute or two. */
const OVERLAP_MS = 10 * 60_000
/** Why: a long absence is read over several passes, not in one that holds the API for minutes. */
const TASKS_PER_PASS = 30
/** Why: a task that fails to read this many passes in a row is gone or closed to us, not a blip. */
const TRIES_PER_TASK = 3
const WATCHED_KEEP_MS = 3 * 24 * 60 * 60_000

/** Tasks ClickUp mailed the owner about, by id or custom id, with when — the mail intake notes them. */
const watched = new Map<string, number>()
const watchers = new Set<(task: string) => void>()
export function onClickUpTaskMail(fn: (task: string) => void) {
  watchers.add(fn)
  return () => {
    watchers.delete(fn)
  }
}

export function noteHqClickUpWatchedTask(ref: string, at: number): void {
  if (at <= (watched.get(ref) ?? 0)) {
    return
  }
  watched.set(ref, at)
  if (Date.now() - at <= 60 * 60_000) {
    for (const notify of watchers) {
      notify(ref)
    }
  }
}

/** Why an hour: ClickUp's mail can come after the reader's pass over that comment's time. */
const WATCHED_BEFORE_MS = 60 * 60_000

/** Where a mailed task's comments are read from: an hour before its newest mail. */
export function hqClickUpWatchedSince(ref: string): number | null {
  const at = watched.get(ref)
  return at === undefined ? null : at - WATCHED_BEFORE_MS
}

export function hqClickUpWatchedTasks(now: number): string[] {
  for (const [ref, at] of watched) {
    if (at < now - WATCHED_KEEP_MS) {
      watched.delete(ref)
    }
  }
  return [...watched.keys()]
}

export type HqClickUpLedgerDeps = {
  /** Tasks assigned to the owner, most recently updated first. */
  listMyTasks: () => Promise<ClickUpTaskSummary[]>
  /** Tasks known from ClickUp's mail: tagged, watching, his own. */
  watchedTasks: () => string[]
  /** Owner 10.12: a mailed task's comments are read from shortly before its mail, not only from the
   *  last pass — the mail can land after the pass that read past the comment. */
  watchedSince?: (ref: string) => number | null
  getTask: (ref: string) => Promise<ClickUpTask | null>
  listComments: (taskId: string) => Promise<ClickUpComment[]>
  listReplies: (commentId: string) => Promise<ClickUpComment[]>
  viewer: () => Promise<{ id: string; username: string; workspaceId?: string }>
  /** The HQ project of a ClickUp list, from the owner's mapping. */
  projectForList: (listId: string | null) => string | null
  /** ClickUp accounts that write for the owner — the agents' account (HQ config
   *  `clickup_ignore_authors`): their comments are his side, not people asking him. */
  ownAccounts: () => Promise<ReadonlySet<string>>
  /** The HQ project a link names (a repo path segment), for commits, MRs and branches. */
  projectOfLinks: (links: readonly string[]) => Promise<string | null>
  ingest: (
    signal: HqLedgerSignal,
    parentText?: string,
    sourceAccount?: string
  ) => HqLedgerResult | Promise<HqLedgerResult>
  now: () => number
}

export type HqClickUpLedgerState = {
  lastLookAt: number | null
  /** Custom build (hq-clickup-ledger, Codex 03.11): a window too big for one pass — when it began,
   *  and the tasks already read in it, so the next pass goes on from the rest. */
  windowAt?: number
  read?: string[]
  /** Custom build (Codex 03.11): the tasks whose read failed in this window, with how many times. */
  tries?: Record<string, number>
  deferred?: Map<string, number>
}

const URL = /https?:\/\/[^\s<>()"']+/g
/** A Slack thread mirrored into the task by a sync bot — the Slack reader has those lines already. */
const SLACK_MIRROR = /^\s*\[Slack Sync\]/

/** A link to code: a commit, an MR or PR, a branch or tree on GitLab or GitHub. */
const CODE_LINK = /\/(?:-\/)?(?:commit|merge_requests|pull|tree|compare)\//

function oneLine(text: string, max: number): string {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > max ? `${line.slice(0, max - 1)}…` : line || '(no text)'
}

/** Whose move one comment is, by the plan's rules С4–С5. */
export function hqClickUpCommentForOwner(
  body: string,
  task: Pick<ClickUpTask, 'assignees' | 'creator'>,
  owner: { id: string; username: string }
): boolean {
  if (!clickUpCommentForOwner(body, owner.username)) {
    return false
  }
  if (clickUpTaggedNames(body).length) {
    return true
  }
  const his = task.assignees.some((user) => user.id === owner.id) || task.creator?.id === owner.id
  return his && body.includes('?')
}

/** The links to code a comment carries: commits, MRs and PRs, branches. */
export function hqClickUpCodeLinks(body: string): string[] {
  return (body.match(URL) ?? [])
    .map((link) => link.replace(/[.,;:!?]+$/, ''))
    .filter((link) => CODE_LINK.test(link))
}

/** The ledger signal of one comment; null for Orca+'s own footer lines (the sent reader has them) and
 *  Slack mirrors. The agents' account writes for the owner, so its comments are his.
 *  `project`: the one its code links name, else its list's. */
export function hqLedgerSignalOfClickUp(
  task: ClickUpTask,
  comment: ClickUpComment,
  owner: { id: string; username: string },
  project: string | null,
  ownAccounts: ReadonlySet<string> = new Set()
): HqLedgerSignal | null {
  if (
    !comment.author ||
    !comment.body.trim() ||
    ORCA_FOOTER.test(comment.body) ||
    SLACK_MIRROR.test(comment.body)
  ) {
    return null
  }
  const fromOwner = comment.author.id === owner.id || ownAccounts.has(comment.author.id)
  const at = comment.createdAt ?? 0
  return {
    key: `clickup:${task.customId ?? task.id}`,
    ts: `comment:${comment.id}`,
    at,
    author: comment.author.username,
    authorId: comment.author.id,
    fromOwner,
    text: comment.body.slice(0, TEXT_MAX),
    link: `${task.url}?comment=${comment.id}`,
    reader: HQ_CLICKUP_LEDGER_READER,
    forOwner: !fromOwner && hqClickUpCommentForOwner(comment.body, task, owner),
    project,
    title: oneLine(`${task.customId ?? task.title}: ${task.title}`, TITLE_MAX)
  }
}

/** One pass: the tasks touched since the last one, their comments and replies since then, oldest
 *  first. Returns the next state and how many messages were new to the ledger. */
export async function runHqClickUpLedgerReader(
  deps: HqClickUpLedgerDeps,
  state: HqClickUpLedgerState,
  /** Per task: its `updatedAt` and mail time when its comments were last read in full. */
  talked = new Map<string, string>()
): Promise<{ state: HqClickUpLedgerState; added: number }> {
  const now = deps.now()
  const since = (state.lastLookAt ?? now - FIRST_LOOK_MS) - OVERLAP_MS
  const [owner, mine, ownAccounts] = await Promise.all([
    deps.viewer(),
    deps.listMyTasks(),
    deps.ownAccounts()
  ])
  const deferred = new Map(state.deferred)
  const refs = new Set<string>([
    ...mine
      .filter((task) => deferred.has(task.id) || (task.updatedAt ?? 0) >= since)
      .map((task) => task.id),
    ...deps.watchedTasks()
  ])
  for (const ref of deferred.keys()) {
    if (!refs.has(ref)) {
      deferred.delete(ref)
    }
  }
  const read = new Set(state.read ?? [])
  // Why only the refs still here: a failed task no longer in view must not hold the window open.
  const tries = Object.fromEntries(
    Object.entries(state.tries ?? {}).filter(([ref]) => refs.has(ref))
  )
  const todo = [...refs]
    .filter((ref) => !read.has(ref))
    .sort((a, b) => (tries[a] ?? 0) - (tries[b] ?? 0))
  const retry = (ref: string) => {
    read.delete(ref)
    const count = (state.tries?.[ref] ?? 0) + 1
    if (count < TRIES_PER_TASK) {
      tries[ref] = count
    } else {
      // A failing task releases this window but retains its own unread range.
      read.add(ref)
      delete tries[ref]
      deferred.set(ref, Math.min(since, deferred.get(ref) ?? since))
    }
  }
  let added = 0
  // Why (pulse-main-stalls, 15.12): a task ClickUp mailed about stays in view for three days, and its
  // comments and replies were read again every five minutes (~400 ClickUp calls an hour). A comment
  // moves the task's `updatedAt` (the check below already leans on it), so while that and its mail
  // time are what the last full read saw, only the task itself is read.
  const talkKey = (task: ClickUpTask, mailSince: number | null): string | null =>
    task.updatedAt ? `${task.updatedAt}|${mailSince ?? ''}` : null
  for (const ref of todo.slice(0, TASKS_PER_PASS)) {
    // Why once (Codex 15.12): a mail landing mid-read must not be cached as seen when `from` was
    // chosen without it.
    const mailSince = deps.watchedSince?.(ref) ?? null
    let talk: Awaited<ReturnType<typeof readClickUpTaskTalk>>
    try {
      talk = await readClickUpTaskTalk(deps, ref, (task) => {
        const key = talkKey(task, mailSince)
        return key !== null && talked.get(ref) === key
      })
    } catch {
      // Why (Codex 03.11): a failed read left unread keeps the window open, so its comments are read
      // on a later pass instead of slipping behind the cursor.
      retry(ref)
      continue
    }
    read.add(ref)
    delete tries[ref]
    const { task, all } = talk
    const from = Math.min(since, mailSince ?? since, deferred.get(ref) ?? since)
    if (!task && deferred.has(ref)) {
      continue
    }
    deferred.delete(ref)
    if (!task || talk.known || (task.updatedAt ?? now) < from) {
      continue
    }
    const fresh = clickUpCommentsOldestFirst(all).filter(
      (comment) => (comment.createdAt ?? 0) >= from
    )
    const sourceAccount =
      task.workspaceId && task.workspaceId !== owner.workspaceId
        ? undefined
        : clickUpCardAccount(owner)
    const forList = deps.projectForList(task.listId)
    let complete = true
    for (const comment of fresh) {
      // Why С6 first: a commit or MR link says which repo the talk is about better than the list.
      const links = hqClickUpCodeLinks(comment.body)
      const project =
        (links.length > 0 ? await deps.projectOfLinks(links).catch(() => null) : null) ?? forList
      const signal = hqLedgerSignalOfClickUp(task, comment, owner, project, ownAccounts)
      if (signal) {
        try {
          if ((await deps.ingest(signal, talk.parents?.get(comment.id), sourceAccount)).added) {
            added++
          }
        } catch {
          complete = false
        }
      }
    }
    if (!complete) {
      deferred.set(ref, from)
      retry(ref)
      continue
    }
    const key = talkKey(task, mailSince)
    if (key !== null) {
      talked.set(ref, key)
    }
  }
  for (const ref of talked.keys()) {
    if (!refs.has(ref)) {
      talked.delete(ref)
    }
  }
  // Why: tasks left past the cap are read on the next pass from the same point, the ones read skipped;
  // once all are read the window closes where it began, so nothing said meanwhile is missed.
  const windowAt = state.windowAt ?? now
  const failed = Object.keys(tries).length > 0
  const pending = deferred.size ? { deferred } : {}
  if (todo.length <= TASKS_PER_PASS && !failed) {
    return { state: { lastLookAt: windowAt, ...pending }, added }
  }
  return {
    state: {
      lastLookAt: state.lastLookAt ?? now - FIRST_LOOK_MS,
      windowAt,
      ...pending,
      read: [...read],
      ...(failed ? { tries } : {})
    },
    added
  }
}

/** One task and every comment and reply on it; throws when any part of it failed to read. A task
 *  `known` says is unchanged since its last full read comes back without its comments. */
async function readClickUpTaskTalk(
  deps: HqClickUpLedgerDeps,
  ref: string,
  known: (task: ClickUpTask) => boolean
): Promise<{
  task: ClickUpTask | null
  all: ClickUpComment[]
  known?: boolean
  parents?: Map<string, string>
}> {
  const task = await deps.getTask(ref)
  if (!task) {
    return { task, all: [] }
  }
  if (known(task)) {
    return { task, all: [], known: true }
  }
  const all: ClickUpComment[] = []
  const parents = new Map<string, string>()
  for (const comment of clickUpCommentsOldestFirst(await deps.listComments(task.id))) {
    all.push(comment)
    if ((comment.replyCount ?? 0) > 0) {
      for (const reply of await deps.listReplies(comment.id)) {
        if (comment.createdAt && reply.createdAt && comment.createdAt <= reply.createdAt) {
          parents.set(reply.id, comment.body.slice(0, 800))
        }
        all.push(reply)
      }
    }
  }
  return { task, all, parents }
}
