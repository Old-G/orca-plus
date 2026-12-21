// Custom build (auto-approve, owner 21.12): a call the gate lets pass is kept as an approved draft with an
// auto decision, so HQ still lists it; anything that fails here leaves the call on its card.
import type {
  OutgoingAction,
  OutgoingDraftCall
} from '../../../shared/outgoing-approval/outgoing-action'
import {
  autoApprovesOutgoing,
  orcaPlusAutoApprove,
  type OrcaPlusAutoApprove
} from '../../../shared/outgoing-approval/outgoing-auto-approve'
import { outgoingSentContext } from '../../../shared/outgoing-approval/outgoing-sent-context'
import type { PulseDraft } from '../../../shared/pulse-types'
import type { PulseDb } from '../pulse/pulse-db'

export type AutoApproveCheck = (action: OutgoingAction, call: OutgoingDraftCall) => boolean

function autoApproveCheck(
  check: AutoApproveCheck | undefined,
  action: OutgoingAction,
  call: OutgoingDraftCall
): boolean {
  try {
    return check?.(action, call) === true
  } catch (error) {
    console.warn('[outgoing-approval] auto-approve check failed; the call keeps its card:', error)
    return false
  }
}

/** True when the call may run without a card; its draft is then approved by this call. */
export function passesAutoApproved(
  db: PulseDb,
  check: AutoApproveCheck | undefined,
  action: OutgoingAction,
  call: OutgoingDraftCall,
  record: PulseDraft
): boolean {
  return autoApproveCheck(check, action, call) && journalAutoApproved(db, record)
}

function journalAutoApproved(db: PulseDb, record: PulseDraft): boolean {
  // Why: a call already decided (an owner's edit included) gets the answer it was given, not a bare pass.
  if (record.status !== 'pending') {
    return false
  }
  try {
    db.decideDraft(record.id, 'approved', undefined, {
      ...outgoingSentContext(record),
      autoApproved: true
    })
    return true
  } catch (error) {
    console.warn('[outgoing-approval] auto-approve failed; the call keeps its card:', error)
    return false
  }
}

/** The gate's `autoApprove` dep: the owner's switches read fresh on every call. */
export function autoApproveBySettings(
  readSettings: () => { orcaPlusAutoApprove?: Partial<OrcaPlusAutoApprove> | null }
): AutoApproveCheck {
  return (action, call) =>
    autoApprovesOutgoing(
      orcaPlusAutoApprove(readSettings()),
      action,
      typeof call.toolInput.command === 'string' ? call.toolInput.command : null
    )
}
