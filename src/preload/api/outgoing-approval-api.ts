// Custom build (outgoing-approval): the owner's answer to a held outgoing call. Renderer-only on purpose:
// agents reach the hook server and RPC, never this.
import type { PulseApprovalOutcome } from '../../shared/pulse-types'
import type {
  OutgoingApprovalChoice,
  OutgoingApprovalOptions
} from '../../shared/outgoing-approval/outgoing-approval-options'

export type OutgoingApprovalApi = {
  /** True once the answer is recorded. */
  decide: (
    draftId: string,
    outcome: PulseApprovalOutcome,
    editedText?: string,
    choice?: OutgoingApprovalChoice
  ) => Promise<boolean | undefined>
  /** Custom build (outgoing-venue): the choices the card offers. */
  options: (draftId: string) => Promise<OutgoingApprovalOptions>
  /** Custom build (hq-plus-side-blocks): settles a draft an agent added by hand (no held call). */
  settleAgentDraft: (draftId: string, outcome: 'approved' | 'rejected') => Promise<void>
  /** A phone's «Send via HQ» on this draft is on its way; asked before the Mac sends it too. */
  phoneDraftSending: (draftId: string) => Promise<boolean>
  /** Custom build (hq-phone-press): the phone's «Send via HQ» — a new chat in that workspace takes the
   *  draft while the phone keeps its permission, then the draft is settled. */
  sendPhoneDraft: (
    draftId: string,
    worktreeId: string,
    prompt: string,
    name: string
  ) => Promise<{ ok: true } | { ok: false; message: string }>
  /** Custom build (agent-permission): the owner's answer to a chat's go-ahead request; true once it is
   *  saved — Orca+ then carries it to that chat. `again` resends one the chat did not take. */
  answerPermission: (
    draftId: string,
    outcome: 'approved' | 'rejected' | 'again',
    text: string,
    hqPath: string | null
  ) => Promise<boolean | undefined>
}
