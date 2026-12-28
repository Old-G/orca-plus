// Custom build (chat-kept-while-shown, owner 05.12: «чат не закрывался, пока он открыт и активен в правом
// сайдбаре»): the chats each window shows now — the right sidebar's Chat panel and every pane's active tab
// while the workbench is on screen, window focused or not — as the window itself reports them. The saved
// workspace session cannot tell: it knows tabs, not the sidebar, nor whether HQ or Settings covers the panes.
// No automatic close touches a chat in this set. A window that goes away or reloads takes its chats along.
// Custom build (chat-kept-while-shown, web): a paired web client reports over the runtime RPC; its report
// lives HQ_WEB_SHOWN_TTL_MS and the client repeats it, so a closed tab or a lost phone stops holding chats.
import { readFileSync } from 'node:fs'
import { writeFileAtomically } from '../filesystem/atomic-file-publication'
import { hqChatSessionOf } from './hq-session-live'

export type HqShownChats = {
  /** A window's (`window:<id>`) or web client's (`web:<connection>`) report: the chat tabs it shows (an
   *  empty list when none); `expiresAt` for a report that must be repeated to stay. */
  report: (viewer: string, tabIds: unknown, expiresAt?: number) => void
  forget: (viewer: string) => void
  /** Custom build (T23b): the window or browser tab gains or loses focus; without it, its chats are
   *  shown to nobody. A web client says so before each report. */
  focus: (viewer: string, focused: boolean) => void
  /** Every chat any viewer shows now. */
  shown: (now?: number) => Set<string>
  has: (sessionId: string, now?: number) => boolean
  /** Custom build (hq-status-line): some viewer in focus shows it now. */
  watched: (sessionId: string, now?: number) => boolean
  /** Custom build (T23b 23.12): a reply that ended by this time has stood in front of the owner, without a
   *  break, for READ_AFTER_MS after its end; 0: none since the app started. */
  seenAt: (sessionId: string) => number
  /** Custom build (CR1 25.12): keeps those times in `file` across restarts — a long reply is held for an hour
   *  after he looked, and a restart inside that hour must not leave the chat waiting for another look. */
  keep: (file: string) => void
  /** Custom build (T2 22.12): a desktop window has said what it shows, an empty list included — its word beats
   *  the saved tabs, which keep an active chat even while HQ covers the panes. */
  reported: () => boolean
  /** Custom build (T2 22.12): told each chat that has just gone out of every viewer's sight. */
  onLeft: (listener: (sessionId: string) => void) => void
}

/** A web client repeats its report every minute; three missed minutes and it no longer holds a chat. */
export const HQ_WEB_SHOWN_TTL_MS = 3 * 60_000
/** Why: a chat that only flashed on the way to another one was not read. */
const READ_AFTER_MS = 3_000
/** A week-old look holds nothing: past two days a quiet chat closes anyway. */
const KEPT_MS = 7 * 24 * 60 * 60_000
/** Web leases past this many are ignored; a few phones and browsers is the real use. */
const MAX_VIEWERS = 32

/** More than a window could show; anything past it in a report is ignored. */
const MAX_PER_WINDOW = 32

