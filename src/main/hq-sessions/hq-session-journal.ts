// Custom build (hq-plus-sessions): what the dispatcher needs from Orca+, and how it writes its
// moves into the HQ+ journal — one row per move, deduplicated so a repeated sweep adds nothing.
import { createHash } from 'node:crypto'
import {
  HQ_JOURNAL_ALL_ROOMS,
  HQ_JOURNAL_KIND,
  HQ_JOURNAL_MAX_LIMIT,
  hqJournalTitle,
  type HqChatSendResult,
  type HqJournalEntry,
  type HqJournalInput,
  type HqJournalQuery,
  type HqJournalRecordResult,
  type HqSession,
  type HqSessionInput
} from '../../shared/hq-journal'
import {
  HQ_SESSION_SOURCE,
  type HqDispatchDecision,
  type HqDispatcherCleanupMode,
  type HqLiveSession,
  type HqSessionDispatchMode
} from '../../shared/hq-sessions'
import type { HqBackgroundChatLaunch } from '../hq-today/hq-background-chat'
import type { HqCaller } from '../hq-journal/hq-journal-rooms'
import type { HqPlanLeadRef } from '../hq-journal/hq-lead-plan-line'

export type HqHandoffOfferRef = {
  id: string
  /** The chat that wrote the handoff; null when the offer does not say. */
  sessionId: string | null
  raisedAt: number
  /** Custom build (hq-handoff-auto): that chat is stopped on a limit now. */
  limitStopped: boolean
}

