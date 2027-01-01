// Custom build (pulse): orca-plus-pulse.db — one entry point over the record modules, for the
// RPC, the CLI and the HQ mirror to share.
/* eslint-disable max-lines -- Why: one entry point over every pulse record module, one line per method; split when it next grows */
import { routerExplain } from './pulse-router-explain'
import { pulseCachedReads } from './pulse-read-cache'
import {
  anchorHintOf,
  freshAnchorHint,
  recordAnchorHint,
  type HqAnchorHint
} from './pulse-router-anchor-hint'
import { routerDispatch, type HqDispatch } from './pulse-router-dispatch'
import type { HqAnchorLookup } from './pulse-router-anchor'
import type { HqRouteExplainResult } from '../../../shared/hq-route-explain'
import { basename, join, resolve } from 'node:path'
import type {
  PulseApprovalOutcome,
  PulseDecision,
  PulseDecisionInput,
  PulseDraftInput,
  PulseDraftStatus,
  PulseInboxInput,
  PulsePersonInput,
  PulseWaitingFilter,
  PulseWaitingInput,
  PulseWaitingPatch,
  PulseWaitingReply,
  PulseWaitingStatus
} from '../../../shared/pulse-types'
import type { OutgoingSentContext } from '../../../shared/outgoing-approval/outgoing-sent-context'
import { pulseChats } from './pulse-chat-links'
import { intake } from './pulse-intake'
import { pulseWorks } from './pulse-works'
import type { HqWorkDonePress } from '../../../shared/hq-work-done'
import { acceptWork, returnWork } from './pulse-work-done'
import { pulseWorkStages } from './pulse-work-stages'
import { clickUpChecks } from './pulse-clickup-checks'
import { pulseChatEvents } from './pulse-chat-events'
import { pulseOwnerAsksSeen } from './pulse-owner-asks-seen'
import { linkWaitingAnswer } from './pulse-ledger-answer'
import { pulseLedgerShadow } from './pulse-ledger-answer-shadow'
import {
  ingestLedgerSignal,
  lastLedgerDirection,
  listLedgerConversations,
  setLedgerGuess,
  type HqLedgerGuess
} from './pulse-ledger'
import { listLedgerCards, settleLedgerMessage } from './pulse-ledger-cards'
import { forgetLedgerMail, type HqMailForgetResult } from './pulse-ledger-forget'
import { approvalSendConfirmed, recordAgentSend, type HqAgentSend } from './pulse-sent'
import { hqSentPlaceKey, recordSentInLedger } from './pulse-outbox'
import { setConversationChat, setConversationChatIfNone } from './pulse-ledger-chat'
import { pulseAttribution } from './pulse-attribution-api'
import { slackPeerName, slackSourceMessage } from './pulse-ledger-rows'
import { listOpenLedgerConversations } from './pulse-ledger-open'
import {
  closeLedgerConversation,
  listLedgerFeed,
  listLedgerOpenKeys,
  listLedgerUnsent,
  setLedgerProject
} from './pulse-ledger-feed'
import type { HqLedgerSignal } from '../../../shared/hq-ledger'
import { PulseCore, type PulseClock } from './pulse-core'
import { pulseRetention } from './pulse-retention'
import { pulseChatRetentionRuns } from './pulse-chat-retention-runs'
import {
  decideDraft,
  chatMovedMessage,
  listDecisions,
  listPhonePermissions,
  listUndeliveredPermissions,
  logDecision,
  setDecisionContext,
  setDecisionContextNotified,
  setDecisionMirror,
  type PhoneDecision,
  type PulseDecisionListOptions
} from './pulse-decisions'
import {
  abandonDraft,
  addDraft,
  draftOwnerPost,
  getDraft,
  listDrafts,
  listDraftsTouching,
  markDraftDelivery,
  noteDraftOwnerPost,
  type DraftOwnerPost
} from './pulse-drafts'
import {
  latestEventSeq,
  listEventsSince,
  listWaitingReplyClaims,
  pruneEvents
} from './pulse-events'
import { listFeed, listFeedWithoutPost, pruneFeed, setFeedPosts, upsertFeed } from './pulse-feed'
import type { HqFeedItem, HqFeedQuery } from '../../../shared/hq-feed'
import {
  addInboxItem,
  getInboxItem,
  markInboxDone,
  setInboxBody,
  markInboxRead,
  syncInboxKind,
  type ListInboxOptions
} from './pulse-inbox'
import { partHoldsRow, refuseHeldClose } from './pulse-card-parts'
import { reopenInboxCard, setInboxCard } from './pulse-inbox-card'
import {
  countJournal,
  getJournalEntry,
  journalActivity,
  countJournalBySource,
  recordJournal
} from './pulse-journal'
import { releaseJournalAddress } from './pulse-journal-release'
import {
  getSession,
  listSessionsByAddress,
  listRecentSessions,
  listWorktreeSessions,
  listSessionsByProject,
  noteSessions,
  releaseSessionAddress
} from './pulse-sessions'
import type { HqJournalInput, HqJournalQuery, HqSessionInput } from '../../../shared/hq-journal'
import { getPerson, listPeople, upsertPerson } from './pulse-people'
import { pulseRouter } from './pulse-router'
import { pulseOutgoingRules } from './pulse-outgoing-rules'
import { replaceLedgerDmRules, type HqLedgerDmRule } from './pulse-ledger-dm-rules'
import {
  addWaiting,
  closeWaiting,
  reopenWaiting,
  getWaiting,
  listWaitings,
  markWaitingReplyDelivered,
  moveOpenWaitingsToChat,
  recordWaitingReply,
  updateWaiting
} from './pulse-waitings'

