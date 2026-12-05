// Custom build (chat-kept-while-shown, owner 05.12: «чат не закрывался, пока он открыт и активен в правом
// сайдбаре»): the chats each window shows now — the right sidebar's Chat panel and every pane's active tab
// while the workbench is on screen, window focused or not — as the window itself reports them. The saved
// workspace session cannot tell: it knows tabs, not the sidebar, nor whether HQ or Settings covers the panes.
// No automatic close touches a chat in this set. A window that goes away or reloads takes its chats along.
import { hqChatSessionOf } from './hq-session-live'

export type HqShownChats = {
  /** A window's report: the chat tabs it shows (an empty list when none). */
  report: (windowId: number, tabIds: unknown) => void
  forget: (windowId: number) => void
  /** Every chat any window shows now. */
  shown: () => Set<string>
  has: (sessionId: string) => boolean
}

/** More than a window could show; anything past it in a report is ignored. */
const MAX_PER_WINDOW = 32

export function createHqShownChats(): HqShownChats {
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
    shown: () => new Set([...byWindow.values()].flatMap((ids) => [...ids])),
    has: (sessionId) => [...byWindow.values()].some((ids) => ids.has(sessionId))
  }
}

/** The one set the sweep and the close path both read. */
export const hqShownChats: HqShownChats = createHqShownChats()
