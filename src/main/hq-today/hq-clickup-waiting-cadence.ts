// Custom build (clickup-waiting-cadence, 15.12): how often the ClickUp answer reader reads each open
// question. Every question was read every three minutes — a task's comments and the asking comment's
// replies each, about 200 ClickUp calls an hour — though most questions are days old. A question asked or
// answered within the hour is still read every pass; an older one every few passes. Questions on one
// task are read together, so the task's comments are listed once for all of them.
import { clickUpQuestionRef, parseClickUpWaitingRef } from '../../shared/hq-clickup-waiting-source'
import type { PulseWaiting } from '../../shared/pulse-types'

const HOUR_MS = 60 * 60_000
const DAY_MS = 24 * HOUR_MS
/** Why: the poll fires every few minutes, so «a cadence since» may land a few seconds short. */
const TICK_SLACK_MS = 10_000

const SOON_EVERY_MS = 9 * 60_000
const OLD_EVERY_MS = 30 * 60_000

/** How long after its last read a question is read again; 0 = on every pass. */
export function hqClickUpWaitingReadEveryMs(waiting: PulseWaiting, now: number): number {
  const age = now - Math.max(waiting.createdAt, waiting.repliedAt ?? 0)
  if (age <= HOUR_MS) {
    return 0
  }
  return age <= DAY_MS ? SOON_EVERY_MS : OLD_EVERY_MS
}

/** The ids of the open questions this pass reads: each one due by its cadence, with every question on
 *  the same task as a due one. `resolve`: the task's own id for a question's task ref, when known —
 *  T5 (Codex 16.12): DEV-123 and the internal id name one task, and its questions contest its comments
 *  together, so they are read in one pass. */
export function hqClickUpWaitingDueIds(
  open: readonly PulseWaiting[],
  lastRead: ReadonlyMap<string, number>,
  now: number,
  resolve: (taskRef: string) => string | null = () => null
): Set<string> {
  const dueTasks = new Set<string>()
  // Why only these: the reader skips any other open waiting, so it would never be marked read.
  const taskOf = (waiting: PulseWaiting): string | null => {
    const ref =
      waiting.direction === 'on-them' && waiting.status === 'open'
        ? parseClickUpWaitingRef(clickUpQuestionRef(waiting))
        : null
    if (!ref) {
      return null
    }
    return 'channelId' in ref ? `chat:${ref.channelId}` : (resolve(ref.taskRef) ?? ref.taskRef)
  }
  for (const waiting of open) {
    const read = lastRead.get(waiting.id)
    const task = taskOf(waiting)
    if (
      task &&
      (read === undefined ||
        now - read + TICK_SLACK_MS >= hqClickUpWaitingReadEveryMs(waiting, now))
    ) {
      dueTasks.add(task)
    }
  }
  return new Set(
    open.filter((waiting) => dueTasks.has(taskOf(waiting) ?? '')).map((waiting) => waiting.id)
  )
}
