// Custom build (hq-waiting-replies): whether a chat took a turn of ours as it was sent. One that waited could
// be edited in the chat's queue, and it keeps its id.
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { structuredAgentSessionMessageSendMutation } from '../../../shared/agent-session/requests/structured-agent-session-send-mutation'

/** Until 31.12 a turn was sent behind the running one; receipts of those are still read. */
const SENT_AS = [undefined, 'queue-if-active'] as const

/** `fingerprint`: of the receipt, which also covers how the turn was sent. */
export function tookTurnAsSent(
  sessionId: string,
  operationId: string,
  body: AgentJournalMessageItem,
  fingerprint: string | null | undefined
): boolean {
  return SENT_AS.some(
    (delivery) =>
      structuredAgentSessionMessageSendMutation({
        sessionId,
        clientOperationId: operationId,
        expectedRuntimeFence: null,
        body,
        delivery
      }).envelope.payloadFingerprint === fingerprint
  )
}
