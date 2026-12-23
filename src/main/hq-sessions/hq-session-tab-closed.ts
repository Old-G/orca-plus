// HX T1 (owner 10.12): the sweep's writer of the one «closed» mark — a chat whose tab is gone is written
// closed in the sessions table (hqTabClosedNotes says which), so every reader sees what HQ+ sees.
import type { HqSession, HqSessionInput } from '../../shared/hq-journal'
import type { HqLiveSession } from '../../shared/hq-sessions'
import type { ChatEventInput } from '../orca-plus/pulse/pulse-chat-events'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { hqTabClosedNotes, type HqChatTab } from './hq-session-live'

/** A native chat whose agent process is gone: its lease released and adjudicated. */
function nativeChatIdle(sessionId: string): boolean {
  const lease = getStructuredAgentSessionHost()?.deps.store.getRecord(sessionId)?.lease
  return lease !== undefined && lease.claimStatus === 'released' && !lease.unreconciled
}

export function hqNoteTabClosed(
  note: (inputs: HqSessionInput[]) => unknown,
  input: {
    sessions: readonly HqSession[]
    live: readonly HqLiveSession[]
    tabs: readonly HqChatTab[]
    shown: ReadonlySet<string>
    closes?: HqTabCloses
  }
): void {
  const closed = hqTabClosedNotes({
    sessions: input.sessions,
    live: input.live,
    tabsRead: input.tabs.length > 0,
    shown: input.shown,
    idle: nativeChatIdle
  })
  if (closed.length > 0) {
    note(closed)
    // Why: a tab that went between the last read and a quit is in no earlier read of this run.
    input.closes?.note(closed)
  }
}

/** Why: just after start, and for a moment on a reload, the tabs can read as none. */
const NO_TABS_FOR_MS = 10_000
/** Why: HQ+ writes its close, then closes the tab; a read in between still sees the tab. */
const OWN_CLOSE_LEAD_MS = 10_000

export type HqTabCloses = {
  /** Compares the tabs with the last read's and logs each chat whose tab is gone. */
  read: (tabs: readonly HqChatTab[]) => void
  /** Chats found closed; logged now unless a close since their last activity is on record. */
  note: (closed: readonly Pick<HqSessionInput, 'sessionId' | 'at'>[]) => void
}

/** T21: a tab closed by hand leaves no other trace of when; the event log keeps it. HQ+'s own close is in
 *  the log already, at its real time: the latest counts, so that close gets no second row. */
export function hqTabCloses(
  log: () => {
    append: (event: ChatEventInput) => void
    closesSince: (since: number) => ReadonlyMap<string, number>
  },
  now: () => number
): HqTabCloses {
  let last = new Set<string>()
  let lastReadAt = 0
  let noTabsSince: number | null = null
  const append = (sessionId: string, at: number): void =>
    log().append({ kind: 'close', at, sessionId, dedupe: `close:tab:${sessionId}:${at}` })
  return {
    note(closed) {
      if (closed.length === 0) {
        return
      }
      const known = log().closesSince(Math.min(...closed.map((chat) => chat.at)) - 1)
      for (const { sessionId, at } of closed) {
        if ((known.get(sessionId) ?? 0) < at - 1) {
          append(sessionId, now())
        }
      }
    },
    read(tabs) {
      let at = now()
      if (tabs.length === 0) {
        noTabsSince ??= at
        if (at - noTabsSince < NO_TABS_FOR_MS) {
          return
        }
        at = noTabsSince
      } else {
        noTabsSince = null
      }
      const open = new Set(tabs.map((tab) => tab.sessionId))
      const gone = [...last].filter((sessionId) => !open.has(sessionId))
      const recorded =
        gone.length > 0
          ? log().closesSince(lastReadAt - OWN_CLOSE_LEAD_MS)
          : new Map<string, number>()
      last = open
      lastReadAt = now()
      for (const sessionId of gone) {
        if (!recorded.has(sessionId)) {
          append(sessionId, at)
        }
      }
    }
  }
}