export const PULSE_DB_FILE = 'orca-plus-pulse.db'

// Why (C2 bug 8): a dev copy (`pnpm dev` always sets ORCA_DEV_USER_DATA_PATH) must never open the installed
// Orca+'s database — its waitings, journal and cards are the owner's real ones.
const INSTALLED_PROFILE_DIR = 'orca-plus'

export function pulseDbPath(userDataPath: string, env: NodeJS.ProcessEnv = process.env): string {
  if (env.ORCA_DEV_USER_DATA_PATH && basename(resolve(userDataPath)) === INSTALLED_PROFILE_DIR) {
    throw new Error(
      `A dev build must not open the installed Orca+ pulse database (${userDataPath}); give it its own profile with ORCA_DEV_USER_DATA_PATH.`
    )
  }
  return join(userDataPath, PULSE_DB_FILE)
}

export class PulseDb {
  private readonly core: PulseCore
  /** Custom build (hq-ledger-answers): what the ledger keeps in shadow, to compare with the readers. */
  readonly ledgerShadow = pulseLedgerShadow(() => this.core)
  /** Custom build (hq-attribution-log): guesses about conversations beside the owner's choices. */
  readonly attribution = pulseAttribution(() => this.core)
  /** Custom build (hq-plus-chat-tree): handoff chains and which chat started which. */
  readonly chats = pulseChats(() => this.core)
  /** Custom build (hx-work-card): one card per Lead plan, in the shade — read and rebuilt, never acted on. */
  readonly intake = intake(() => this.core)
  readonly works = pulseWorks(() => this.core)
  /** Custom build (hq-work-stages): the stage of each task, append-only. */
  readonly workStages = {
    ...pulseWorkStages(() => this.core),
    accept: (tasks: readonly HqWorkDonePress[]) => acceptWork(this.core, tasks),
    takeBack: (acceptedIds: readonly number[]) => returnWork(this.core, acceptedIds)
  }
  readonly clickUpChecks = () => clickUpChecks(this.core)
  /** Custom build (hq-router): what the 👾 router reads — crumbs, bound threads, an author's chats. */
  readonly router = pulseRouter(() => this.core)
  /** Custom build (HX T2c): the owner's «Always for this» rules from Approve cards. */
  readonly outgoingRules = pulseOutgoingRules(() => this.core)
  /** Router v4 T2: the append-only log of what happened to each chat. */
  readonly chatEvents = pulseChatEvents(() => this.core)
  /** Custom build (owner-asks): the answers the owner has read. */
  readonly ownerAsksSeen = pulseOwnerAsksSeen(() => this.core)
  /** Custom build (T10 pulse-retention): 30 days kept; the first prune backs up, then VACUUM. */
  readonly retention = pulseRetention(() => this.core)
  /** Custom build (chat-retention): the log of the 14-day chat deletion. */
  readonly chatRetention = pulseChatRetentionRuns(() => this.core)
  // Custom build (pulse-read-cache): main polls inbox/journal every minute; reread only after a write.
  private readonly cachedReads = pulseCachedReads(() => this.core)
  // Router v4 T1: `orca hq route explain` — one 👾's chain, read only.
  readonly routerExplain = (key: string): HqRouteExplainResult => routerExplain(this.core, key)
  // Router v4 T3b: the anchor resolver as a hint for each 👾, in the chat event log; the route is unchanged.
  readonly routerAnchor = {
    hint: (lookup: HqAnchorLookup, at: number): HqAnchorHint | null =>
      recordAnchorHint(this.core, lookup, at),
    of: (channel: string, ts: string): HqAnchorHint | null => anchorHintOf(this.core, channel, ts),
    fresh: (lookup: HqAnchorLookup, at: number): HqAnchorHint | null =>
      freshAnchorHint(this.core, lookup, at),
    // Router v4 T4: the dispatcher's call on a hint — send by the anchor or leave the card.
    dispatch: (
      hint: HqAnchorHint | null,
      answer: { at: number; venue: 'dm' | 'group' | 'channel' }
    ): HqDispatch => routerDispatch(this.core, hint, answer)
  }

