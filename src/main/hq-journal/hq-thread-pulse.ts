import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { readLastAnswers } from '../hq-today/hq-stopped-lines'
import type { HqThreadsDeps } from './hq-journal-threads'
import type { HqChatTurns } from './hq-report-turn'

export function hqChatTurns(sessionId: string): HqChatTurns | null {
  const work = getStructuredAgentSessionHost()?.publishedWork(sessionId)
  return work
    ? { active: work.activeTurn?.turnId ?? null, latest: work.latestTurn?.turn.turnId ?? null }
    : null
}

export async function hqTurnAnswer(sessionId: string, turnId: string): Promise<string | null> {
  const last = () => {
    const turns = hqChatTurns(sessionId)
    return turns?.active === null && turns.latest === turnId
  }
  const answer = last() ? (await readLastAnswers([sessionId])).get(sessionId) : null
  // Why again: a turn begun during the read may own what was read.
  return answer && last() ? answer : null
}

export function hqThreadPulse(runtime: OrcaRuntimeService) {
  return {
    record: (inputs) => runtime.pulseRecordJournal(inputs),
    list: (query) => runtime.pulseListJournal(query),
    getSession: (sessionId) => runtime.pulseGetSession(sessionId),
    noteSessions: (inputs) => runtime.pulseNoteSessions(inputs),
    listSessionsByAddress: (address) => runtime.pulseListSessionsByAddress(address),
    getEntry: (id) => runtime.pulseGetJournalEntry(id),
    listPeople: () => runtime.pulseListPeople(),
    upsertPerson: (input) => runtime.pulseUpsertPerson(input),
    linkChat: (input) => runtime.pulseChats().link(input),
    roleOf: (sessionId) => runtime.pulseChats().roleOf(sessionId),
    setRole: (input) => runtime.pulseChats().setRole(input),
    isPinned: (sessionId) => runtime.pulseChats().isPinned(sessionId),
    leadMoveOf: (chat, lead, between) => runtime.pulseChats().leadMoveOf(chat, lead, between),
    deliverySession: (id) => runtime.pulseChats().deliverySession(id),
    liveSessionOf: (sessionId) => runtime.pulseLiveSessionOf(sessionId)
  } satisfies HqThreadsDeps['pulse']
}
