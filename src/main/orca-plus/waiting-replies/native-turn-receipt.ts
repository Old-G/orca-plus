// Custom build (hq-waiting-replies): how a turn of ours was sent, read back from its receipt. The receipt's
// fingerprint covers the words and the way they were sent; the words of one that waited could be edited in
// the chat's queue, and it keeps its id.
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { structuredAgentSessionMessageSendMutation } from '../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { AgentTurnDelivery } from '../../runtime/orchestration/turn-delivery/send-agent-turn'

const WAYS: readonly AgentTurnDelivery[] = ['now', 'queue']

/** Null when the receipt is of other words. */
function sentAs(
  sessionId: string,
  operationId: string,
  body: AgentJournalMessageItem,
  fingerprint: string | null | undefined
): AgentTurnDelivery | null {
  const way = WAYS.find(
    (delivery) =>
      structuredAgentSessionMessageSendMutation({
        sessionId,
        clientOperationId: operationId,
        expectedRuntimeFence: null,
        body,
        delivery: delivery === 'queue' ? 'queue-if-active' : undefined
      }).envelope.payloadFingerprint === fingerprint
  )
  return way ?? null
}

/** Whether a chat took a turn in the words it was sent in; `fingerprint` is of the receipt. */
export function tookTurnAsSent(...turn: Parameters<typeof sentAs>): boolean {
  return sentAs(...turn) !== null
}

/** How an earlier try of this send went, or null when there was none. The host answers a retry only if it is
 *  sent the same way, and the chat's agent or this build may be another by then. */
export async function earlierDelivery(
  host: StructuredAgentSessionHost,
  sessionId: string,
  operationId: string,
  body: AgentJournalMessageItem
): Promise<AgentTurnDelivery | null> {
  const proof = await host.deps.store
    .readCommandReceipt({ kind: 'global' }, operationId)
    // Why: the host reads it again for the send and answers for the failure itself.
    .catch(() => null)
  return proof?.verdict === 'readable'
    ? sentAs(sessionId, operationId, body, proof.receipt.fingerprint)
    : null
}