  constructor(path: (string & {}) | ':memory:', clock: Partial<PulseClock> = {}) {
    this.core = new PulseCore(path, clock)
  }

  boardGrant(device: string, pairedAt: number, allow?: boolean): string | null {
    const db = this.core.db
    if (allow === true) {
      db.prepare('INSERT OR REPLACE INTO hq_phone_access VALUES (?,?,?)').run(
        device,
        pairedAt,
        this.core.clock.newId()
      )
    } else if (allow === false) {
      db.prepare('DELETE FROM hq_phone_access WHERE device=? AND paired_at=?').run(device, pairedAt)
    }
    const grant = db
      .prepare('SELECT grant_id FROM hq_phone_access WHERE device=? AND paired_at=?')
      .get(device, pairedAt)?.grant_id
    return typeof grant === 'string' ? grant : null
  }

  upsertPerson(input: PulsePersonInput) {
    return upsertPerson(this.core, input)
  }
  getPerson(id: string) {
    return getPerson(this.core, id)
  }
  listPeople(query?: string) {
    return listPeople(this.core, query)
  }

  addWaiting(input: PulseWaitingInput) {
    return addWaiting(this.core, input)
  }
  getWaiting(id: string) {
    return getWaiting(this.core, id)
  }
  updateWaiting(id: string, patch: PulseWaitingPatch) {
    return updateWaiting(this.core, id, patch)
  }
  closeWaiting(id: string, status: Exclude<PulseWaitingStatus, 'open'>, resolution?: string) {
    return closeWaiting(this.core, id, status, resolution)
  }
  reopenWaiting(id: string) {
    return reopenWaiting(this.core, id)
  }
  listWaitings(filter?: PulseWaitingFilter) {
    return listWaitings(this.core, filter)
  }
  recordWaitingReply(id: string, reply: PulseWaitingReply) {
    const replied = recordWaitingReply(this.core, id, reply)
    // Custom build (hq-ledger-answer-dedup): the answer's conversation takes the waiting's project.
    if (replied) {
      linkWaitingAnswer(this.core, id, reply.ts)
    }
    return replied
  }
  markWaitingReplyDelivered(id: string, replyTs?: string, skipped?: boolean, to?: string) {
    return markWaitingReplyDelivered(this.core, id, replyTs, skipped, to)
  }
  ingestLedgerSignal(signal: HqLedgerSignal) {
    return ingestLedgerSignal(this.core, signal)
  }

  /** Custom build (hq-request-ledger): a message an agent sent, read from its call's result. */
  recordAgentSend(send: HqAgentSend) {
    return recordAgentSend(this.core, send)
  }

  /** Custom build (hq-request-ledger): a project's open conversations, for its card. */
  listOpenLedgerConversations(project: string) {
    return listOpenLedgerConversations(this.core, project)
  }

  /** Custom build (approve-slack-names): a Slack member or DM id named from the ledger. */
  slackPeerName(id: string): string | null {
    return slackPeerName(this.core, id)
  }

  /** Custom build (hq-approve-source): the Slack line a held reply answers. */
  slackSourceMessage(channel: string, threadTs: string | null) {
    return slackSourceMessage(this.core, channel, threadTs)
  }

  setConversationChat(key: string, sessionId: string): void {
    setConversationChat(this.core, key, sessionId)
  }

  setConversationChatIfNone(key: string, sessionId: string): void {
    setConversationChatIfNone(this.core, key, sessionId)
  }

  listLedgerConversations(since?: number) {
    return listLedgerConversations(this.core, since)
  }

  lastLedgerDirection(key: string) {
    return lastLedgerDirection(this.core, key)
  }

  setLedgerGuess(conversationId: string, guess: HqLedgerGuess): void {
    setLedgerGuess(this.core, conversationId, guess)
  }

