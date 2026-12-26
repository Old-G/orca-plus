// Custom build (hq-organism, B1 29.11): a DONE row of a Lead's plan no longer holds its chat. X1 found the
// lock table full of finished rows (R1…T4) and their workers open for hours: the sweep's cleanup skips any
// chat on a plan row, so a DONE worker closed only by hand. Now a chat whose every row is DONE is freed,
// and the sweep closes it as soon as its turn is over (owner 29.11, «a»; History brings it back).
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { hqPlanRowDone, hqPlanRows, type HqPlanRow } from '../../shared/hq-plan-rows'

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
  const plans = new Map<string, HqPlanRow[]>()
  const isDone = (plan: string, row: string): boolean => {
    let rows = plans.get(plan)
    if (!rows) {
      rows = hqPlanRows(planText(plan) ?? '')
      plans.set(plan, rows)
    }
    // Why every: two tables of one plan may use the same id, and the open one still needs the chat.
    const own = rows.filter((r) => r.id === row)
    return own.length > 0 && own.every((r) => hqPlanRowDone(r.status))
  }
  const done = new Set<string>()
  const held = new Set<string>()
  for (const lock of locks) {
    const chat = liveSessionOf(lock.sessionId)
    if (isDone(lock.plan, lock.row)) {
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
  liveSessionOf: (sessionId: string) => string,
  /** Codex r2 08.12: an automatic send's read — a locked plan that cannot be read throws, so its worker is
   *  not taken for unfinished. */
  strict = false
): Promise<Set<string>> {
  const texts = new Map<string, string | null>()
  for (const plan of new Set(locks.map((lock) => lock.plan))) {
    const path = join(hqPath, 'runs', `${plan}.md`)
    texts.set(
      plan,
      SAFE_PLAN.test(plan)
        ? await (strict ? readFile(path, 'utf8') : readFile(path, 'utf8').catch(() => null))
        : null
    )
  }
  return hqDoneRowChats(locks, (plan) => texts.get(plan) ?? null, liveSessionOf)
}

/** The DONE chats from plan texts already read (hqReadPlanTexts, by file name) — one snapshot with the Lead
 *  lines (Codex 09.12). A chat holding a row of a plan missing from it counts as done too: no automatic send
 *  rests on an unread plan, and (Codex 09.12, stale locks) only that chat is held back, not every target. */
export function hqDoneRowChatsOf(
  locks: readonly HqHeldRow[],
  texts: ReadonlyMap<string, string>,
  liveSessionOf: (sessionId: string) => string
): Set<string> {
  const unread = locks
    .filter((lock) => SAFE_PLAN.test(lock.plan) && !texts.has(`${lock.plan}.md`))
    .map((lock) => liveSessionOf(lock.sessionId))
  const done = hqDoneRowChats(
    locks,
    (plan) => (SAFE_PLAN.test(plan) ? (texts.get(`${plan}.md`) ?? null) : null),
    liveSessionOf
  )
  for (const chat of unread) {
    done.add(chat)
  }
  return done
}

/** Custom build (hq-chain-parent, C5): the last bullet under «Ход» of a plan row's file. */
export function hqLastTurnLine(fileText: string): string | null {
  const after = fileText.split(/^## Ход\s*$/m)[1]
  if (after === undefined) {
    return null
  }
  const bullets = after
    .split(/^## /m)[0]
    .split('\n')
    .filter((line) => /^\s*[-*] \S/.test(line))
  const last = bullets
    .at(-1)
    ?.replace(/^\s*[-*]\s+/, '')
    .trim()
  return last ? last.slice(0, 300) : null
}

/**
 * What a DONE-row chat that sent its Lead no report leaves in its row file: «T6: <last Ход line>». Null when
 * the chat holds no row, or the plan is not a safe name.
 */
export async function hqReadDoneRowNote(
  hqPath: string,
  locks: readonly HqHeldRow[],
  liveSessionOf: (sessionId: string) => string,
  sessionId: string
): Promise<string | null> {
  const lock = locks.find(
    (held) => liveSessionOf(held.sessionId) === sessionId && SAFE_PLAN.test(held.plan)
  )
  if (!lock || !/^[A-Za-z0-9._-]{1,40}$/.test(lock.row)) {
    return null
  }
  const text = await readFile(join(hqPath, 'runs', lock.plan, `${lock.row}.md`), 'utf8').catch(
    () => null
  )
  const line = text ? hqLastTurnLine(text) : null
  return line ? `${lock.row}: ${line}` : lock.row
}
