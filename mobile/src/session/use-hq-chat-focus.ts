// Custom build (hq-chat-open): the one chat an HQ+ tap opened. The workspace's other tabs stay loaded
// underneath; this decides whether the screen may draw the active tab, waits, or says the chat is closed.
import { useEffect, useRef, useState } from 'react'
import { structuredSessionIdFromNotificationPane } from '../../../src/shared/agent-session/view/structured-session-notification-pane'
import { notificationPaneTab } from './tabs/notification-pane-tab'
import type { MobileSessionTab } from './tabs/mobile-session-tabs'

// The tab list can trail a chat that has just started, so a miss counts only once it lasts.
export const HQ_CHAT_GONE_AFTER_MS = 2_000

export type HqChatView = 'loading' | 'chat' | 'gone'

export type HqChatFocus = {
  view: HqChatView
  /** Closes `tab` through `close`; once the chat itself is closed, leaves for HQ+. */
  closeTab: (tab: MobileSessionTab, close: () => Promise<boolean>) => Promise<boolean>
}

export function useHqChatFocus(args: {
  /** Null for a session opened outside HQ+, which keeps its tabs. */
  paneKey: string | null
  sessionTabs: readonly MobileSessionTab[]
  activeSessionTabId: string | null
  tabsLoaded: boolean
  connected: boolean
  worktreeMissing: boolean
  /** A structured chat the list lacks is still being asked for. */
  opening: boolean
  leave: () => void
}): HqChatFocus | null {
  const { paneKey, sessionTabs, activeSessionTabId, leave } = args
  const [pinned, setPinned] = useState<{ paneKey: string; tabId: string; shown: boolean } | null>(
    null
  )
  const [closing, setClosing] = useState<'asked' | 'closed' | null>(null)
  const [missed, setMissed] = useState(false)
  const pin = pinned?.paneKey === paneKey ? pinned : null
  const listed = (id: string | null) => id !== null && sessionTabs.some((tab) => tab.id === id)

  let tabId = pin && listed(pin.tabId) ? pin.tabId : null
  if (tabId === null && paneKey !== null) {
    tabId = notificationPaneTab(sessionTabs, paneKey)?.id ?? null
  }
  // Once shown, only the chat's own links and launches move the active tab, so the screen follows them.
  if (pin?.shown && tabId === pin.tabId && !closing && listed(activeSessionTabId)) {
    tabId = activeSessionTabId
  }
  const shown = tabId !== null && tabId === activeSessionTabId
  if (paneKey !== null && tabId !== null) {
    const nextShown = shown || (pin?.tabId === tabId && pin.shown)
    if (pin?.tabId !== tabId || pin.shown !== nextShown) {
      setPinned({ paneKey, tabId, shown: nextShown })
    }
  }

  const missing =
    paneKey !== null &&
    !closing &&
    (args.worktreeMissing || (tabId === null && args.tabsLoaded && args.connected && !args.opening))
  useEffect(() => {
    if (!missing) {
      setMissed(false)
      return
    }
    const timer = setTimeout(() => setMissed(true), HQ_CHAT_GONE_AFTER_MS)
    return () => clearTimeout(timer)
  }, [missing])

  const latest = useRef({ tabId, leave })
  useEffect(() => {
    latest.current = { tabId, leave }
  })
  if (paneKey === null) {
    return null
  }
  return {
    view:
      closing === 'closed' || (missing && missed) ? 'gone' : shown && !closing ? 'chat' : 'loading',
    closeTab: async (tab, close) => {
      if (tab.id !== latest.current.tabId) {
        return close()
      }
      // Closing moves to a neighbour before the host answers; that neighbour is never this screen's chat.
      setClosing('asked')
      const closed = await close()
      setClosing(closed ? 'closed' : null)
      if (closed) {
        latest.current.leave()
      }
      return closed
    }
  }
}

/** Whether the list can lack this pane while the host still has its chat. */
export function hqChatOpensBySession(paneKey: string | null): boolean {
  return paneKey !== null && structuredSessionIdFromNotificationPane(paneKey) !== null
}
