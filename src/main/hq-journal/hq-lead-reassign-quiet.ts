// Custom build (hq-task-lock, D1 28.11): which chats are open, and which hold a plan row (A3's lock) — what
// `orca hq reassign` and the sweep's Lead handover ask before they move or close a chat.
import type { HqLiveSession } from '../../shared/hq-sessions'

/** An open chat: its tab is open and it is not closed (a closed one lives in History). */
export function hqReassignIsOpen(chat: HqLiveSession | undefined): boolean {
  return chat !== undefined && chat.tabOpen && chat.state !== 'closed'
}

/** The live chats on a plan row — each row holder followed through its handoffs; null when not known.
 *  Custom build (hq-dispatcher-cleanup, A5): the sweep's cleanup closes no chat in it. */
export function hqOnPlanRowNow(
  rowHolders: (() => readonly string[]) | undefined,
  liveSessionOf: ((sessionId: string) => string) | undefined
): Set<string> | null {
  if (!rowHolders) {
    return null
  }
  try {
    return new Set(rowHolders().map((id) => liveSessionOf?.(id) ?? id))
  } catch {
    // Why: an unreadable lock table counts as not known rather than stopping a Lead's handover.
    return null
  }
}