export type HqSessionsDeps = {
  mode: () => HqSessionDispatchMode
  /** The HQ+ journal switch; off, nothing is recorded or acted on. */
  enabled: () => boolean
  /** Custom build (hq-handoff-auto): handoffs start their successor whatever the mode and the journal switch. */
  autoHandoff: () => boolean
  /** The room a project belongs to. */
  roomOf: (project: string) => Promise<string>
  /** How the dispatcher itself calls the thread tools: as HQ+, which may reach every room. */
  dispatcherCaller: () => HqCaller
  pulse: {
    list: (query: HqJournalQuery) => HqJournalEntry[]
    record: (inputs: readonly HqJournalInput[]) => HqJournalRecordResult
    noteSessions: (inputs: readonly HqSessionInput[]) => number
    getSession: (sessionId: string) => HqSession | null
    /** Custom build (hq-chat-roles): a chat that could not be prepared gives its thread back. */
    releaseAddress: (sessionId: string, address: string, at: number) => boolean
    /** TR1: the chat that dispatched work to a new thread started its chat. */
    linkChat?: (input: {
      sessionId: string
      parentSessionId: string
      via: 'launch'
      at: number
    }) => void
  }
  /** HX T1 (owner 10.12): why a chat may not close now (its subagents still run); the host's roster when absent. */
  subagentsHold?: (sessionId: string) => string | null
  /** Every chat now; the context share is read only for chats on `addresses`. */
  live: (addresses?: readonly string[]) => Promise<HqLiveSession[]>
  /** Custom build (hq-chat-pin): write or take back the owner's pin. */
  pinChat?: (sessionId: string, pinned: boolean) => void
  /** `orca chat send`: into the thread's chat, bringing a closed one back. */
  send: (caller: HqCaller, message: { address: string; text: string }) => Promise<HqChatSendResult>
  /** Where a new chat for the project opens: the old chat's workspace when given and still there. */
  workspaceFor: (
    project: string,
    worktreeId: string | null
  ) => Promise<{ worktreeId: string; name: string } | null>
  launch: (worktreeId: string) => Promise<HqBackgroundChatLaunch>
  limit: (sessionId: string) => Promise<boolean>
  nameChat: (sessionId: string, name: string) => Promise<void>
  deliver: (sessionId: string, prompt: string) => Promise<boolean>
  offers: () => readonly HqHandoffOfferRef[]
  /** Custom build (T19): looks for a fresh handoff in these chats, whose turn is over; it joins `offers`. */
  findHandoffs?: (chats: readonly HqLiveSession[]) => Promise<void>
  /** `skipped`: another start of the same handoff is under way or done — no failure. */
  startHandoff: (
    offerId: string
  ) => Promise<{ ok: true } | { ok: false; error: string; skipped?: true }>
  /**
   * Custom build (hq-handoff-once, owner 27.11): the successor did not start by itself, and why; the
   * owner's «New session» card shows only then.
   */
  handoffNotStarted?: (offerId: string, why: string) => void
  /** Custom build (hq-lead-handover, T2): the `Lead chat:` lines of the plans. */
  planLeads: () => Promise<readonly HqPlanLeadRef[]>
  /** The chat that started `sessionId` with `orca agent launch`; null when none did. */
  launchedBy: (sessionId: string) => string | null
  /** `orca hq reassign --from <old> --to <new>`: the old Lead's chats and held messages go to the new one. */
  reassignLead: (
    from: string,
    to: string,
    chats?: readonly string[],
    /** Custom build (hq-handoff-once): the old Lead is not told — the handover tells it to stop. */
    quietOldLead?: boolean
  ) => Promise<{ ok: true; moved: number } | { ok: false; error: string }>
  /** Closes the chat's tab like the tab's ×; it stays in History. Custom build (hq-smart-close): `recorded` —
   *  the caller writes the journal's close row itself, so the close writes no «a new chat took … over». */
  closeChat: (
    sessionId: string,
    worktreeId: string | null,
    options?: { recorded?: boolean }
  ) => Promise<boolean>
  /** Custom build (hq-close-keeps-messages, T2c): why the chat stays open for its queue; null when nothing waits. */
  queueHold?: (sessionId: string) => Promise<string | null>
  /** Custom build (T15): reports held for this Lead; null, or absent, when not read — then it stays open. */
  reportsHeld?: (session: HqLiveSession) => boolean | null
  /** Custom build (hq-dispatcher-cleanup, A5): the sweep's own closes; absent, it closes nothing. */
  cleanupMode?: () => HqDispatcherCleanupMode
  /** The live chats on a plan row (row holders followed through their handoffs); null when unknown. */
  planRowChats?: () => ReadonlySet<string> | null
  /** Custom build (hq-organism, B1): of those, the chats whose every row is DONE in its plan; null when unknown. */
  doneRowChats?: () => Promise<ReadonlySet<string> | null>
  /** Custom build (hq-chain-parent, C5): «T6: <last Ход line>» of the plan row the chat held; null when unknown. */
  doneRowNote?: (sessionId: string) => Promise<string | null>
  /** Who launched the chat with `orca agent launch`, and when; null for a chat the owner opened. */
  launchOf?: (sessionId: string) => { by: string; at: number } | null
  /** The chat its reports go to now: a moved chat's new Lead, a handed-off Lead's successor. */
  reportLeadOf?: (sessionId: string) => string | null
  /** The chat that leads now in place of `sessionId`, itself when nobody took over; null when that is not clear. */
  leadSuccessorOf?: (sessionId: string) => string | null
  /** Custom build (hq-smart-close, Codex 07.12 r2): the chat a session's handoffs led to, itself when none. */
  liveSessionOf?: (sessionId: string) => string
  /** Custom build (T29 23.12): another chat may go on with it. A cheap first look, no proof: whether that chat
   *  is open and works is read later. */
  wentOn?: (sessionId: string) => boolean
  /** Custom build (T2f 22.12): a chat was ever on this thread, listed now or not. */
  threadExists?: (address: string) => boolean
  /** Custom build (hq-owner-autoclose, T1): the chat's whole last reply from its own journal and when it
   *  ended; null when unreadable or when a newer prompt follows it. The report row keeps only a short cut. */
  lastReply?: (sessionId: string) => Promise<{ text: string; at: number } | null>
  /** Custom build (T23 23.12): of these chats, those the owner opened himself. */
  ownerOpened?: (sessionIds: readonly string[]) => Promise<ReadonlySet<string>>
  /** When the owner last had the chat in front of him. */
  seenAt?: (sessionId: string) => number
  /** Custom build (hq-cold-handoff, L3): a message to a quiet, full chat starts a new chat instead. */
  coldChatHandoff?: () => boolean
  /** The chat's context tokens in use; null when unknown or slow. */
  contextTokens?: (sessionId: string) => Promise<number | null>
  /** Brings the journal up to date (finished turns become reports). */
  sync: () => Promise<void>
  now: () => number
  log: (message: string) => void
  /** Custom build (T17a): why the sweep left a chat open, for the owner's log file. */
  held?: (sessionId: string, label: string, why: string | null) => void
}

