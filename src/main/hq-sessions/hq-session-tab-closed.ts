// HX T1 (owner 10.12): the sweep's writer of the one «closed» mark — a chat whose tab is gone is written
// closed in the sessions table (hqTabClosedNotes says which), so every reader sees what HQ+ sees.
import type { HqSession, HqSessionInput } from '../../shared/hq-journal'
import type { HqLiveSession } from '../../shared/hq-sessions'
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
  }
}
