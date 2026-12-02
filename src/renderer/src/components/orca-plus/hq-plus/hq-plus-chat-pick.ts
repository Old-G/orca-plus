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

export function hqPlusPickChat(panel: HqPlusChatPanel, key: string): void {
  hqChatPicked()
  panel.setRouterOpen(false)
  panel.setPanelCard(false)
  panel.setTake(null)
  panel.setChatKey(key)
  panel.setChatFolded(false)
  panel.setTab('session')
}
