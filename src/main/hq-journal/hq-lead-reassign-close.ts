// Custom build (hq-reassign-close, T4 29.11): a whole team's `orca hq reassign` closes the old Lead's tab
// by itself — the owner pressed the cross every time. The chat stays in History (journal, search,
// `--revive`); a Lead still mid-turn (often the one running the command) closes once its turn ends.
import { HQ_SESSION_LEAD_HANDOVER_MAX_MS } from '../../shared/hq-sessions'
import type { HqLeadReassignOldLeadTab } from '../../shared/hq-chat-links'
import type { HqLiveSession } from '../../shared/hq-sessions'
import { hqReassignIsOpen as isOpen } from './hq-lead-reassign-quiet'

/** How often a mid-turn old Lead is looked at again. */
export const HQ_REASSIGN_CLOSE_POLL_MS = 15_000

export type HqOldLeadCloseDeps = {
  live: () => Promise<HqLiveSession[]>
  /** False when the tab could not be closed. `evenMidTurn`: its time is up, a running turn does not keep it. */
  closeChat: (
    sessionId: string,
    worktreeId: string | null,
    evenMidTurn: boolean
  ) => Promise<boolean>
  /** Custom build (hq-close-keeps-messages, T2c 22.12): the messages that keep it open; null when none waits. */
  queueHold?: (sessionId: string) => Promise<{ waiting: number | null } | null>
  wait: (ms: number) => Promise<void>
  now: () => number
  log: (message: string) => void
}

/**
 * Closes the old Lead's tab now when its turn is over; otherwise starts a quiet watch that closes it when
 * the turn ends, or after HQ_SESSION_LEAD_HANDOVER_MAX_MS at most. Returns what happened right away;
 * `done` settles when the watch is over (tests await it).
 */
export async function closeHqOldLeadTab(
  deps: HqOldLeadCloseDeps,
  old: HqLiveSession
): Promise<{ tab: HqLeadReassignOldLeadTab; waiting?: number; done: Promise<void> }> {
  const close = (session: HqLiveSession): Promise<boolean> =>
    deps
      .closeChat(session.sessionId, session.worktreeId, session.midTurn)
      .catch((error: unknown) => {
        deps.log(`reassign: the old Lead ${session.sessionId} did not close: ${String(error)}`)
        return false
      })
  /** How many messages wait in it, for the person who asked. */
  const staysOpen = async (): Promise<number | undefined> => {
    const waiting = (await deps.queueHold?.(old.sessionId))?.waiting ?? undefined
    deps.log(
      `reassign: the old Lead ${old.sessionId} stays open${waiting ? `: ${waiting} unsent message(s) in it` : ''}; pass on what waits in it before closing its tab by hand`
    )
    return waiting
  }
  // Why re-read: the reassign awaited moves, plan rewrites and notices; a turn may have started since.
  const fresh =
    (await deps.live().catch(() => [])).find((session) => session.sessionId === old.sessionId) ??
    old
  if (!fresh.midTurn) {
    if (await close(fresh)) {
      return { tab: 'closed', done: Promise.resolve() }
    }
    const waiting = await staysOpen()
    return { tab: 'not closed', ...(waiting ? { waiting } : {}), done: Promise.resolve() }
  }
  const since = deps.now()
  const watch = async (): Promise<void> => {
    for (;;) {
      await deps.wait(HQ_REASSIGN_CLOSE_POLL_MS)
      const now = (await deps.live().catch(() => [])).find(
        (session) => session.sessionId === old.sessionId
      )
      // Why: the owner (or a sweep) closed it meanwhile — nothing left to do.
      if (!now || !isOpen(now)) {
        return
      }
      const last = deps.now() - since >= HQ_SESSION_LEAD_HANDOVER_MAX_MS
      if ((!now.midTurn || last) && (await close(now))) {
        return
      }
      if (last) {
        await staysOpen()
        return
      }
    }
  }
  return { tab: 'after turn', done: watch().catch((error: unknown) => deps.log(String(error))) }
}
