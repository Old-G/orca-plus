// Custom build (hq-chat-open): the one chat an HQ+ tap opened. The workspace's other tabs stay loaded
// underneath; this decides whether the screen may draw the active tab, waits, or says the chat is closed.
import { useEffect, useRef, useState } from 'react'
import { structuredSessionIdFromNotificationPane } from '../../../src/shared/agent-session/view/structured-session-notification-pane'
import { notificationPaneTab } from './tabs/notification-pane-tab'
import type { MobileSessionTab } from './tabs/mobile-session-tabs'

// The tab list can trail a chat that has just started, so a miss counts only once it lasts.
export const HQ_CHAT_GONE_AFTER_MS = 2_000

export type HqChatView = 'loading' | 'chat' | 'gone'

/** `dropped`: the ask ended without the Mac's answer, so nothing says the chat is closed. */
export type HqChatAsk = 'asking' | 'answered' | 'dropped'

export type HqChatFocus = {
  view: HqChatView
  /** Closes `tab` through `close`; once the chat itself is closed, `leaves` goes back to HQ+. */
  closeTab: (
    tab: MobileSessionTab,
    close: () => Promise<boolean>,
    leaves: boolean
  ) => Promise<boolean>
  /** Asks for the chat again. */
  retry: () => void
}

export function useHqChatFocus(args: {
  /** Null for a session opened outside HQ+, which keeps its tabs. */
  paneKey: string | null
  sessionTabs: readonly MobileSessionTab[]
  activeSessionTabId: string | null
  tabsLoaded: boolean
  connected: boolean
  worktreeMissing: boolean
  /** How opening the chat on the Mac stands. */
  ask: HqChatAsk
  /** Shows the listed tab, or asks the Mac for a chat its list lacks. */
  reopen: (tab: MobileSessionTab | null) => void
  leave: () => void
}): HqChatFocus | null {
  const { paneKey, sessionTabs, activeSessionTabId, ask, reopen, leave } = args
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
  } else if (pin?.shown) {
    // Listed again later, it must be shown anew before the screen follows the active tab.
    setPinned({ ...pin, shown: false })
  }

  const settled =
    paneKey !== null && !closing && args.tabsLoaded && args.connected && ask !== 'asking'
  const missing =
    paneKey !== null &&
    !closing &&
    (args.worktreeMissing || (settled && tabId === null && ask === 'answered'))
  useEffect(() => {
    if (!missing) {
      setMissed(false)
      return
    }
    const timer = setTimeout(() => setMissed(true), HQ_CHAT_GONE_AFTER_MS)
    return () => clearTimeout(timer)
  }, [missing])

  const retry = () => reopen(sessionTabs.find((tab) => tab.id === tabId) ?? null)
  const latest = useRef({ tabId, leave, retry })
  useEffect(() => {
    latest.current = { tabId, leave, retry }
  })
  // An open lost to a dropped link, or a linked chat closed on the Mac, leaves another tab active.
  const stranded =
    settled && !shown && !args.worktreeMissing && (tabId !== null || ask === 'dropped')
  const retried = useRef(false)
  useEffect(() => {
    if (shown || !args.connected) {
      retried.current = false
    }
  }, [shown, args.connected])
  useEffect(() => {
    if (!stranded || (tabId === null && retried.current)) {
      return
    }
    const timer = setTimeout(() => {
      retried.current = true
      latest.current.retry()
    }, HQ_CHAT_GONE_AFTER_MS)
    return () => clearTimeout(timer)
  }, [stranded, tabId])
  if (paneKey === null) {
    return null
  }
  return {
    view:
      closing === 'closed' || (missing && missed) ? 'gone' : shown && !closing ? 'chat' : 'loading',
    retry,
    closeTab: async (tab, close, leaves) => {
      if (tab.id !== latest.current.tabId) {
        return close()
      }
      // Closing moves to a neighbour before the host answers; that neighbour is never this screen's chat.
      setClosing('asked')
      const closed = await close()
      setClosing(closed && leaves ? 'closed' : null)
      if (closed && leaves) {
        latest.current.leave()
      } else if (closed) {
        // Stop following the active tab: it is the neighbour the close landed on.
        setPinned(null)
      }
      return closed
    }
  }
}

/** The structured chat a pane names; the Mac may hold it while the tab list lacks it. */
export function hqChatSessionId(paneKey: string | null): string | null {
  return paneKey === null ? null : structuredSessionIdFromNotificationPane(paneKey)
}
