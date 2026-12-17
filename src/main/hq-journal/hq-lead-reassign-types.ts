import type { HqJournalInput, HqSession } from '../../shared/hq-journal'
import type { HqChatLinksResult, HqLeadReassignResult } from '../../shared/hq-chat-links'
import type { HqChatRole } from '../../shared/hq-chat-role'
import type { HqLiveSession } from '../../shared/hq-sessions'
import type { HqLeadMoveInput } from '../orca-plus/pulse/pulse-chat-lead-moves'
import type { HqCaller, HqCallerScope } from './hq-journal-rooms'
import type { HqLeadBatch } from './hq-lead-batch'
import type { HqPlanLead } from './hq-lead-plan-line'
import type { HqOldLeadCloseDeps } from './hq-lead-reassign-close'

export type HqLeadReassignDeps = {
  enabled: () => boolean
  scope: (caller: HqCaller) => Promise<HqCallerScope>
  pulse: {
    getSession: (sessionId: string) => HqSession | null
    listSessionsByAddress: (address: string) => HqSession[]
    /** Custom build (hq-handoff-parked, T7): the live end of a chat's handoff chain. */
    liveSessionOf?: (sessionId: string) => string
    deliverySession?: (sessionId: string) => string | null
    record: (inputs: HqJournalInput[]) => unknown
    roleOf: (sessionId: string) => HqChatRole | null
    setRole: (input: { sessionId: string; role: HqChatRole; at: number }) => void
  }
  chats: {
    links: () => HqChatLinksResult
    moveLead: (input: HqLeadMoveInput) => void
  }
  /** Custom build (hq-task-lock, D1): the chats holding a plan row (A3's lock); see hqReassignQuiet. */
  rowHolders?: () => readonly string[]
  /** The chats now; `tabOpen` tells an open chat from one in History. */
  live: () => Promise<HqLiveSession[]>
  /** True once the chat took the prompt, sent or queued. */
  deliver: (sessionId: string, prompt: string) => Promise<boolean>
  leadBatch?: HqLeadBatch
  /** Rewrites the `Lead chat:` lines naming `from` (in `only` of the plan files, when given);
   *  returns the plan files changed. */
  rewritePlans: (
    from: HqPlanLead,
    to: { address: string | null; sessionId: string },
    at: number,
    dryRun: boolean,
    only?: readonly string[]
  ) => Promise<string[]>
  now: () => number
  /** Custom build (hq-reassign-close, T4): closes the old Lead's tab after a whole team's move; absent —
   *  the tab is left (a host that cannot close tabs). */
  closeOldLead?: Omit<HqOldLeadCloseDeps, 'live' | 'now'>
}

export type HqLeadReassignRequest = {
  /** Absent or `none`: the chats in `chats` have no Lead. */
  from?: string
  /** Absent: the chat that runs the command. `none`: the chats have no Lead now (the undo of `--from none`). */
  to?: string
  /** Absent: every open chat under the old Lead. */
  chats?: readonly string[]
  /** Plan files (names in HQ/runs) whose Lead line moves even with `chats` — what an undo of a whole
   *  team's move gives back, so the plans the new Lead led before stay its own. */
  plans?: readonly string[]
  dryRun?: boolean
  /**
   * Custom build (hq-handoff-once, owner 27.11): the sweep's Lead handover tells the old Lead itself to
   * stop; the notice of each reassign woke it again and kept it working beside the new Lead.
   */
  quietOldLead?: boolean
  /** Custom build (hq-reassign-close, T4): `--keep-old` — the old Lead's tab stays open. The sweep's
   *  handover passes it too: it closes the old Lead itself, after its own grace. */
  keepOld?: boolean
}

export type HqLeadReassign = {
  reassign: (caller: HqCaller, request: HqLeadReassignRequest) => Promise<HqLeadReassignResult>
}
