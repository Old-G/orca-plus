// Custom build (hq-organism, B1 29.11): a DONE row of a Lead's plan no longer holds its chat. X1 found the
// lock table full of finished rows (R1…T4) and their workers open for hours: the sweep's cleanup skips any
// chat on a plan row, so a DONE worker closed only by hand. Now a chat whose every row is DONE is freed,
// and the sweep closes it once it has been quiet 10 minutes (owner 29.11, «a»; History brings it back).
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { hqPlanRowDone, hqPlanRows } from '../../shared/hq-plan-rows'

export type HqHeldRow = { plan: string; row: string; sessionId: string }

// Same shape hq-task-lock keeps a plan name in; anything else is never turned into a path.
const SAFE_PLAN = /^[0-9]{4}-[0-9]{2}-[0-9]{2}-[A-Za-z0-9._-]{1,120}$/

/**
 * The live chats whose every held row is DONE in its plan. A row the plan no longer lists, or a plan that
 * cannot be read, still holds its chat — only a status the Lead wrote frees it.
 */
export function hqDoneRowChats(
  locks: readonly HqHeldRow[],
  planText: (plan: string) => string | null,
  liveSessionOf: (sessionId: string) => string
): Set<string> {
  const statuses = new Map<string, Map<string, string> | null>()
  const statusOf = (plan: string, row: string): string | null => {
    if (!statuses.has(plan)) {
      const text = planText(plan)
      statuses.set(
        plan,
        text === null ? null : new Map(hqPlanRows(text).map((r) => [r.id, r.status]))
      )
    }
    return statuses.get(plan)?.get(row) ?? null
  }
  const done = new Set<string>()
  const held = new Set<string>()
  for (const lock of locks) {
    const chat = liveSessionOf(lock.sessionId)
    const status = statusOf(lock.plan, lock.row)
    if (status !== null && hqPlanRowDone(status)) {
      done.add(chat)
    } else {
      held.add(chat)
    }
  }
  for (const chat of held) {
    done.delete(chat)
  }
  return done
}

/** Reads the plans the locks name from `<hq>/runs`, then frees the chats of DONE rows. */
export async function hqReadDoneRowChats(
  hqPath: string,
  locks: readonly HqHeldRow[],
  liveSessionOf: (sessionId: string) => string
): Promise<Set<string>> {
  const texts = new Map<string, string | null>()
  for (const plan of new Set(locks.map((lock) => lock.plan))) {
    texts.set(
      plan,
      SAFE_PLAN.test(plan)
        ? await readFile(join(hqPath, 'runs', `${plan}.md`), 'utf8').catch(() => null)
        : null
    )
  }
  return hqDoneRowChats(locks, (plan) => texts.get(plan) ?? null, liveSessionOf)
}
