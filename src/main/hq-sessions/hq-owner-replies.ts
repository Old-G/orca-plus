// Custom build (hq-owner-autoclose, T1 02.12): which owner's chats the sweep reads a last reply for.
// Custom build (hq-smart-close, 07.12): every chat the sweep could close — its last words decide for all.
import type { HqLiveSession } from '../../shared/hq-sessions'
import { HQ_OWNER_CLOSE_AFTER_MS } from './hq-session-cleanup'
import type { HqSessionsDeps } from './hq-session-journal'

/** A finished chat whose turn ended long enough ago for its Stop hooks to be through. One on screen is read too
 *  (T2 22.12): the log says it stays because the owner looks at it, and it closes as soon as he leaves. */
function mayBeClosed(session: HqLiveSession, now: number): boolean {
  return (
    session.tabOpen &&
    // Why (owner 19.12): a tab whose process ended (closed) may go stale too; its last words decide.
    (session.state === 'done' || session.state === 'closed') &&
    !session.midTurn &&
    session.worktreeId !== null &&
    now - session.lastActivityAt >= HQ_OWNER_CLOSE_AFTER_MS
  )
}

/** Custom build (hq-owner-autoclose, T1): the last reply of each chat that could close, read from its own
 *  journal; null when it has none. A chat missing from the map was not read: its journal failed, or its turn
 *  is too fresh. A reply is read once per turn end: the answer is kept by chat and activity stamp. */
const replyCaches = new WeakMap<HqSessionsDeps, Map<string, { text: string; at: number } | null>>()
const REPLY_CACHE_MAX = 500

export async function readOwnerReplies(
  deps: HqSessionsDeps,
  live: readonly HqLiveSession[],
  now: number
): Promise<Map<string, { text: string; at: number } | null>> {
  const found = new Map<string, { text: string; at: number } | null>()
  if (!deps.lastReply) {
    return found
  }
  const replyCache = replyCaches.get(deps) ?? new Map()
  replyCaches.set(deps, replyCache)
  const candidates = live.filter((session) => mayBeClosed(session, now))
  for (const session of candidates) {
    const key = `${session.sessionId}:${session.lastActivityAt}`
    if (!replyCache.has(key)) {
      if (replyCache.size >= REPLY_CACHE_MAX) {
        replyCache.clear()
      }
      try {
        replyCache.set(key, await deps.lastReply(session.sessionId))
      } catch {
        // Why: an unreadable journal is tried again next sweep, not remembered as «nothing there».
        continue
      }
    }
    found.set(session.sessionId, replyCache.get(key) ?? null)
  }
  return found
}
