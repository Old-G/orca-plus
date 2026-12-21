// Custom build (hq-autoclose-seconds, T2 22.12): the chat that took a thread over from the one that launched it.
// A second open chat on an address gets it numbered (`…-2`, `…-3`), so equal addresses alone miss every chain.
import type { HqLiveSession } from '../../shared/hq-sessions'

type ThreadChat = Pick<HqLiveSession, 'address' | 'name'>

const unnumbered = (address: string): string => address.replace(/-\d+$/, '')

/** Why the name as well: `dev-12` and `dev-13` are two tasks; the chats of one chain keep one name. */
export function hqSameThread(a: ThreadChat, b: ThreadChat): boolean {
  if (!a.address || !b.address) {
    return false
  }
  if (a.address === b.address) {
    return true
  }
  const name = a.name?.trim()
  if (!name || name !== b.name?.trim()) {
    return false
  }
  const [first, second] = [unnumbered(a.address), unnumbered(b.address)]
  return first === second || first === b.address || second === a.address
}
