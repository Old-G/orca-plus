// Custom build (hq-owner-autoclose, T1 02.12): which owner's chats the sweep reads a last reply for.
import type { HqLiveSession } from '../../shared/hq-sessions'
import { hqOwnerCloseCandidate } from './hq-session-cleanup'
import type { HqSessionsDeps } from './hq-session-journal'

/** Custom build (hq-owner-autoclose, T1): the last reply of each owner's chat that could close, read from its
 *  own journal. A reply is read once per turn end: the answer is kept by chat and activity stamp. */
const replyCaches = new WeakMap<HqSessionsDeps, Map<string, { text: string; at: number } | null>>()
const REPLY_CACHE_MAX = 500

export async function readOwnerReplies(
  deps: HqSessionsDeps,
  live: readonly HqLiveSession[],
  launchOf: (sessionId: string) => { by: string; at: number } | null,
  now: number
): Promise<Map<string, { text: string; at: number }>> {
  const found = new Map<string, { text: string; at: number }>()
  if (!deps.lastReply) {
    return found
  }
  const replyCache = replyCaches.get(deps) ?? new Map()
  replyCaches.set(deps, replyCache)
  // Why: the candidates first, in one synchronous pass — launchOf's snapshot lives only until the next await.
  const candidates = live.filter((session) =>
    hqOwnerCloseCandidate(session, launchOf(session.sessionId) !== null, now)
  )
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
    const reply = replyCache.get(key)
    if (reply) {
      found.set(session.sessionId, reply)
    }
  }
  return found
}
