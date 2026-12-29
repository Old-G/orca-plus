// Custom build (pulse-bell): the bell's inbox as the renderer sees it.
import type { IncomingReviewRequest, IncomingReviewResult } from '../../shared/hq-incoming-review'
import type { HqIntakeSelection } from '../../shared/hq-slack-intake'
import type {
  HqProjectLeadState,
  HqProjectSelection,
  HqCardParts,
  HqSendToProjectsResult,
  HqSendToProjectResult
} from '../../shared/hq-send-to-project'
import type { BrainStep } from '../../shared/hq-brain-step'
import type { SlackWatchCommand } from '../../shared/hq-intake-event'
import type { ReviewCommand } from '../../shared/hq-work-review'
import type { PulseBellInput } from '../../shared/pulse-bell'
import type { PulseInboxItem } from '../../shared/pulse-types'
import type { PulseBellChange } from '../../shared/pulse-bell-change'
import type { HqWaitingReplyPassResult } from '../../shared/hq-waiting-reply-bell'

export type PulseBellApi = {
  incomingReview?: (request: IncomingReviewRequest) => Promise<IncomingReviewResult>
  brainAvailable?: (room: string) => Promise<boolean>
  brainStep?: (
    room: string,
    workId: string,
    question: string,
    page: number
  ) => Promise<BrainStep | null>
  slackWork?: (
    input: SlackWatchCommand
  ) => Promise<'saved' | 'unavailable' | 'conflict' | 'confirmed' | 'uncertain'>
  boardGrant?: (id: string, pairedAt: number, allow?: boolean) => Promise<boolean>
  reviewWork?: (input: ReviewCommand) => Promise<boolean>
  list: () => Promise<PulseInboxItem[]>
  /** `refs`, `confirmedRef` (oge-actions): of the cards on screen; a folded one acts on the rows it showed. */
  markRead: (ids: string[], refs?: (string | null)[]) => Promise<void>
  markDone: (id: string, action?: string, confirmedRef?: string | null) => Promise<void>
  /** Only for the kinds the renderer owns (RENDERER_SYNCED_PULSE_BELL_KINDS). */
  syncKind: (kind: string, items: PulseBellInput[]) => Promise<void>
  /** Custom build (p1c-feed-delta): `change` — what the writes touched; absent from an older host. */
  onChanged: (callback: (change?: PulseBellChange) => void) => () => void
  /** Custom build (hq-reply-approve): hands a person's answer to the chat that waits for it. */
  /** `replyTs`: the answer the owner was shown; a newer one is not passed or skipped with it. */
  passWaitingReply: (
    waitingId: string,
    replyTs?: string,
    expectedSessionId?: string
  ) => Promise<HqWaitingReplyPassResult>
  /** `delivered` (router v3 T2b): the answer went to a chat by the owner's hand, not skipped;
   *  `to`: that chat's session id, null when the launch did not name it. */
  skipWaitingReply: (
    waitingId: string,
    replyTs?: string,
    delivered?: boolean,
    to?: string | null
  ) => Promise<void>
  /** Custom build (hq-slack-intake): a prompt into a native chat; `chat-closed` when it has no live session. */
  sendToChat: (
    sessionId: string,
    prompt: string,
    chosen?: HqIntakeSelection
  ) => Promise<
    HqWaitingReplyPassResult & {
      /** `routed`: the router's own send was taken; the card says so, no choice of the owner's. */
      intakeStatus?: 'pending' | 'rejected' | 'routed'
      /** Why the chat gave the message back, when that is known. */
      why?: string
      waitingFor?: string
      /** A pending send whose repeat with `check` only reads where it stands. */
      canCheck?: true
    }
  >
  prepareIntakeStart?: (
    worktreeId: string,
    prompt: string,
    chosen: HqIntakeSelection
  ) => Promise<
    | { prompt: string }
    | { sessionId: string; tabId?: string; recovered?: boolean }
    | { status: 'pending' | 'rejected' | 'remote' | 'routed'; waitingFor?: string; canCheck?: true }
    | null
  >
  /** The card to a project: its open lead takes it, else a new chat that leads the project. */
  sendIntakeToProject?: (slug: string, chosen: HqProjectSelection) => Promise<HqSendToProjectResult>
  /** The whole card to two or three projects; on a card already sent so, the named parts not sent yet. */
  sendIntakeToProjects?: (
    slugs: readonly string[],
    chosen: HqProjectSelection
  ) => Promise<HqSendToProjectsResult>
  /** Where each part stands; null for a card not sent to several. Sends nothing. */
  intakeCardParts?: (chosen: HqIntakeSelection) => Promise<HqCardParts | null>
  leaveIntakeCardPart?: (slug: string, chosen: HqIntakeSelection) => Promise<HqCardParts | null>
  /** What a press on each project would do now; opens and sends nothing. */
  projectLeadStates?: (
    slugs: readonly string[],
    chosen: HqIntakeSelection
  ) => Promise<HqProjectLeadState[]>
  /** Custom build (hq-intake-thread): a Slack thread whole for «To work» — its lines and links; null
   *  when Slack could not be read, or gave no message of `own`. `read`: those of `own` it holds whole. */
  intakeThread: (
    channel: string,
    threadTs: string,
    own: readonly string[]
  ) => Promise<{ lines: string[]; links: string[]; read: string[] } | null>
  /** Later on a «To work» card: a Notes line with the whole source. */
  keepIntakeInNotes: (
    itemId: string,
    project: string | null,
    note: string,
    confirmedRef?: string | null
  ) => Promise<{ ok: true } | { ok: false; error: string }>
  closeIntake: (
    itemId: string,
    /** `ok` (router v3 T9): «Close» on a card the router sent by itself — it stays with the chat that has
     *  it now and nothing is sent anywhere. */
    action: 'sent' | 'skipped' | 'cancelled' | 'ok',
    resolution: string,
    /** Custom build (hq-request-ledger): the chat that took it, so its thread stays with that chat. */
    sessionId?: string | null,
    confirmedRef?: string | null
  ) => Promise<void>
  /** Custom build (hq-router): a pasted Slack link becomes one routed «To work» card. */
  /** `existing`: the link is a message already marked with 👾 — its card is the one. */
  routeLink: (url: string) => Promise<{ ok: true; existing?: true } | { ok: false; error: string }>
  /** Whether the router sends by itself; rejects when it could not be saved. */
  setRouterMode: (mode: 'auto' | 'manual') => Promise<void>
  /** Whose grouping and address the incoming cards show; rejects when it could not be saved. */
  setRouterEngine: (engine: 'orca' | 'oge') => Promise<void>
  /** Custom build (hq-router T4): text pasted into «👾 Router» becomes one routed card. */
  routeText: (text: string) => Promise<{ ok: true } | { ok: false; error: string }>
}