  /** Custom build (google-disconnect-forget): mail threads' text gone, every one or the quiet ones. */
  forgetLedgerMail(before?: number): HqMailForgetResult {
    return forgetLedgerMail(this.core, before)
  }

  settleLedgerMessage(ts: string): void {
    settleLedgerMessage(this.core, ts)
  }

  listLedgerCards(since: number) {
    return listLedgerCards(this.core, since)
  }

  listLedgerFeed(since: number) {
    return listLedgerFeed(this.core, since)
  }

  setLedgerProject(key: string, project: string): void {
    setLedgerProject(this.core, key, project)
  }

  replaceLedgerDmRules(rules: readonly HqLedgerDmRule[]): boolean {
    return replaceLedgerDmRules(this.core, rules)
  }

  listLedgerOpenKeys(reader: string): string[] {
    return listLedgerOpenKeys(this.core, reader)
  }

  closeLedgerConversation(key: string): boolean {
    return closeLedgerConversation(this.core, key)
  }

  listLedgerUnsent(key: string, limit: number) {
    return listLedgerUnsent(this.core, key, limit)
  }

  /** The raw row, for tests and the replay script. */
  getWaitingRecord(id: string): Record<string, unknown> {
    return (this.core.db.prepare('SELECT * FROM waitings WHERE id = ?').get(id) ?? {}) as Record<
      string,
      unknown
    >
  }

  moveOpenWaitingsToChat(fromSessionId: string, toSessionId: string) {
    return moveOpenWaitingsToChat(this.core, fromSessionId, toSessionId)
  }

  addDraft(input: PulseDraftInput) {
    return addDraft(this.core, input)
  }
  getDraft(id: string) {
    return getDraft(this.core, id)
  }
  listDrafts(status?: PulseDraftStatus) {
    return listDrafts(this.core, status)
  }
  listDraftsTouching(ids: readonly string[], updatedSince?: number) {
    return listDraftsTouching(this.core, ids, updatedSince)
  }
  decideDraft(
    id: string,
    outcome: PulseApprovalOutcome,
    editedBody?: string,
    sentContext?: OutgoingSentContext | null,
    phone?: PhoneDecision
  ) {
    return decideDraft(this.core, id, outcome, editedBody, sentContext ?? null, phone)
  }
  /** The ledger half of an approval whose decideDraft left it to the caller. */
  recordDecisionSent(decision: PulseDecision) {
    if (decision.outcome === 'rejected' || !hqSentPlaceKey(decision.sentContext ?? null)) {
      return
    }
    // Why the receipt check: the send's own result may have come first; this row would be a second copy.
    if (!approvalSendConfirmed(this.core, decision.id)) {
      recordSentInLedger(this.core, decision, decision.sentContext ?? null)
    }
  }
  /** decideDraft for a held hook call. Why the ledger later: the hook's answer goes out on this tick's
   *  microtasks, and the ledger row can take seconds on a busy pulse.db. */
  decideHeldDraft(...args: Parameters<PulseDb['decideDraft']>) {
    const [id, outcome, editedBody, sentContext, phone] = args
    const decided = decideDraft(
      this.core,
      id,
      outcome,
      editedBody,
      sentContext ?? null,
      phone,
      'caller'
    )
    setImmediate(() => {
      try {
        this.recordDecisionSent(decided.decision)
      } catch (error) {
        console.warn('[pulse] ledger record failed:', error)
      }
    })
    return decided
  }
  decidedOnPhone(id: string): boolean {
    return !!this.core.db.prepare('SELECT 1 FROM hq_phone_decisions WHERE draft_id=?').get(id)
  }
  markDraftDelivery(id: string, status: 'sent' | 'failed') {
    return markDraftDelivery(this.core, id, status)
  }
  abandonDraft(id: string) {
    return abandonDraft(this.core, id)
  }
  noteDraftOwnerPost(id: string, note: DraftOwnerPost) {
    noteDraftOwnerPost(this.core, id, note)
  }
  draftOwnerPost(id: string) {
    return draftOwnerPost(this.core, id)
  }

  logDecision(input: PulseDecisionInput) {
    return logDecision(this.core, input)
  }
  listDecisions(options?: PulseDecisionListOptions) {
    return listDecisions(this.core, options)
  }
  chatMovedMessage(call: Parameters<typeof chatMovedMessage>[1]) {
    return chatMovedMessage(this.core, call)
  }
  listPhonePermissions() {
    return listPhonePermissions(this.core)
  }

