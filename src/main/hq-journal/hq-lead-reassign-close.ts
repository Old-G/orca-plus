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
  /** Custom build (hq-close-keeps-messages, T2c 22.12): why it stays open for its queue; null when nothing waits. */
  queueHold?: (sessionId: string) => Promise<string | null>
  /** False when the tab could not be closed. */
  closeChat: (sessionId: string, worktreeId: string | null) => Promise<boolean>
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
): Promise<{ tab: HqLeadReassignOldLeadTab; done: Promise<void> }> {
  const close = async (session: HqLiveSession, waits: string | null): Promise<boolean> =>
    !waits &&
    (await deps.closeChat(session.sessionId, session.worktreeId).catch((error: unknown) => {
      deps.log(`reassign: the old Lead ${session.sessionId} did not close: ${String(error)}`)
      return false
    }))
  const staysOpen = (waits: string | null): void =>
    deps.log(
      `reassign: the old Lead ${old.sessionId} did not close${waits ? ` (${waits})` : ''}; pass on the messages still waiting in it before closing its tab by hand`
    )
  // Why its queue first: a turn that takes the message meanwhile is seen in the live state.
  const look = async (): Promise<{ waits: string | null; now: HqLiveSession | undefined }> => {
    const waits = (await deps.queueHold?.(old.sessionId)) ?? null
    const live = await deps.live().catch(() => [])
    return { waits, now: live.find((session) => session.sessionId === old.sessionId) }
  }
  // Why re-read: the reassign awaited moves, plan rewrites and notices; a turn may have started since.
  const { waits: held, now: fresh = old } = await look()
  if (!fresh.midTurn) {
    const closed = await close(fresh, held)
    if (!closed) {
      staysOpen(held)
    }
    return { tab: closed ? 'closed' : 'not closed', done: Promise.resolve() }
  }
  const since = deps.now()
  const watch = async (): Promise<void> => {
    for (;;) {
      await deps.wait(HQ_REASSIGN_CLOSE_POLL_MS)
      const { waits, now } = await look()
      // Why: the owner (or a sweep) closed it meanwhile — nothing left to do.
      if (!now || !isOpen(now)) {
        return
      }
      const last = deps.now() - since >= HQ_SESSION_LEAD_HANDOVER_MAX_MS
      if ((!now.midTurn || last) && (await close(now, waits))) {
        return
      }
      if (last) {
        staysOpen(waits)
        return
      }
    }
  }
  return { tab: 'after turn', done: watch().catch((error: unknown) => deps.log(String(error))) }
}
