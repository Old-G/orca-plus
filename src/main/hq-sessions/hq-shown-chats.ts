// Custom build (chat-kept-while-shown, owner 05.12: «чат не закрывался, пока он открыт и активен в правом
// сайдбаре»): the chats each window shows now — the right sidebar's Chat panel and every pane's active tab
// while the workbench is on screen, window focused or not — as the window itself reports them. The saved
// workspace session cannot tell: it knows tabs, not the sidebar, nor whether HQ or Settings covers the panes.
// No automatic close touches a chat in this set. A window that goes away or reloads takes its chats along.
// Custom build (chat-kept-while-shown, web): a paired web client reports over the runtime RPC; its report
// lives HQ_WEB_SHOWN_TTL_MS and the client repeats it, so a closed tab or a lost phone stops holding chats.
import { hqChatSessionOf } from './hq-session-live'

export type HqShownChats = {
  /** A window's (`window:<id>`) or web client's (`web:<connection>`) report: the chat tabs it shows (an
   *  empty list when none); `expiresAt` for a report that must be repeated to stay. */
  report: (viewer: string, tabIds: unknown, expiresAt?: number) => void
  forget: (viewer: string) => void
  /** Every chat any viewer shows now. */
  shown: (now?: number) => Set<string>
  has: (sessionId: string, now?: number) => boolean
}

/** A web client repeats its report every minute; three missed minutes and it no longer holds a chat. */
export const HQ_WEB_SHOWN_TTL_MS = 3 * 60_000
/** Web leases past this many are ignored; a few phones and browsers is the real use. */
const MAX_VIEWERS = 32

/** More than a window could show; anything past it in a report is ignored. */
const MAX_PER_WINDOW = 32

export function createHqShownChats(): HqShownChats {
  const byViewer = new Map<string, { ids: Set<string>; expiresAt: number | null }>()
  const live = (now: number): Set<string>[] => {
    const sets: Set<string>[] = []
    for (const [viewer, entry] of byViewer) {
      if (entry.expiresAt !== null && entry.expiresAt <= now) {
        byViewer.delete(viewer)
      } else {
        sets.push(entry.ids)
      }
    }
    return sets
  }
  return {
    report: (viewer, tabIds, expiresAt) => {
      const ids = new Set<string>()
      if (Array.isArray(tabIds)) {
        for (const tabId of tabIds.slice(0, MAX_PER_WINDOW)) {
          const sessionId = typeof tabId === 'string' ? hqChatSessionOf(tabId) : null
          if (sessionId) {
            ids.add(sessionId)
          }
        }
      }
      if (ids.size === 0) {
        byViewer.delete(viewer)
        return
      }
      // Why (Codex 05.12): only web leases count toward the cap, after the expired ones are gone, so a
      // desktop window's report is never refused.
      live(Date.now())
      const leases = [...byViewer.values()].filter((entry) => entry.expiresAt !== null).length
      if (expiresAt === undefined || byViewer.has(viewer) || leases < MAX_VIEWERS) {
        byViewer.set(viewer, { ids, expiresAt: expiresAt ?? null })
      }
    },
    forget: (viewer) => {
      byViewer.delete(viewer)
    },
    shown: (now = Date.now()) => new Set(live(now).flatMap((ids) => [...ids])),
    has: (sessionId, now = Date.now()) => live(now).some((ids) => ids.has(sessionId))
  }
}

/** The one set the sweep and the close path both read. */
export const hqShownChats: HqShownChats = createHqShownChats()
