// Custom build (work-slots): the owner's own messages, by proof only. A chat opened together with its text
// carries no stamp of who typed it, so the call that opens it says so here.
import type { AgentJournalTypedBy } from '../../../shared/agent-session/journal/agent-journal-typed-by'

const KEPT = 200
const opened = new Set<string>()

export function typedByOwner(typedBy: AgentJournalTypedBy | undefined): boolean {
  return typedBy?.by === 'host' || (typedBy?.by === 'device' && typedBy.own !== false)
}

export function noteOwnerOpening(
  sessionId: string,
  typedBy: () => AgentJournalTypedBy | undefined
): void {
  try {
    if (!typedByOwner(typedBy())) {
      return
    }
  } catch (error) {
    // Why: only the counter reads it; the chat opens all the same.
    console.warn('[work-slots] who opened the chat was not noted:', error)
    return
  }
  opened.add(sessionId)
  if (opened.size > KEPT) {
    opened.delete(opened.values().next().value ?? sessionId)
  }
}

export function openedByOwner(sessionId: string): boolean {
  return opened.has(sessionId)
}
