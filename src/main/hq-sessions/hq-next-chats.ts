// Custom build (hq-close-after-successor, T29 23.12): when a launched chat starts, the chats it may go on with
// are looked at again — their own last turn ended before it, and the two-minute sweep would leave them open.
import { hqEarlierAddresses, hqSameTaskAddress } from '../../shared/hq-chat-chain'

/** Why: the launch link and the thread are written just after the launch, and a chat that has worked this
 *  long counts as working whether or not its first turn is over. */
export const HQ_NEXT_CHAT_LOOK_MS = 40_000

export type HqNextChatsDeps = {
  launchedBy: (sessionId: string) => string | null
  addressOf: (sessionId: string) => string | null
  onThread: (address: string) => readonly string[]
  liveSessionOf: (sessionId: string) => string
  /** Look at this chat now: it may close. */
  look: (sessionId: string) => void
}

export type HqNextChats = {
  /** A turn of it runs. */
  started: (sessionId: string) => void
  wentOn: (sessionId: string) => boolean
  dispose: () => void
}

export function createHqNextChats(deps: HqNextChatsDeps): HqNextChats {
  const seen = new Set<string>()
  const continued = new Set<string>()
  const timers = new Set<ReturnType<typeof setTimeout>>()

  const lookBack = (sessionId: string): void => {
    const by = deps.launchedBy(sessionId)
    if (!by) {
      return
    }
    const address = deps.addressOf(sessionId)
    if (!address) {
      return
    }
    const from = deps.addressOf(by)
    const threadExists = (thread: string): boolean => deps.onThread(thread).length > 0
    // Why not every launcher: a Lead's each turn end would then read all the chats.
    const own = from && hqSameTaskAddress(address, from, { launchedByIt: true, threadExists })
    const earlier = hqEarlierAddresses(address).flatMap(deps.onThread)
    for (const id of new Set([...(own ? [by] : []), ...earlier])) {
      if (id !== sessionId) {
        continued.add(id)
        deps.look(id)
      }
    }
  }

  return {
    started: (sessionId) => {
      if (seen.has(sessionId)) {
        return
      }
      seen.add(sessionId)
      const timer = setTimeout(() => {
        timers.delete(timer)
        lookBack(sessionId)
      }, HQ_NEXT_CHAT_LOOK_MS)
      timer.unref?.()
      timers.add(timer)
    },
    wentOn: (sessionId) => continued.has(sessionId) || deps.liveSessionOf(sessionId) !== sessionId,
    dispose: () => {
      for (const timer of timers) {
        clearTimeout(timer)
      }
      timers.clear()
    }
  }
}
