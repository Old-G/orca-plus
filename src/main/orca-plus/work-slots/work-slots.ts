// Custom build (work-slots): counts how many chats work at once and logs who would have waited under a
// limit of 8. It only watches: no chat is held, and nothing it throws reaches a delivery.
import { join } from 'node:path'
import type { AgentSessionStatusEvent } from '../../../shared/agent-session/agent-session-wire'
import type {
  AgentJournalItemBody,
  AgentJournalSubmission
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { isLaunchBrief, textOfBlocks } from '../../native-chat/auto-effort/launch-briefs'
import { createLocalFileSink, type LocalFileSink } from '../../observability/local-file-sink'
import { getLogsDirectory } from '../../observability/logs-directory'
import { chatRoleOfSession, isIntakeChat } from '../chat-roles/chat-role-env'
import {
  GRANT_LINGER_MS,
  WorkSlotCounter,
  type WorkSlotChatKind,
  type WorkSlotRecord
} from './work-slot-counter'

const LIMIT = 8
const TICK_MS = 30_000
const MAX_AWAKE_GAP_MS = 2 * TICK_MS

/** The process clock runs through sleep; a gap no tick filled counts as at most a minute. */
export function awakeClock(raw: () => number = () => performance.now()): () => number {
  let last = raw()
  let awake = 0
  return () => {
    const now = raw()
    awake += Math.min(now - last, MAX_AWAKE_GAP_MS)
    last = now
    return awake
  }
}

let sink: LocalFileSink | null = null

export function writeWorkSlotRecord(entry: WorkSlotRecord): void {
  sink ??= createLocalFileSink({
    filePath: join(getLogsDirectory(), 'orca-plus-work-slots.ndjson'),
    maxBytes: 5 * 1024 * 1024,
    maxFiles: 4
  })
  sink.push({ at: new Date().toISOString(), ...entry })
}

function kindOf(sessionId: string, automationChat: (id: string) => boolean): WorkSlotChatKind {
  const role = chatRoleOfSession(sessionId)
  if (role) {
    return role === 'lead' || role === 'sublead' ? 'lead' : 'worker'
  }
  return isIntakeChat(sessionId) || automationChat(sessionId) ? 'auto' : 'own'
}

/** Whether the person wrote it, by the host's stamp, which a queued message keeps; `origin` does not say. */
function writtenByOwner(
  sessionId: string,
  origin: AgentJournalSubmission['origin'],
  body: AgentJournalItemBody | null
): boolean {
  if (body?.kind !== 'message' || body.from) {
    return false
  }
  const { typedBy } = body
  if (typedBy) {
    return typedBy.by === 'host' || (typedBy.by === 'device' && typedBy.own !== false)
  }
  // A chat opened together with its text has no stamp; the launch noted the ones no person opened.
  return origin === 'client' && !isLaunchBrief(sessionId, textOfBlocks(body))
}

export function createWorkSlots(deps: {
  record: (entry: WorkSlotRecord) => void
  automationChat: (sessionId: string) => boolean
}) {
  let warned = false
  const guarded = (act: () => void): void => {
    try {
      act()
    } catch (error) {
      if (!warned) {
        warned = true
        console.warn('[work-slots] counting failed; chats are not affected', error)
      }
    }
  }
  const now = awakeClock()
  const counter = new WorkSlotCounter({
    limit: LIMIT,
    now,
    kindOf: (id) => kindOf(id, deps.automationChat),
    record: (entry) => guarded(() => deps.record(entry))
  })
  const tick = (): void => guarded(() => counter.tick())
  const onStatus = (event: AgentSessionStatusEvent): void => {
    if (event.type === 'snapshot' || event.type === 'status') {
      for (const row of event.type === 'status' ? [event.session] : event.sessions) {
        // A closed chat keeps its last `working` row, so the live process has to vouch for it.
        const working =
          row.status === 'working' && row.hostExecutionOwned === true && !row.usageLimitSwitch
        counter.observe(row.sessionId, working)
      }
    } else if (event.type === 'removed') {
      event.sessionIds.forEach((id) => counter.closed(id))
    } else if (event.type === 'end') {
      counter.closeAll()
    }
  }
  return {
    busy: () => counter.busy,
    delivery: {
      granted: (
        sessionId: string,
        { origin }: Pick<AgentJournalSubmission, 'origin'>,
        body: AgentJournalItemBody | null
      ) =>
        guarded(() =>
          counter.granted(sessionId, writtenByOwner(sessionId, origin, body) ? 'owner' : 'queue')
        ),
      parked: (sessionId: string) =>
        guarded(() => {
          counter.parked(sessionId)
          setTimeout(tick, GRANT_LINGER_MS + 50).unref?.()
        })
    },
    watch(host: Pick<StructuredAgentSessionHost, 'subscribeStatus'>): () => void {
      const timer = setInterval(tick, TICK_MS)
      timer.unref?.()
      const unsubscribe = host.subscribeStatus({
        id: 'orca-plus-work-slots',
        rowsOnly: true,
        emit: (event) => guarded(() => onStatus(event))
      })
      return () => {
        clearInterval(timer)
        unsubscribe()
      }
    }
  }
}
