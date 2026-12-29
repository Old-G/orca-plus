// Custom build (phone-admit): a text that may reach the agent only while something still holds, such as
// the pairing of the phone it came from. In memory: a restarted host hands over no earlier send by itself.
import type { SqlAgentSessionJournal } from '../../agent-session-journal/store/journal-sql-store'

const conditions = new Map<string, () => boolean>()

/** `messageId`: the send's own id, also its queued card's. Null lets the text go like any other. */
export function setSendCondition(messageId: string, holds: (() => boolean) | null): void {
  if (holds) {
    conditions.set(messageId, holds)
  } else {
    conditions.delete(messageId)
  }
}

/** Whether every condition on the texts this submission carries holds; ask right before the handover.
 *  A queue gives its card a new submission id, and «Send all» puts several cards into one. */
export async function sendConditionOf(
  journal: Pick<SqlAgentSessionJournal, 'queuedMessages'>,
  submissionId: string
): Promise<() => boolean> {
  const own: string[] = []
  for (const id of conditions.keys()) {
    if (
      id === submissionId ||
      (await journal.queuedMessages.get(id))?.consumedAs === submissionId
    ) {
      own.push(id)
    }
  }
  return () =>
    own.every((id) => {
      try {
        return conditions.get(id)?.() ?? true
      } catch {
        return false
      }
    })
}
