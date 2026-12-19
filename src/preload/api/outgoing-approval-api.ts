// Custom build (outgoing-approval): the owner's answer to a held outgoing call. Renderer-only on purpose:
// agents reach the hook server and RPC, never this.
import type { PulseApprovalOutcome } from '../../shared/pulse-types'
import type {
  OutgoingApprovalChoice,
  OutgoingApprovalOptions
} from '../../shared/outgoing-approval/outgoing-approval-options'

export type OutgoingApprovalApi = {
  decide: (
    draftId: string,
    outcome: PulseApprovalOutcome,
    editedText?: string,
    choice?: OutgoingApprovalChoice
  ) => Promise<void>
  /** Custom build (outgoing-footer): the footer and other choices the card offers. */
  options: (draftId: string) => Promise<OutgoingApprovalOptions>
  /** Custom build (hq-plus-side-blocks): settles a draft an agent added by hand (no held call). */
  settleAgentDraft: (draftId: string, outcome: 'approved' | 'rejected') => Promise<void>
  /** Custom build (agent-permission): the owner's answer to a chat's go-ahead request, saved and sent to
   *  that chat; true once it did, throws when it did not (the same press resends it). */
  answerPermission: (
    draftId: string,
    outcome: 'approved' | 'rejected',
    text: string,
    hqPath: string | null
  ) => Promise<boolean | undefined>
}
