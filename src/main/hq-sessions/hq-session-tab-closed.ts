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
    input.closes?.note(closed.map((chat) => chat.sessionId))
  }
}

/** Why: HQ+'s own close writes its row beside the tab's; one close is one event. */
const SAME_CLOSE_MS = 5 * 60_000

export type HqTabCloses = {
  /** Compares the tabs with the last read's and logs each chat whose tab is gone. */
  read: (tabs: readonly HqChatTab[]) => void
  note: (sessionIds: readonly string[]) => void
}

/** T21: a tab closed by hand leaves no other trace of when; the event log keeps it. */
export function hqTabCloses(
  log: () => {
    append: (event: ChatEventInput) => void
    closesSince: (since: number) => ReadonlyMap<string, number>
  },
  now: () => number
): HqTabCloses {
  let last = new Set<string>()
  const note = (sessionIds: readonly string[]): void => {
    if (sessionIds.length === 0) {
      return
    }
    const at = now()
    const known = log().closesSince(at - SAME_CLOSE_MS)
    for (const sessionId of sessionIds) {
      if (!known.has(sessionId)) {
        log().append({ kind: 'close', at, sessionId, dedupe: `close:tab:${sessionId}:${at}` })
      }
    }
  }
  return {
    note,
    read(tabs) {
      // Why: just after start the tabs can read as none; that closes nothing.
      if (tabs.length === 0) {
        return
      }
      const open = new Set(tabs.map((tab) => tab.sessionId))
      const gone = [...last].filter((sessionId) => !open.has(sessionId))
      last = open
      note(gone)
    }
  }
}
