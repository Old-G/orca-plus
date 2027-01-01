// Custom build (auto-approve, owner 21.12): a call the gate lets pass is kept as an approved draft with an
// auto decision, so HQ still lists it; anything that fails here leaves the call on its card.
import type {
  OutgoingAction,
  OutgoingDraftCall
} from '../../../shared/outgoing-approval/outgoing-action'
import {
  autoApprovesCall,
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

/** True when the call runs without a card: this submit auto-approves its new draft, or an earlier one did. */
export function passesAutoApproved(
  db: PulseDb,
  check: AutoApproveCheck | undefined,
  action: OutgoingAction,
  call: OutgoingDraftCall,
  record: PulseDraft,
  created: boolean
): boolean {
  if (!created) {
    // Why: a retry of a call already auto-approved must not become an owner's `allow` with a cut preview.
    return record.status === 'approved' && wasAutoApproved(db, record.id)
  }
  return autoApproveCheck(check, action, call) && journalAutoApproved(db, record)
}

export function wasAutoApproved(db: PulseDb, draftId: string): boolean {
  return db.listDecisions({ kind: 'approval', draftId }).some((d) => d.source === 'auto')
}

/** `judgedWhy`: the model that read it said why it may pass. */
export function journalAutoApproved(db: PulseDb, record: PulseDraft, judgedWhy?: string): boolean {
  if (record.status !== 'pending') {
    return false
  }
  try {
    db.decideDraft(record.id, 'approved', undefined, {
      ...outgoingSentContext(record),
      autoApproved: true,
      ...(judgedWhy ? { judgedWhy } : {})
    })
    return true
  } catch (error) {
    console.warn('[outgoing-approval] auto-approve failed; the call keeps its card:', error)
    return false
  }
}

/** The gate's `autoApprove` dep: the owner's switches read fresh on every call. In a chat he moved a
 *  message of (`moved`), messages to people keep their card whatever the switch says. */
export function autoApproveBySettings(
  readSettings: () => { orcaPlusAutoApprove?: Partial<OrcaPlusAutoApprove> | null },
  moved: (call: OutgoingDraftCall) => boolean
): AutoApproveCheck {
  return (action, call) => {
    const settings = orcaPlusAutoApprove(readSettings())
    return (
      autoApprovesCall({ ...settings, holdMessages: true }, action, call) ||
      (autoApprovesCall(settings, action, call) && !moved(call))
    )
  }
}
