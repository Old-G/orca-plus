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
   *  empty list when none); `expiresAt` for a report that must be repeated to stay; `focusedMs`: how
   *  long the window has been in focus; null: it is not, so the owner may be away from it. */
  report: (viewer: string, tabIds: unknown, expiresAt?: number, focusedMs?: number | null) => void
  forget: (viewer: string) => void
  /** Custom build (T23): the window loses focus after `focusedMs`; what it shows was read until now. */
  blurred: (viewer: string, focusedMs: number) => void
  /** Every chat any viewer shows now. */
  shown: (now?: number) => Set<string>
  has: (sessionId: string, now?: number) => boolean
  /** Custom build (T23 23.12): when the owner last had the chat in front of him; 0: not since the app started. */
  seenAt: (sessionId: string) => number
  /** Custom build (T2 22.12): a desktop window has said what it shows, an empty list included — its word beats
   *  the saved tabs, which keep an active chat even while HQ covers the panes. */
  reported: () => boolean
  /** Custom build (T2 22.12): told each chat that has just gone out of every viewer's sight. */
  onLeft: (listener: (sessionId: string) => void) => void
}

/** A web client repeats its report every minute; three missed minutes and it no longer holds a chat. */
export const HQ_WEB_SHOWN_TTL_MS = 3 * 60_000
/** Why: a click back into the window that goes straight to another chat has read nothing of the one shown. */
const READ_AFTER_MS = 3_000
/** Web leases past this many are ignored; a few phones and browsers is the real use. */
const MAX_VIEWERS = 32

/** More than a window could show; anything past it in a report is ignored. */
const MAX_PER_WINDOW = 32

export function createHqShownChats(): HqShownChats {
  const byViewer = new Map<string, { ids: Set<string>; expiresAt: number | null }>()
  const windows = new Set<string>()
  const listeners: ((sessionId: string) => void)[] = []
  const seen = new Map<string, number>()
  const look = (ids: Iterable<string>, now: number): void => {
    for (const id of ids) {
      seen.set(id, now)
    }
  }
  const noting = (change: () => void): void => {
    const before = new Set([...byViewer.values()].flatMap((entry) => [...entry.ids]))
    change()
    for (const id of before) {
      if (![...byViewer.values()].some((entry) => entry.ids.has(id))) {
        for (const listener of listeners) {
          listener(id)
        }
      }
    }
  }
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
    report: (viewer, tabIds, expiresAt, focusedMs = Infinity) => {
      const ids = new Set<string>()
      if (Array.isArray(tabIds)) {
        for (const tabId of tabIds.slice(0, MAX_PER_WINDOW)) {
          const sessionId = typeof tabId === 'string' ? hqChatSessionOf(tabId) : null
          if (sessionId) {
            ids.add(sessionId)
          }
        }
      }
      if (viewer.startsWith('window:')) {
        windows.add(viewer)
      }
      if (focusedMs !== null) {
        const now = Date.now()
        const past = byViewer.get(viewer)
        const until = past && (past.expiresAt === null || past.expiresAt > now) ? past.ids : null
        // Why the past ones too: what this report takes off the screen was read until now.
        if (until && focusedMs >= READ_AFTER_MS) {
          look(until, now)
        }
        look(
          [...ids].filter((id) => !until?.has(id)),
          now
        )
      }
      if (ids.size === 0) {
        noting(() => byViewer.delete(viewer))
        return
      }
      // Why (Codex 05.12): only web leases count toward the cap, after the expired ones are gone, so a
      // desktop window's report is never refused.
      live(Date.now())
      const leases = [...byViewer.values()].filter((entry) => entry.expiresAt !== null).length
      if (expiresAt === undefined || byViewer.has(viewer) || leases < MAX_VIEWERS) {
        noting(() => byViewer.set(viewer, { ids, expiresAt: expiresAt ?? null }))
      }
    },
    forget: (viewer) => {
      windows.delete(viewer)
      noting(() => byViewer.delete(viewer))
    },
    seenAt: (sessionId) => seen.get(sessionId) ?? 0,
    blurred: (viewer, focusedMs) => {
      if (focusedMs >= READ_AFTER_MS) {
        look(byViewer.get(viewer)?.ids ?? [], Date.now())
      }
    },
    reported: () => windows.size > 0,
    onLeft: (listener) => {
      listeners.push(listener)
    },
    shown: (now = Date.now()) => new Set(live(now).flatMap((ids) => [...ids])),
    has: (sessionId, now = Date.now()) => live(now).some((ids) => ids.has(sessionId))
  }
}

/** The one set the sweep and the close path both read. */
export const hqShownChats: HqShownChats = createHqShownChats()
