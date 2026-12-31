// Custom build (hq-reassign-close, T4 29.11): a whole team's `orca hq reassign` closes the old Lead's tab
// by itself — the owner pressed the cross every time. The chat stays in History (journal, search,
// `--revive`); a Lead still mid-turn (often the one running the command) closes once its turn ends.
import type { HqLeadReassignOldLeadTab } from '../../shared/hq-chat-links'
import type { HqLiveSession } from '../../shared/hq-sessions'
import { hqReassignIsOpen as isOpen } from './hq-lead-reassign-quiet'

/** How often an old Lead still in use is looked at again, and for how long. After that only the sweep closes it,
 *  if its plan names another Lead. */
export const HQ_REASSIGN_CLOSE_POLL_MS = 15_000
const HQ_REASSIGN_CLOSE_WATCH_MS = 10 * 60_000

export type HqOldLeadCloseDeps = {
  live: () => Promise<HqLiveSession[]>
  /** False when the chat stayed open: something waits in it, its turn runs, or its tab could not be closed. */
  closeChat: (sessionId: string, worktreeId: string | null) => Promise<boolean>
  /** False once the old Lead was given chats again: its tab stays. */
  retired: () => boolean
  /** Custom build (hq-close-keeps-messages, T2c 22.12): what keeps it open — so many messages, 0 for its turn or
   *  its subagents, null when it could not be read; no answer when nothing does. */
  hold?: (sessionId: string) => Promise<{ waiting: number | null } | null>
  wait: (ms: number) => Promise<void>
  now: () => number
  log: (message: string) => void
}

/**
 * Closes the old Lead's tab now when nothing holds it. A message waiting in it leaves it open; for its turn or
 * its subagents a quiet watch starts that closes it once they end. Returns what happened right away; `done`
 * settles when the watch is over (tests await it).
 */
export async function closeHqOldLeadTab(
  deps: HqOldLeadCloseDeps,
  old: HqLiveSession
): Promise<{ tab: HqLeadReassignOldLeadTab; waiting?: number; done: Promise<void> }> {
  /** undefined: not among the open chats; null: the chats could not be read. */
  const read = async (): Promise<HqLiveSession | undefined | null> => {
    const chats = await deps.live().catch(() => null)
    return chats && chats.find((session) => session.sessionId === old.sessionId)
  }
  const close = (session: HqLiveSession): Promise<boolean> =>
    deps.closeChat(session.sessionId, session.worktreeId).catch((error: unknown) => {
      deps.log(`reassign: the old Lead ${session.sessionId} did not close: ${String(error)}`)
      return false
    })
  const staysOpen = (waiting?: number | null): void =>
    deps.log(
      `reassign: the old Lead ${old.sessionId} stays open${waiting ? `: ${waiting} unsent message(s) in it` : ''}; pass on what waits in it before closing its tab by hand`
    )
  // Why re-read: the reassign awaited moves, plan rewrites and notices; a turn may have started since.
  const fresh = (await read()) ?? old
  if (!fresh.midTurn && (await close(fresh))) {
    return { tab: 'closed', done: Promise.resolve() }
  }
  if (!deps.retired()) {
    return { tab: 'leads again', done: Promise.resolve() }
  }
  if (!fresh.midTurn) {
    const hold = await deps.hold?.(old.sessionId)
    // Why: a message waits for a person, and a tab that did not close is his too; the rest passes by itself.
    if (!hold || hold.waiting) {
      staysOpen(hold?.waiting)
      return {
        tab: 'not closed',
        ...(hold?.waiting ? { waiting: hold.waiting } : {}),
        done: Promise.resolve()
      }
    }
  }
  const until = deps.now() + HQ_REASSIGN_CLOSE_WATCH_MS
  const watch = async (): Promise<void> => {
    while (deps.now() < until) {
      await deps.wait(HQ_REASSIGN_CLOSE_POLL_MS)
      const now = await read()
      if (!deps.retired()) {
        return
      }
      if (now === null) {
        continue
      }
      // Why: the owner (or a sweep) closed it meanwhile — nothing left to do.
      if (!now || !isOpen(now) || (!now.midTurn && (await close(now)))) {
        return
      }
    }
    staysOpen((await deps.hold?.(old.sessionId))?.waiting)
  }
  return { tab: 'after turn', done: watch().catch((error: unknown) => deps.log(String(error))) }
}
