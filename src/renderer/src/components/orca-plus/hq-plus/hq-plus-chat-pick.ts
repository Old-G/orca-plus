// Custom build (hq-plus, Codex 02.12): a chat the owner picks for HQ+'s right side — from the list, an
// Activity line or the HQ button — is what the panel shows: no Take, Router or card panel stays over it, and
// a Lead fallback still on its way for an earlier ask shows nothing.
import { hqChatPicked } from '../hq/hq-chat-ask'

export type HqPlusChatPanel = {
  setRouterOpen: (open: boolean) => void
  setPanelCard: (open: boolean) => void
  setTake: (item: null) => void
  setChatKey: (key: string) => void
  setChatFolded: (folded: boolean) => void
  setTab: (tab: 'session') => void
}

/** `ownerPick: false` — HQ opened the chat itself (openHqChat: the HQ button, a Lead fallback's own
 *  navigation); an ask on its way stays current, or the fallback would cancel itself (Codex 02.12). */
export function hqPlusPickChat(
  panel: HqPlusChatPanel,
  key: string,
  { ownerPick = true }: { ownerPick?: boolean } = {}
): void {
  if (ownerPick) {
    hqChatPicked()
  }
  panel.setRouterOpen(false)
  panel.setPanelCard(false)
  panel.setTake(null)
  panel.setChatKey(key)
  panel.setChatFolded(false)
  panel.setTab('session')
}

/** Codex 03.12: a Take send that ends after the owner left its panel (another chat, the Router, another
 *  Take) still refreshes the feed, but leaves the screen where he went. */
export function hqPlusTakeFinished(
  current: () => { id: string } | null,
  item: { id: string },
  then: { reload: () => void; close: () => void; open: () => void }
): void {
  then.reload()
  if (current()?.id !== item.id) {
    return
  }
  then.close()
  then.open()
}