/** A short stable key for a piece of work, so the same work queued twice is one row. */
export function hqWorkKey(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 12)
}

export function describeHqDispatch(decision: HqDispatchDecision): string {
  switch (decision.kind) {
    case 'continue':
      return `continue ${decision.address} in its chat — ${decision.why}`
    case 'new':
      return `open a new chat for ${decision.address}${decision.seedFrom ? ' seeded from the last one' : ''} — ${decision.why}`
    case 'queue':
      return `queue the work for ${decision.address} — ${decision.why}`
  }
}

export type HqSessionJournal = ReturnType<typeof createHqSessionJournal>

export function createHqSessionJournal(deps: Pick<HqSessionsDeps, 'pulse' | 'roomOf'>) {
  const row = (input: Omit<HqJournalInput, 'source' | 'replyTo' | 'personId'>): HqJournalInput => ({
    ...input,
    personId: null,
    replyTo: null,
    source: HQ_SESSION_SOURCE
  })

  // Custom build (pulse-hot-indexes): the row by its key — reading this source's newest rows to find
  // it cost a 500-row read per call, and missed a row older than them.
  const recorded = (dedupeKey: string): HqJournalEntry | null =>
    deps.pulse.list({ source: HQ_SESSION_SOURCE, dedupeKey, limit: 1 })[0] ?? null

  return {
    row,
    recorded,
    /** Custom build (hq-lead-handover, T2): when a Lead's chats moved, kept in memory too — the journal list
     *  is capped, and a row aged out of it must not restart the grace. */
    movedAt: new Map<string, number>(),
    /** Custom build (hq-close-keeps-messages, T2c): the chats that stay open for their queue, and until when the sweep leaves them out. */
    queueHeldUntil: new Map<string, number>(),
    /** Questions to the owner still open (`chat.report` needing `owner:*`). */
    unreviewed: (): number =>
      deps.pulse.list({
        kind: HQ_JOURNAL_KIND.chatReport,
        needs: 'owner',
        status: 'open',
        limit: HQ_JOURNAL_MAX_LIMIT
      }).length,
    lastReport: (sessionId: string): HqJournalEntry | null =>
      deps.pulse.list({
        kind: HQ_JOURNAL_KIND.chatReport,
        sessionId,
        withoutOwnerCards: true,
        limit: 1
      })[0] ?? null,
    /** Report mode: what the dispatcher would do, once per key. */
    async plan(
      title: string,
      project: string | null,
      address: string | null,
      dedupeKey: string
    ): Promise<string | null> {
      const known = recorded(dedupeKey)
      if (known) {
        return known.id
      }
      deps.pulse.record([
        row({
          workspace: project ? await deps.roomOf(project) : HQ_JOURNAL_ALL_ROOMS,
          kind: HQ_JOURNAL_KIND.sessionPlan,
          project,
          address,
          sessionId: null,
          title: hqJournalTitle(`Would ${title}`),
          needs: 'nobody',
          status: 'done',
          refKind: null,
          refId: null,
          dedupeKey
        })
      ])
      return recorded(dedupeKey)?.id ?? null
    }
  }
}
