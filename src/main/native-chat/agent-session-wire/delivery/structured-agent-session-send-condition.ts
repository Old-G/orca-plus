// Custom build (phone-admit): a text that may reach the agent only while something still holds, such as
// the pairing of the phone it came from. In memory: a restarted host hands over no earlier send by itself.
import type { SqlAgentSessionJournal } from '../../agent-session-journal/store/journal-sql-store'

const conditions = new Map<string, () => boolean>()
const hostEdits = new Map<string, () => void>()

/** `messageId`: the send's own id, also its queued card's. Null lets the text go like any other.
 *  `holds` throws while it cannot tell: a queued card then waits, and is not taken out.
 *  `onHostEdit`: told when the queued card was changed at this computer's own window. */
export function setSendCondition(
  messageId: string,
  holds: (() => boolean) | null,
  onHostEdit?: () => void
): void {
  if (holds && onHostEdit) {
    hostEdits.set(messageId, onHostEdit)
  } else {
    hostEdits.delete(messageId)
  }
  if (holds) {
    conditions.set(messageId, holds)
  } else {
    conditions.delete(messageId)
  }
}

export const noteHostEdit = (messageId: string): void => hostEdits.get(messageId)?.()

export const hasSendConditions = (): boolean => conditions.size > 0

/** Whether a queued card may never go any more. Throws while its condition cannot be read. */
export const sendLapsed = (messageId: string): boolean => conditions.get(messageId)?.() === false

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

/** Whether this chat has taken no message and none is on its way to the agent. */
export async function tookNoMessage(
  journal: Pick<SqlAgentSessionJournal, 'reads'>
): Promise<boolean> {
  // Why in this order: one accepted between the reads is then in the second.
  const unsettled = await journal.reads.input({ kind: 'unsettled-submissions' })
  const accepted = await journal.reads.input({ kind: 'accepted-submissions' })
  // Why the state too: a recorded text the agent was refused is in that list as well.
  return (
    unsettled.submissions.length === 0 &&
    !accepted.submissions.some((send) => send.dispatchState === 'accepted')
  )
}
