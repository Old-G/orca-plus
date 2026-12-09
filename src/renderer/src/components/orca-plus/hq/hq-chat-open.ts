// Custom build (hq-chats): which chat HQ opens on, and opening a chat in HQ from elsewhere.
import { useAppStore } from '@/store'
import { hqChatKey } from './hq-chat-list'
import { openHqScreen } from './hq-view'
import { hqChatPicked } from './hq-chat-ask'

let rememberedKey: string | null = null
let rememberedByAsk = false
let shown: { worktreeId: string; tabId: string } | null = null

export function rememberedHqChat(): string | null {
  return rememberedKey
}

export function rememberHqChat(key: string | null): void {
  rememberedKey = key
}

const shownListeners = new Set<() => void>()

export function setShownHqChatTab(tab: { worktreeId: string; tabId: string } | null): void {
  if (shown?.worktreeId === tab?.worktreeId && shown?.tabId === tab?.tabId) {
    return
  }
  shown = tab
  for (const listener of shownListeners) {
    listener()
  }
}

/** Custom build (chat-kept-while-shown, owner 10.12): the tab of the chat HQ's messenger shows, or null;
 *  the window reports it to main so no automatic close takes a chat the owner reads in HQ. */
export function shownHqChatTabId(): string | null {
  return shown?.tabId ?? null
}

export function subscribeShownHqChat(listener: () => void): () => void {
  shownListeners.add(listener)
  return () => {
    shownListeners.delete(listener)
  }
}

/** The chat is open on HQ's screen right now, so news of it needs no toast. */
export function isHqChatShown(worktreeId: string, tabId: string): boolean {
  return (
    useAppStore.getState().activeView === 'hq' &&
    shown?.worktreeId === worktreeId &&
    shown.tabId === tabId
  )
}

/** Codex 02.12: the chat HQ was last asked to open came from a pending ask's own fallback, not the owner. */
export function rememberedHqChatByAsk(): boolean {
  return rememberedByAsk
}

/** HQ opened on one chat: remembered first, so an open HQ switches to it as a new one starts on it.
 *  `byAsk`: a Lead fallback opens it — the owner did not pick it, so that ask stays current. */
export function openHqChat(key: string, { byAsk = false }: { byAsk?: boolean } = {}): void {
  rememberHqChat(key)
  rememberedByAsk = byAsk
  // Why here (Codex 02.12): HQ+ may not be mounted to hear the pick; the ask on its way ends now.
  if (!byAsk) {
    hqChatPicked()
  }
  openHqScreen('chats')
}

/** With HQ's messenger in front, a chat asked for elsewhere (a toast, a notification, a new session)
 *  opens in HQ instead of pulling the user into its project. */
export function openChatInShownHq(worktreeId: string, tabId: string | null | undefined): boolean {
  const { activeView, settings } = useAppStore.getState()
  if (activeView !== 'hq' || settings?.hqChatsView === false || !tabId) {
    return false
  }
  openHqChat(hqChatKey(worktreeId, tabId))
  return true
}
