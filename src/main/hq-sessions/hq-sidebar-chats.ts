// Custom build (chat-kept-while-shown, owner 05.12): the chats the right sidebar's Chat panel shows now, as
// each window reports them. The workspace session the sweep reads knows tabs, not the sidebar; a chat shown
// there must not be closed by cleanup while it is in sight. A window that goes away takes its chats along.
import { hqChatSessionOf } from './hq-session-live'

export type HqSidebarChats = {
  /** A window's report: the chat tabs its sidebar shows (an empty list when none). */
  report: (windowId: number, tabIds: unknown) => void
  forget: (windowId: number) => void
  /** Every chat any window's sidebar shows now. */
  shown: () => Set<string>
}

/** Keeps no more than a window could show; anything else in a report is ignored. */
const MAX_PER_WINDOW = 8

export function createHqSidebarChats(): HqSidebarChats {
  const byWindow = new Map<number, Set<string>>()
  return {
    report: (windowId, tabIds) => {
      const ids = new Set<string>()
      if (Array.isArray(tabIds)) {
        for (const tabId of tabIds.slice(0, MAX_PER_WINDOW)) {
          const sessionId = typeof tabId === 'string' ? hqChatSessionOf(tabId) : null
          if (sessionId) {
            ids.add(sessionId)
          }
        }
      }
      if (ids.size > 0) {
        byWindow.set(windowId, ids)
      } else {
        byWindow.delete(windowId)
      }
    },
    forget: (windowId) => {
      byWindow.delete(windowId)
    },
    shown: () => new Set([...byWindow.values()].flatMap((ids) => [...ids]))
  }
}
