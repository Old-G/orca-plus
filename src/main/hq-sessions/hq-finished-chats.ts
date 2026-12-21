// Custom build (hq-autoclose-seconds, T2 22.12): a chat whose turn ended, or that left the owner's sight, is
// looked at seconds later — the two-minute sweep left him time to open it, mark it read and close it by hand.
import { parsePaneKey } from '../../shared/workspace-layout/stable-pane-id'
import type { EnrichedAgentHookEventPayload } from '../agent-hooks/server/rows/status-row-types'
import { HQ_OWNER_CLOSE_AFTER_MS } from './hq-session-cleanup'
import { hqChatSessionOf } from './hq-session-live'

/** Why past the pause: the close refuses a turn younger than it. */
const LOOK_AFTER_MS = HQ_OWNER_CLOSE_AFTER_MS + 1_000
/** A finished chat something passing still holds — its report on the way to a busy Lead — is looked at again. */
const RETRY_MS = 30_000
/** Why a limit: past it the two-minute sweep looks after the chat, as before. */
const RETRIES = 10

export type HqFinishedChats = {
  /** Its turn ended at `at`; without it, the owner stopped looking at the chat. */
  ended: (sessionId: string, at?: number) => void
  /** A new turn runs: the chat is not finished. */
  started: (sessionId: string) => void
  dispose: () => void
}

/** `close` closes what it can and returns the finished chats it could not close yet. */
export function createHqFinishedChats(
  close: (sessionIds: ReadonlySet<string>, retry: boolean) => Promise<ReadonlySet<string>>
): HqFinishedChats {
  const timers = new Map<string, { timer: ReturnType<typeof setTimeout>; tries: number }>()
  // Why: a finished chat's row is published again and again; only a new turn end starts the pause anew.
  const lastEnd = new Map<string, number>()
  let due = new Map<string, number>()
  let running = false

  const arm = (sessionId: string, ms: number, tries: number): void => {
    clearTimeout(timers.get(sessionId)?.timer)
    const timer = setTimeout(() => {
      timers.delete(sessionId)
      due.set(sessionId, tries)
      void drain()
    }, ms)
    timer.unref?.()
    timers.set(sessionId, { timer, tries })
  }

  const look = async (batch: ReadonlyMap<string, number>, retry: boolean): Promise<void> => {
    const ids = new Set([...batch].filter(([, tries]) => tries > 0 === retry).map(([id]) => id))
    if (ids.size === 0) {
      return
    }
    const held = await close(ids, retry).catch(() => new Set<string>())
    for (const id of held) {
      const tries = (batch.get(id) ?? 0) + 1
      if (tries <= RETRIES && !timers.has(id)) {
        arm(id, RETRY_MS, tries)
      }
    }
  }

  const drain = async (): Promise<void> => {
    if (running) {
      return
    }
    running = true
    try {
      while (due.size > 0) {
        const batch = due
        due = new Map()
        await look(batch, false)
        await look(batch, true)
      }
    } finally {
      running = false
    }
  }

  return {
    ended: (sessionId, at) => {
      if (at !== undefined) {
        if (lastEnd.get(sessionId) === at) {
          return
        }
        lastEnd.set(sessionId, at)
      }
      arm(sessionId, LOOK_AFTER_MS, 0)
    },
    started: (sessionId) => {
      lastEnd.delete(sessionId)
      clearTimeout(timers.get(sessionId)?.timer)
      timers.delete(sessionId)
      due.delete(sessionId)
    },
    dispose: () => {
      for (const { timer } of timers.values()) {
        clearTimeout(timer)
      }
      timers.clear()
      due.clear()
    }
  }
}

/** The chat a status event is about and whether its turn is over; null for no native chat or no news.
 *  Why its own journal's status: it completes only after every Stop hook has run (measured 22.12). */
export function hqTurnOf(
  event: Pick<
    EnrichedAgentHookEventPayload,
    | 'paneKey'
    | 'tabId'
    | 'stateStartedAt'
    | 'payload'
    | 'isReplay'
    | 'restoredUnconfirmed'
    | 'programStatusOnly'
    | 'identityOnly'
  >
): { sessionId: string; ended: boolean; at: number } | null {
  if (
    event.isReplay ||
    event.restoredUnconfirmed ||
    event.programStatusOnly ||
    event.identityOnly
  ) {
    return null
  }
  const tabId = event.tabId ?? parsePaneKey(event.paneKey)?.tabId
  const sessionId = tabId ? hqChatSessionOf(tabId) : null
  // Why: a background command or subagent keeps the row `working` after the turn itself has ended.
  const state = event.payload.mainAgent?.state ?? event.payload.state
  return sessionId ? { sessionId, ended: state === 'done', at: event.stateStartedAt } : null
}
