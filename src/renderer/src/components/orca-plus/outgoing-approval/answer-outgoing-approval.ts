import { translate } from '@/i18n/i18n'
import type { PulseApprovalOutcome } from '../../../../../shared/pulse-types'
import type { OutgoingApprovalChoice } from '../../../../../shared/outgoing-approval/outgoing-approval-options'
import type { HqPlusResult } from '../hq-plus/hq-plus-actions'

/** Custom build (hq-plus-instant): the owner's answer to a held call, taken only when main says so. */
export async function answerOutgoingApproval(
  draftId: string,
  outcome: PulseApprovalOutcome,
  editedText?: string,
  choice?: OutgoingApprovalChoice
): Promise<HqPlusResult> {
  const done = await window.api.outgoingApproval.decide(draftId, outcome, editedText, choice)
  // Why: a paired client has no such call and resolves nothing; never claim it decided.
  return done === true
    ? { ok: true }
    : {
        ok: false,
        message: translate(
          'auto.hqPlus.permissionDesktopOnly',
          'Answer this request in Orca on the desktop.'
        )
      }
}
