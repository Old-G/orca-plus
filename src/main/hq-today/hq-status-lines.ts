// Custom build (hq-status-line, owner 27.12): the lines of the chats that ended, as this host reads them, for
// the feed's cards and for the Board's rows.
import type { HqSessionsResult } from '../../shared/hq-sessions'
import type { HqStatusLine } from '../../shared/hq-status-line'
import { hqChatTabs } from '../hq-sessions/hq-session-live'
import { hqShownChats } from '../hq-sessions/hq-shown-chats'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  LastAnswers,
  OwnerWroteIn,
  readLastAnswers,
  readOwnerTyped,
  stoppedLines,
  type StoppedLine
} from './hq-stopped-lines'

const owner = new OwnerWroteIn(readOwnerTyped)
const answers = new LastAnswers(readLastAnswers)

export async function stoppedLinesOf(
  runtime: OrcaRuntimeService,
  room: string | null,
  screen: 'board' | 'headquarters'
): Promise<StoppedLine[]> {
  const now = Date.now()
  const records = runtime.parts.host.openedAgentSessionRecordStore()
  const tabs = new Map(
    hqChatTabs(runtime.parts.host.requireStore()).map((tab) => [
      tab.sessionId,
      tab.lastFocusedAt ?? 0
    ])
  )
  return stoppedLines(
    runtime.pulseStoppedChats(room, now, [...tabs.keys()]),
    {
      screen,
      owner,
      answers,
      cameAt: (id, closed) => {
        const came = Math.max(records?.getRecord(id)?.reopenedAt ?? 0, tabs.get(id) ?? 0)
        // Why not for a closed one: a chat that closes in front of him has not told him so.
        return closed
          ? came
          : hqShownChats.watched(id, now)
            ? now
            : Math.max(came, hqShownChats.seenAt(id))
      },
      lastTurn: (id) => records?.getRecord(id)?.lastTurn
    },
    now
  )
}

/** What the Board writes under an open chat's name; null when it has nothing to say. */
function statusLineOf({ kind, said }: StoppedLine): HqStatusLine | null {
  if (kind === 'overdue') {
    return { kind, text: said.checkText ?? '' }
  }
  return kind === 'quiet' && said.waitsFor !== null
    ? { kind, text: said.waitsFor === 'waiting' ? '' : said.waitsFor }
    : null
}

/** Why a copy: the list of chats is kept and handed to every reader. */
export function withStatusLines(
  result: HqSessionsResult,
  lines: readonly StoppedLine[]
): HqSessionsResult {
  const byId = new Map(
    lines.flatMap((line) => {
      const status = statusLineOf(line)
      return status ? [[line.sessionId, status] as const] : []
    })
  )
  return byId.size === 0
    ? result
    : {
        ...result,
        sessions: result.sessions.map((session) => {
          const statusLine = byId.get(session.sessionId)
          return statusLine ? { ...session, statusLine } : session
        })
      }
}
