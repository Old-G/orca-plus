import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { HqThreadsDeps } from './hq-journal-threads'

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
    workChain: (id, planned) => runtime.pulseChats().workChain(id, planned),
    liveSessionOf: (sessionId) => runtime.pulseLiveSessionOf(sessionId)
  } satisfies HqThreadsDeps['pulse']
}