export function createHqShownChats(): HqShownChats {
  /** Each chat with when its unbroken look began; null: its window is out of focus. */
  type Looks = Map<string, number | null>
  const byViewer = new Map<string, { ids: Looks; expiresAt: number | null }>()
  const away = new Set<string>()
  const windows = new Set<string>()
  const listeners: ((sessionId: string) => void)[] = []
  const seen = new Map<string, number>()
  let keptIn: string | null = null
  const save = (now: number): void => {
    if (!keptIn) {
      return
    }
    for (const [id, at] of seen) {
      if (now - at > KEPT_MS) {
        seen.delete(id)
      }
    }
    try {
      writeFileAtomically(keptIn, JSON.stringify(Object.fromEntries(seen)))
    } catch (error) {
      console.warn('[hq] the read times of chats were not saved', error)
    }
  }
  const lookEnds = (id: string, since: number | null, now: number): void => {
    if (since !== null && now - since >= READ_AFTER_MS) {
      seen.set(id, now - READ_AFTER_MS)
      save(now)
    }
  }
  // Why: past its lease a browser tab may have been gone for any part of the time.
  const looksOf = (viewer: string, now: number): Looks => {
    const entry = byViewer.get(viewer)
    return entry && (entry.expiresAt === null || entry.expiresAt > now) ? entry.ids : new Map()
  }
  const noting = (change: () => void): void => {
    const before = new Set([...byViewer.values()].flatMap((entry) => [...entry.ids.keys()]))
    change()
    for (const id of before) {
      if (![...byViewer.values()].some((entry) => entry.ids.has(id))) {
        for (const listener of listeners) {
          listener(id)
        }
      }
    }
  }
  const live = (now: number): Looks[] => {
    const sets: Looks[] = []
    for (const [viewer, entry] of byViewer) {
      if (entry.expiresAt !== null && entry.expiresAt <= now) {
        byViewer.delete(viewer)
        away.delete(viewer)
      } else {
        sets.push(entry.ids)
      }
    }
    return sets
  }
  return {
    report: (viewer, tabIds, expiresAt) => {
      const now = Date.now()
      const before = looksOf(viewer, now)
      const ids: Looks = new Map()
      if (Array.isArray(tabIds)) {
        for (const tabId of tabIds.slice(0, MAX_PER_WINDOW)) {
          const sessionId = typeof tabId === 'string' ? hqChatSessionOf(tabId) : null
          if (sessionId) {
            ids.set(sessionId, before.get(sessionId) ?? (away.has(viewer) ? null : now))
          }
        }
      }
      if (viewer.startsWith('window:')) {
        windows.add(viewer)
      }
      for (const [id, since] of before) {
        if (!ids.has(id)) {
          lookEnds(id, since, now)
        }
      }
      if (ids.size === 0) {
        if (expiresAt !== undefined) {
          away.delete(viewer)
        }
        noting(() => byViewer.delete(viewer))
        return
      }
      // Why (Codex 05.12): only web leases count toward the cap, after the expired ones are gone, so a
      // desktop window's report is never refused.
      live(now)
      const leases = [...byViewer.values()].filter((entry) => entry.expiresAt !== null).length
      if (expiresAt === undefined || byViewer.has(viewer) || leases < MAX_VIEWERS) {
        noting(() => byViewer.set(viewer, { ids, expiresAt: expiresAt ?? null }))
      }
    },
    forget: (viewer) => {
      windows.delete(viewer)
      for (const [id, since] of byViewer.get(viewer)?.ids ?? []) {
        lookEnds(id, since, Date.now())
      }
      noting(() => byViewer.delete(viewer))
    },
    seenAt: (sessionId) => seen.get(sessionId) ?? 0,
    keep: (file) => {
      keptIn = file
      try {
        const kept: unknown = JSON.parse(readFileSync(file, 'utf8'))
        for (const [id, at] of Object.entries(kept ?? {})) {
          if (typeof at === 'number' && !seen.has(id)) {
            seen.set(id, at)
          }
        }
      } catch {
        // Why: no file yet, or a broken one — his chats wait for a new look, as before it was kept.
      }
    },
    focus: (viewer, focused) => {
      const now = Date.now()
      const ids = looksOf(viewer, now)
      if (focused) {
        away.delete(viewer)
      } else {
        away.add(viewer)
      }
      for (const [id, since] of ids) {
        if (!focused) {
          lookEnds(id, since, now)
        }
        ids.set(id, focused ? (since ?? now) : null)
      }
    },
    reported: () => windows.size > 0,
    onLeft: (listener) => {
      listeners.push(listener)
    },
    shown: (now = Date.now()) => new Set(live(now).flatMap((ids) => [...ids.keys()])),
    has: (sessionId, now = Date.now()) => live(now).some((ids) => ids.has(sessionId)),
    watched: (sessionId, now = Date.now()) =>
      live(now).some((ids) => typeof ids.get(sessionId) === 'number')
  }
}

/** The one set the sweep and the close path both read. */
export const hqShownChats: HqShownChats = createHqShownChats()
