// Custom build (T23 23.12): a chat the owner opened himself closes on its own word only once he has seen that
// reply — one closed 13 s after an answer he had not read, and he looked for the chat.
import type { HqSessionsDeps } from './hq-session-journal'

/** Of these chats, each with the end of its last reply, the owner's own he has not had in front of him since. */
export async function hqUnseenByOwner(
  deps: Pick<HqSessionsDeps, 'ownerOpened' | 'seenAt' | 'log'>,
  replies: readonly { sessionId: string; at: number }[]
): Promise<ReadonlySet<string>> {
  const unseen = replies
    .filter(({ sessionId, at }) => (deps.seenAt?.(sessionId) ?? 0) < at)
    .map(({ sessionId }) => sessionId)
  if (unseen.length === 0 || !deps.ownerOpened) {
    return new Set()
  }
  try {
    return await deps.ownerOpened(unseen)
  } catch (error) {
    // Why all of them: an unread answer lost costs him more than a tab that waits for the next look.
    deps.log(`who opened the chats could not be read, they stay open: ${String(error)}`)
    return new Set(unseen)
  }
}
