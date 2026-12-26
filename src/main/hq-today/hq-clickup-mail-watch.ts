// Custom build (router cards diag, owner 10.12): the mechanical feed's ClickUp mail watch. The ClickUp
// reader finds tasks the owner is tagged on but not assigned to only through ClickUp's mail, and in the
// full feed the mail intake notes them; the mechanical feed stops the intake (it makes model cards), so a
// tag on someone else's task never reached a card. This pass reads ClickUp's notification mail only to
// note those tasks for the reader — no cards, no model, no files.
import { hqReaderInterval } from './hq-reader-interval'
import { hqReaderPass, hqReadRetry, type HqReaderHealth } from './hq-reader-outage'
import { hqMailEvent, type HqMail } from '../../shared/hq-mail-events'
import { claudeBackgroundAllows } from '../claude-limit-guard/claude-background-gate'

import { clickUpConnectionRevision } from '../clickup/clickup-client'

const WATCHED_KEEP_MS = 3 * 24 * 60 * 60_000

/** Tasks ClickUp mailed the owner about, by id or custom id, with when — the mail intake notes them. */
const watched = new Map<string, number>()
let watchedRevision = -1
function currentWatch() {
  const revision = clickUpConnectionRevision()
  if (watchedRevision !== revision) {
    watched.clear()
    watchedRevision = revision
  }
  return watched
}
const watchers = new Set<(task: string) => void>()
export function onClickUpTaskMail(fn: (task: string) => void) {
  watchers.add(fn)
  return () => {
    watchers.delete(fn)
  }
}

export function noteHqClickUpWatchedTask(ref: string, at: number): void {
  if (at <= (currentWatch().get(ref) ?? 0)) {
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
  const at = currentWatch().get(ref)
  return at === undefined ? null : at - WATCHED_BEFORE_MS
}

export function hqClickUpWatchedTasks(now: number): string[] {
  for (const [ref, at] of currentWatch()) {
    if (at < now - WATCHED_KEEP_MS) {
      watched.delete(ref)
    }
  }
  return [...watched.keys()]
}

/** Why a day: the reader keeps a mailed task three days; a restart should still see today's tags. */
const FIRST_LOOK_MS = 24 * 60 * 60_000
/** Why: Gmail's `after:` is coarse and a mail can be indexed late; seen ids stop repeats. */
const OVERLAP_MS = 30 * 60_000
const SEEN_MAX = 1000

/** ClickUp mail since `since` (ms). Why the bare domain: Gmail's `from:` matches part of the address, so
 *  it also takes the per-task senders (`<id>@tasks.clickup.com`) that a fixed address list misses. */
export function hqClickUpMailQuery(since: number): string {
  return `after:${Math.floor(since / 1000)} from:clickup.com`
}

export type HqClickUpMailWatchState = { lastCheckAt: number | null; seen: string[] }

export type HqClickUpMailWatchDeps = {
  listMailIds: (query: string, max: number) => Promise<string[]>
  getMail: (id: string) => Promise<HqMail | null>
  /** The ClickUp reader's watch list (noteHqClickUpWatchedTask). */
  note: (taskRef: string, at: number) => void
  /** One router-log decision per mail that named a task. */
  log?: (taskRef: string, decision: string) => void
  now: () => number
}

/** One pass: every ClickUp mail since the last look names its task to the reader. */
export async function watchHqClickUpMail(
  deps: HqClickUpMailWatchDeps,
  state: HqClickUpMailWatchState
): Promise<HqClickUpMailWatchState> {
  const now = deps.now()
  const since = state.lastCheckAt === null ? now - FIRST_LOOK_MS : state.lastCheckAt - OVERLAP_MS
  const seen = new Set(state.seen)
  const ids = (await deps.listMailIds(hqClickUpMailQuery(since), SEEN_MAX)).filter(
    (id) => !seen.has(id)
  )
  for (const id of ids.toReversed()) {
    const mail = await deps.getMail(id)
    seen.add(id)
    const event = mail ? hqMailEvent(mail) : null
    if (!mail || !event || event.kind === 'mr-merged') {
      continue
    }
    deps.note(event.taskRef, mail.receivedAt)
    const what = event.kind === 'clickup-comment' ? 'comment' : event.action
    deps.log?.(event.taskRef, `watch: ClickUp mailed (${what})`)
  }
  return { lastCheckAt: now, seen: [...seen].slice(-SEEN_MAX) }
}

export const HQ_CLICKUP_MAIL_POLL_MS = 2 * 60_000

/** Looks every two minutes while `enabled`; a new mailbox (`generation`) starts from a fresh look. */
export function startHqClickUpMailWatch(
  deps: HqClickUpMailWatchDeps & {
    enabled: () => boolean
    generation: () => string | number
    health: HqReaderHealth
  }
): () => void {
  let state: HqClickUpMailWatchState = { lastCheckAt: null, seen: [] }
  let generation = deps.generation()
  let running = false
  let stopped = false
  const look = (): void => {
    if (running || !deps.enabled() || !claudeBackgroundAllows('ClickUp mail watch')) {
      return
    }
    if (deps.generation() !== generation) {
      generation = deps.generation()
      state = { lastCheckAt: null, seen: [] }
    }
    const started = generation
    running = true
    const live = (): boolean => deps.generation() === started && !stopped
    const retry = hqReadRetry(live)
    void hqReaderPass(
      deps.health,
      async () => {
        const next = await watchHqClickUpMail(
          {
            ...deps,
            listMailIds: retry(deps.listMailIds),
            getMail: retry(deps.getMail),
            note: (ref, at) => {
              if (deps.generation() === started) {
                deps.note(ref, at)
              }
            }
          },
          state
        )
        if (deps.generation() === started) {
          state = next
        }
      },
      () => !live()
    ).finally(() => {
      running = false
    })
  }
  const first = setTimeout(look, 45_000)
  const stopInterval = hqReaderInterval(look, HQ_CLICKUP_MAIL_POLL_MS)
  return () => {
    stopped = true
    clearTimeout(first)
    stopInterval()
  }
}
