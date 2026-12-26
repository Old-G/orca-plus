// Custom build (T23 23.12): a chat the owner opened himself closes on its own word only once he has seen that
// reply — one closed 13 s after an answer he had not read, and he looked for the chat.
import type { HqSessionsDeps } from './hq-session-journal'

/** Custom build (CR1 25.12): seeing a long reply is not reading it — a 3 500-character review closed 14 minutes
 *  after he opened it. Why 1500: 8 of 32 such closes in 11 days were this long, under one chat a day. */
const LONG_REPLY_CHARS = 1_500
export const HQ_LONG_REPLY_HOLD_MS = 60 * 60_000

export type HqOwnerHolds = {
  /** He has not had the last reply in front of him. */
  unseen: ReadonlySet<string>
  /** The last reply is long and he looked at it under an hour ago. */
  reading: ReadonlySet<string>
}

/** Of these chats, each with its last reply, the owner's own that stay open for him. */
export async function hqOwnerHolds(
  deps: Pick<HqSessionsDeps, 'ownerOpened' | 'seenAt' | 'now' | 'log'>,
  /** `saidSo`: the reply says the chat can close. Only such a close waits to be seen; a stale one does not. */
  replies: readonly { sessionId: string; text: string; at: number; saidSo: boolean }[]
): Promise<HqOwnerHolds> {
  const unseen = new Set<string>()
  const reading = new Set<string>()
  const now = deps.now()
  for (const { sessionId, text, at, saidSo } of replies) {
    const seen = deps.seenAt?.(sessionId) ?? 0
    if (seen < at) {
      if (saidSo) {
        unseen.add(sessionId)
      }
    } else if (text.length >= LONG_REPLY_CHARS && now - seen < HQ_LONG_REPLY_HOLD_MS) {
      reading.add(sessionId)
    }
  }
  const held = [...unseen, ...reading]
  if (held.length === 0 || !deps.ownerOpened) {
    return { unseen: new Set(), reading: new Set() }
  }
  try {
    const his = await deps.ownerOpened(held)
    return {
      unseen: new Set([...unseen].filter((id) => his.has(id))),
      reading: new Set([...reading].filter((id) => his.has(id)))
    }
  } catch (error) {
    // Why all of them: an unread answer lost costs him more than a tab that waits for the next look.
    deps.log(`who opened the chats could not be read, they stay open: ${String(error)}`)
    return { unseen, reading }
  }
}
