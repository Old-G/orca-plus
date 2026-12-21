import { isDeepStrictEqual } from 'node:util'
import type { OutgoingDraftCall } from '../../../shared/outgoing-approval/outgoing-action'
import type { PulseDraft } from '../../../shared/pulse-types'

/** A re-submitted call that is not the one its draft holds. */
export function differsFromHeld(record: PulseDraft, call: OutgoingDraftCall): boolean {
  return (
    !record.call ||
    record.call.toolName !== call.toolName ||
    record.call.cwd !== call.cwd ||
    record.call.agentSessionId !== call.agentSessionId ||
    !isDeepStrictEqual(record.call.toolInput, call.toolInput)
  )
}