  listUndeliveredPermissions() {
    return listUndeliveredPermissions(this.core)
  }
  setDecisionMirror(id: string, path: string) {
    setDecisionMirror(this.core, id, path)
  }
  setDecisionContext(id: string, context: OutgoingSentContext) {
    setDecisionContext(this.core, id, context)
  }

  setDecisionContextNotified(id: string, context: OutgoingSentContext) {
    setDecisionContextNotified(this.core, id, context)
  }

  addInboxItem(input: PulseInboxInput) {
    return addInboxItem(this.core, input)
  }
  getInboxItem(id: string) {
    return getInboxItem(this.core, id)
  }
  listInbox(options?: ListInboxOptions) {
    return this.cachedReads.listInbox(options)
  }
  markInboxRead(id: string) {
    return markInboxRead(this.core, id)
  }
  setInboxBody(id: string, body: string): void {
    setInboxBody(this.core, id, body)
  }
  setInboxCard(id: string, change: { title: string; body: string | null; refId: string | null }) {
    setInboxCard(this.core, id, change)
  }

  reopenInboxCard(id: string, change: Parameters<typeof reopenInboxCard>[2]) {
    reopenInboxCard(this.core, id, change)
  }

  /** Throws while a lead has a part of any of these cards queued. */
  refuseHeldCloses(ids: readonly string[]): void {
    ids.forEach((id) => refuseHeldClose(this.core, this.getInboxItem(id)))
  }

  partHoldsRow(id: string): boolean {
    return partHoldsRow(this.core, this.getInboxItem(id))
  }

  markInboxDone(id: string, action?: string) {
    return markInboxDone(this.core, id, action)
  }
  syncInboxKind(
    kind: string,
    desired: readonly (PulseInboxInput & { dedupeKey: string })[],
    seen?: ReadonlyMap<string, string | null>
  ) {
    return syncInboxKind(this.core, kind, desired, seen)
  }

  listEventsSince(afterSeq: number, limit?: number) {
    return listEventsSince(this.core, afterSeq, limit)
  }

  listWaitingReplyClaims(sinceAt: number) {
    return listWaitingReplyClaims(this.core, sinceAt)
  }
  latestEventSeq() {
    return latestEventSeq(this.core)
  }
  pruneEvents(beforeAt: number) {
    return pruneEvents(this.core, beforeAt)
  }

  /** Custom build (hq-feed). */
  upsertFeed(items: readonly HqFeedItem[]) {
    return upsertFeed(this.core, items)
  }
  listFeed(query?: HqFeedQuery) {
    return listFeed(this.core, query)
  }
  pruneFeed(beforeAt: number) {
    return pruneFeed(this.core, beforeAt)
  }
  listFeedWithoutPost(limit: number) {
    return listFeedWithoutPost(this.core, limit)
  }
  setFeedPosts(posts: ReadonlyMap<string, string>) {
    setFeedPosts(this.core, posts)
  }

  /** Custom build (hq-plus-journal). */
  recordJournal(inputs: readonly HqJournalInput[]) {
    return recordJournal(this.core, inputs)
  }
  releaseJournalAddress(ids: readonly string[], address: string) {
    return releaseJournalAddress(this.core, ids, address)
  }
  getJournalEntry(id: string) {
    return getJournalEntry(this.core, id)
  }
  listJournal(query?: HqJournalQuery) {
    return this.cachedReads.listJournal(query)
  }
  countJournalBySource(kind: string, since: number) {
    return countJournalBySource(this.core, kind, since)
  }
  /** Custom build (hq-plus-ui). */
  countJournal(since: number) {
    return countJournal(this.core, since)
  }
  journalActivity(query: { since: number; slotMs: number; kinds: readonly string[] }) {
    return journalActivity(this.core, query)
  }
  noteSessions(inputs: readonly HqSessionInput[]) {
    return noteSessions(this.core, inputs)
  }
  getSession(sessionId: string) {
    return getSession(this.core, sessionId)
  }
  releaseSessionAddress(sessionId: string, address: string, at: number) {
    return releaseSessionAddress(this.core, sessionId, address, at)
  }
  listSessionsByAddress(address: string) {
    return listSessionsByAddress(this.core, address)
  }
  listSessionsByProject(project: string) {
    return listSessionsByProject(this.core, project)
  }
  listRecentSessions(since: number) {
    return listRecentSessions(this.core, since)
  }

  listWorktreeSessions(worktreeId: string, since: number) {
    return listWorktreeSessions(this.core, worktreeId, since)
  }

  close(): void {
    this.core.close()
  }
}
