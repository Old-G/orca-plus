// Custom build (pulse): the runtime face of orca-plus-pulse.db for the pulse.* RPC. The database
// opens on first use, so a user who never touches these features never gets the file.
/* eslint-disable max-lines -- Why: the runtime face of every pulse method, one line each; split when it next grows */
import type { PulseWorkCard } from '../../shared/hq-work-plan'
import type { HqLedgerAnswer, HqLedgerResult, HqLedgerSignal } from '../../shared/hq-ledger'
import type { HqConversationRow, HqLedgerGuess } from '../orca-plus/pulse/pulse-ledger'
import type { HqLedgerCardRow } from '../orca-plus/pulse/pulse-ledger-cards'
import type { HqMailForgetResult } from '../orca-plus/pulse/pulse-ledger-forget'
import type { HqInWorkCandidate, HqInWorkRow } from '../orca-plus/pulse/pulse-ledger-in-work'
import type { HqOpenConversation } from '../orca-plus/pulse/pulse-ledger-open'
import type { HqLedgerDmRule } from '../orca-plus/pulse/pulse-ledger-dm-rules'
import type { HqFeedLedger, HqFeedMessage } from '../../shared/hq-feed-ledger'
import type { HqAttributionAccuracy } from '../../shared/hq-attribution'
import type { HqRouterStats } from '../../shared/hq-router-stats'
import type { HqRouteExplainResult } from '../../shared/hq-route-explain'
import {
  HQ_ROUTER_AUTO_DEFAULTS,
  hqRouterAutoStatuses,
  type HqRouterAutoThresholds
} from '../../shared/hq-router-auto'
import type { HqAttributionTake } from '../orca-plus/pulse/pulse-attribution'
import type { HqLedgerDecision } from '../orca-plus/pulse/pulse-ledger-decision'
import type {
  PulseAddResult,
  PulseDecision,
  PulseDecisionInput,
  PulseDraft,
  PulseDraftInput,
  PulseDraftStatus,
  PulseEvent,
  PulseInboxInput,
  PulseInboxItem,
  PulsePerson,
  PulsePersonInput,
  PulseWaiting,
  PulseWaitingFilter,
  PulseWaitingAdded,
  PulseWaitingInput,
  PulseWaitingPatch,
  PulseWaitingReply,
  PulseWaitingStatus
} from '../../shared/pulse-types'
import { findPersonByName } from '../../shared/hq-pulse-snapshot'
import { ogeView } from '../hq-today/oge-view'
import { ogeAnswerNow, ogeViewPolicyNow } from '../hq-today/oge-view-source'
import {
  logEngineAction,
  rememberShown,
  rowMovedOn,
  rowUnnamed,
  rowsAsShown,
  shownCard
} from '../hq-today/oge-actions'
import { HQ_INTAKE_KIND } from '../../shared/hq-slack-intake'
import { withHqAliases } from '../hq-today/hq-people-aliases'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import type { HqFeedItem, HqFeedQuery } from '../../shared/hq-feed'
import type {
  HqJournalActivity,
  HqJournalEntry,
  HqJournalInput,
  HqJournalQuery,
  HqJournalRecordResult,
  HqSession,
  HqSessionInput
} from '../../shared/hq-journal'
import { PulseDb, pulseDbPath } from '../orca-plus/pulse/pulse-db'
import type { ListInboxOptions } from '../orca-plus/pulse/pulse-inbox'
import { PulseReadWorkerClient } from '../orca-plus/pulse/read-worker/pulse-read-worker-client'
import { withLegacySentContext } from '../orca-plus/outgoing-approval/outgoing-sent-history'
import { OUTGOING_APPROVAL_BELL_KIND } from '../../shared/outgoing-approval/outgoing-approval-bell'

export type PulseSnapshot = {
  people: PulsePerson[]
  waitings: PulseWaiting[]
  drafts: PulseDraft[]
  decisions: PulseDecision[]
  inbox: PulseInboxItem[]
  /** Read events after this seq to stay current. */
  latestSeq: number
}

// Why: HQ's «Done for you» shows a week of what was sent; 20 ran out within a busy day.
const SNAPSHOT_DECISIONS = 100
// Custom build (hq-feed): two months of the feed; older rows add nothing a search needs.
const FEED_KEEP_MS = 60 * 24 * 60 * 60_000

export class RuntimePulseCommands {
  private opened: PulseDb | null = null

  constructor(
    private readonly open: () => PulseDb = () =>
      new PulseDb(pulseDbPath(getAppEnvironment().getPath('userData'))),
    /** pulse.db for the read worker; null reads on main (tests). */
    private readonly offMainPath: (() => string) | null = null
  ) {}

  /** The app's commands: reads off main through the worker. */
  static forApp(): RuntimePulseCommands {
    return new RuntimePulseCommands(undefined, () =>
      pulseDbPath(getAppEnvironment().getPath('userData'))
    )
  }

  private db(): PulseDb {
    this.opened ??= this.open()
    return this.opened
  }

  // Custom build (T9d): heavy reads the window and the CLI poll go to a worker on its own read-only
  // connection, so a click is never queued behind a SELECT of the 1 GB file.
  private reads: PulseReadWorkerClient | null | undefined

  private readWorker(): PulseReadWorkerClient | null {
    if (this.reads === undefined) {
      this.reads = this.offMainPath
        ? new PulseReadWorkerClient(this.offMainPath, () => ({
            listInbox: (options) => this.db().listInbox(options),
            listDrafts: (status) => this.db().listDrafts(status)
          }))
        : null
    }
    return this.reads
  }

  /** listInbox off main, as the owner sees the cards (oge-view); `pulseListInbox` gives the rows. */
  async pulseReadInbox(
    includeDone?: boolean,
    filter: Omit<ListInboxOptions, 'includeDone'> = {}
  ): Promise<PulseInboxItem[]> {
    const options = { includeDone, ...filter }
    const worker = this.readWorker()
    // Why: the worker reads a file main has opened (schema, WAL); open it first.
    this.db()
    const rows = await (worker ? worker.listInbox(options) : this.db().listInbox(options))
    const seen = this.seen(rows, includeDone === true || Object.keys(filter).length > 0)
    rememberShown(seen)
    return seen
  }

  /** Custom build (oge-view): the open cards as the owner sees them, for the push count. */
  pulseListSeenInbox(): PulseInboxItem[] {
    return this.seen(this.db().listInbox(), false)
  }

  /** Custom build (oge-view): one item by id; a folded card is the card it is folded into. */
  pulseGetSeenInboxItem(id: string): PulseInboxItem | null {
    const item = this.db().getInboxItem(id)
    if (!item) {
      return null
    }
    const seen = this.seen([item], true)
    rememberShown(seen)
    return seen[0]
  }

  private seen(rows: PulseInboxItem[], narrowed: boolean): PulseInboxItem[] {
    const answer = ogeAnswerNow()
    if (!answer?.ok || !rows.some((row) => row.kind === HQ_INTAKE_KIND && row.doneAt === null)) {
      return rows
    }
    const open = narrowed ? this.db().listInbox({ kind: HQ_INTAKE_KIND }) : rows
    return ogeView(rows, answer, open, (chat) => this.pulseChats().isOpen(chat), ogeViewPolicyNow())
      .rows
  }

  /** listDrafts off main; same rows as `pulseListDrafts`. */
  async pulseReadDrafts(status?: PulseDraftStatus): Promise<PulseDraft[]> {
    const worker = this.readWorker()
    this.db()
    return worker ? worker.listDrafts(status) : this.db().listDrafts(status)
  }

  /** `pulseSnapshot` with its two big reads off main. */
  async pulseSnapshotOffMain(): Promise<PulseSnapshot> {
    // Why: a write landing during the worker reads must stay after latestSeq, or pulse.events skips it.
    const latestSeq = this.db().latestEventSeq()
    const [drafts, inbox] = await Promise.all([
      this.pulseReadDrafts('pending'),
      this.pulseReadInbox()
    ])
    return { ...this.pulseSnapshot({ drafts, inbox }), latestSeq }
  }

  /** Everything a view needs to start, in one read; open items only. */
  pulseSnapshot(read?: Pick<PulseSnapshot, 'drafts' | 'inbox'>): PulseSnapshot {
    const db = this.db()
    return {
      people: withHqAliases(db.listPeople()),
      waitings: db.listWaitings({ status: 'open' }),
      drafts: read?.drafts ?? db.listDrafts('pending'),
      // Custom build (hq-sent-history): older approvals get where they went from their card.
      decisions: withLegacySentContext(db.listDecisions({ limit: SNAPSHOT_DECISIONS }), {
        getDraft: (id) => db.getDraft(id),
        approvalCards: (since) =>
          db.listInbox({ includeDone: true, kind: OUTGOING_APPROVAL_BELL_KIND, since })
      }),
      inbox: read?.inbox ?? db.listInbox(),
      latestSeq: db.latestEventSeq()
    }
  }

  pulseEvents(afterSeq = 0, limit?: number): { events: PulseEvent[]; latestSeq: number } {
    const db = this.db()
    return { events: db.listEventsSince(afterSeq, limit), latestSeq: db.latestEventSeq() }
  }

  /** Custom build (hq-feed): HQ's feed, newest first. */
  pulseFeed(query?: HqFeedQuery): { items: HqFeedItem[] } {
    return { items: this.db().listFeed(query) }
  }

  /** Custom build (hq-feed-posts): work-done rows still waiting for their post. */
  pulseFeedWithoutPost(limit: number): HqFeedItem[] {
    return this.db().listFeedWithoutPost(limit)
  }

  pulseSetFeedPosts(posts: ReadonlyMap<string, string>): void {
    this.db().setFeedPosts(posts)
  }

  /** Custom build (T10 pulse-retention): main's retention timer only; no RPC method reaches it. */
  pulseRetention(): PulseDb['retention'] {
    return this.db().retention
  }

  /** Custom build (chat-retention): main's retention timer only; no RPC method reaches it. */
  pulseChatRetention(): PulseDb['chatRetention'] {
    return this.db().chatRetention
  }

  /** Custom build (hq-feed): what the feed collector found; old rows go after FEED_KEEP_MS. */
  pulseUpsertFeed(items: readonly HqFeedItem[]): number {
    const db = this.db()
    db.pruneFeed(Date.now() - FEED_KEEP_MS)
    return db.upsertFeed(items)
  }

  pulseUpsertPerson(input: PulsePersonInput): PulsePerson {
    const db = this.db()
    // Custom build (hq-aliases): a bare name that is already someone's name or HQ alias is that
    // person, not a new row (and not a rename).
    if (!input.id && !input.slackUserId && !input.clickupUserId) {
      const known = findPersonByName(withHqAliases(db.listPeople()), input.name)
      if (known) {
        return known
      }
    }
    return db.upsertPerson(input)
  }

  pulseListPeople(query?: string): PulsePerson[] {
    return withHqAliases(this.db().listPeople(query))
  }

  pulseAddWaiting(input: PulseWaitingInput): PulseWaitingAdded {
    return this.db().addWaiting(input)
  }

  pulseUpdateWaiting(id: string, patch: PulseWaitingPatch): PulseWaiting {
    return this.db().updateWaiting(id, patch)
  }

  pulseCloseWaiting(
    id: string,
    status: Exclude<PulseWaitingStatus, 'open'>,
    resolution?: string
  ): PulseWaiting {
    return this.db().closeWaiting(id, status, resolution)
  }

  pulseReopenWaiting(id: string): PulseWaiting {
    return this.db().reopenWaiting(id)
  }

  pulseListWaitings(filter?: PulseWaitingFilter): PulseWaiting[] {
    return this.db().listWaitings(filter)
  }

  /** Custom build (Codex 03.12): answer links waitings took since `sinceAt`; main's relay only. */
  pulseListWaitingReplyClaims(sinceAt: number): { waitingId: string; link: string }[] {
    return this.db().listWaitingReplyClaims(sinceAt)
  }

  /** Custom build (hq-waiting-replies): main's reply relay only; no RPC method reaches these. */
  pulseRecordWaitingReply(id: string, reply: PulseWaitingReply): PulseWaiting | null {
    return this.db().recordWaitingReply(id, reply)
  }

  pulseMarkWaitingReplyDelivered(
    id: string,
    replyTs?: string,
    skipped?: boolean,
    to?: string
  ): PulseWaiting | null {
    return this.db().markWaitingReplyDelivered(id, replyTs, skipped, to)
  }

  pulseAddDraft(input: PulseDraftInput): PulseAddResult<PulseDraft> {
    return this.db().addDraft(input)
  }

  pulseGetWork(key: string): PulseWorkCard | null {
    return this.db().works.get(key)
  }

  pulseIntake() {
    return this.db().intake
  }

  pulseClickUpChecks() {
    return this.db().clickUpChecks()
  }

  pulseReviewWork(input: unknown): boolean {
    return this.db().works.review(input)
  }

  pulseHeadquarters(room: string | null) {
    return this.db().works.headquarters(room)
  }

  pulseStoppedChats(room: string | null, now: number, tabbed: readonly string[]) {
    return this.db().works.stopped(room, now, tabbed)
  }

  pulseStoppedLineSeen(sessionId: string): void {
    this.db().works.stoppedSeen(sessionId)
  }

  pulseListWorks(): PulseWorkCard[] {
    return this.db().works.list()
  }

  pulseListDrafts(status?: PulseDraftStatus): PulseDraft[] {
    return this.db().listDrafts(status)
  }

  pulseListDraftsTouching(ids: readonly string[], updatedSince?: number): PulseDraft[] {
    return this.db().listDraftsTouching(ids, updatedSince)
  }

  pulseLogDecision(input: PulseDecisionInput): PulseDecision {
    return this.db().logDecision(input)
  }

  pulseListDecisions(limit?: number, since?: number): PulseDecision[] {
    return this.db().listDecisions({ limit, since })
  }

  pulseAddInboxItem(input: PulseInboxInput): PulseAddResult<PulseInboxItem> {
    return this.db().addInboxItem(input)
  }

  pulseListInbox(
    includeDone?: boolean,
    filter: Omit<ListInboxOptions, 'includeDone'> = {}
  ): PulseInboxItem[] {
    return this.db().listInbox({ includeDone, ...filter })
  }

  /** Custom build (t9c-inbox-select): one item by id, not a read of the whole inbox. */
  pulseGetInboxItem(id: string): PulseInboxItem | null {
    return this.db().getInboxItem(id)
  }

  /** `refId` of a folded card: every row it showed is read; one that came later stays unread. */
  pulseMarkInboxRead(id: string, refId?: string | null): PulseInboxItem {
    for (const member of shownCard(id, refId)?.members ?? []) {
      if (member.id !== id && rowsAsShown([member], (row) => this.db().getInboxItem(row), true)) {
        this.db().markInboxRead(member.id)
      }
    }
    const item = this.db().getInboxItem(id)
    if (item && rowMovedOn(item, refId)) {
      return item
    }
    return this.db().markInboxRead(id)
  }

  /** Custom build (hq-router T7): an open card's body, rewritten in place. */
  pulseSetInboxBody(id: string, body: string): void {
    this.db().setInboxBody(id, body)
  }

  /** Custom build (hq-ai-marks card): an open card's words and payload, rewritten in place. */
  pulseSetInboxCard(
    id: string,
    change: { title: string; body: string | null; refId: string | null }
  ): void {
    this.db().setInboxCard(id, change)
  }

  /** Custom build (hq-router mode): a closed card opens again in its own row. */
  pulseReopenInboxCard(
    id: string,
    change: { title: string; body: string | null; refId: string | null }
  ): void {
    this.db().reopenInboxCard(id, change)
  }

  pulseMarkInboxDone(id: string, action?: string): PulseInboxItem {
    return this.db().markInboxDone(id, action)
  }

  /** A close nobody pressed: a card with a part a lead has yet to take stays open for the owner or a later pass. */
  pulseSettleInboxCard(id: string, action: string): void {
    const db = this.db()
    if (!db.partHoldsRow(id)) {
      db.markInboxDone(id, action)
    }
  }

  /** Before what a close does elsewhere: throws while a lead has a part of any of these cards queued. */
  pulseRefuseHeldCloses(ids: readonly string[]): void {
    this.db().refuseHeldCloses(ids)
  }

  /** Custom build (oge-actions): the owner's «Done» on a card, for every row he saw in it, or for none. */
  pulseMarkSeenInboxDone(id: string, action?: string, refId?: string | null): PulseInboxItem {
    const db = this.db()
    const read = (row: string) => db.getInboxItem(row)
    const item = read(id)
    const shown = shownCard(id, refId)
    const folded = shown && shown.members.length > 1 ? shown.members : null
    if (
      rowMovedOn(item, refId) ||
      rowUnnamed(item, refId) ||
      (folded && !rowsAsShown(folded, read))
    ) {
      throw new Error('The request changed. Refresh the card before closing it.')
    }
    db.refuseHeldCloses([id, ...(folded ?? []).map((member) => member.id)])
    for (const member of folded ?? []) {
      if (member.id !== id) {
        db.markInboxDone(member.id, action)
      }
    }
    const done = db.markInboxDone(id, action)
    if (item?.kind === HQ_INTAKE_KIND && item.doneAt === null) {
      logEngineAction((entry) => this.pulseRouter().logEngine(entry), {
        item,
        shown,
        action: action === 'skipped' ? 'skip' : 'done',
        chosen: null
      })
    }
    return done
  }

  /** Custom build (hq-request-ledger): the chat that continues `sessionId` after handoffs. */
  pulseLiveSessionOf(sessionId: string): string {
    return this.db().chats.liveSessionOf(sessionId)
  }

  /** Custom build (hq-handoff-parked, T7): a chat's open waitings go to the chat that continues it. */
  pulseMoveOpenWaitingsToChat(fromSessionId: string, toSessionId: string): void {
    this.db().moveOpenWaitingsToChat(fromSessionId, toSessionId)
  }

  /** Custom build (hq-request-ledger): the chat a conversation was taken into. */
  pulseSetConversationChat(key: string, sessionId: string): void {
    this.db().setConversationChat(key, sessionId)
  }

  pulseSetConversationChatIfNone(key: string, sessionId: string): void {
    this.db().setConversationChatIfNone(key, sessionId)
  }

  /** Custom build (hq-request-ledger): one message into its conversation. */
  pulseIngestLedger(signal: HqLedgerSignal): HqLedgerResult {
    return this.db().ingestLedgerSignal(signal)
  }

  /** Custom build (hq-request-ledger): the project's open conversations, for its card. */
  pulseListOpenConversations(project: string): HqOpenConversation[] {
    return this.db().listOpenLedgerConversations(project)
  }

  pulseListLedgerConversations(since?: number): HqConversationRow[] {
    return this.db().listLedgerConversations(since)
  }

  /** Custom build (hq-request-ledger): who wrote last in the conversation at this place. */
  pulseLastLedgerDirection(key: string): 'in' | 'out' | null {
    return this.db().lastLedgerDirection(key)
  }

  /** Custom build (hq-request-ledger): the small model's project, move and gist for a conversation. */
  pulseSetLedgerGuess(conversationId: string, guess: HqLedgerGuess): void {
    this.db().setLedgerGuess(conversationId, guess)
  }

  /** Custom build (google-disconnect-forget): every mail thread's text (no `before`), or the quiet ones'. */
  pulseForgetLedgerMail(before?: number): HqMailForgetResult {
    return this.db().forgetLedgerMail(before)
  }

  /** Custom build (hq-ledger-answers): the ledger's answers to waitings, kept in shadow. */
  pulseRecordLedgerAnswer(answer: HqLedgerAnswer): void {
    this.db().ledgerShadow.record(answer)
  }

  pulseListLedgerAnswers(since: number): HqLedgerAnswer[] {
    return this.db().ledgerShadow.list(since)
  }

  /** Custom build (hq-ledger-answers): the reply reader's answers, for the shadow's comparison. */
  pulseListReaderAnswers(
    since: number
  ): { waitingId: string; ts: string; authorId: string | null }[] {
    return this.db().ledgerShadow.reader(since)
  }

  /** Custom build (hq-ledger-feed): the window's conversations and where each waiting lives. */
  pulseListLedgerFeed(since: number): HqFeedLedger {
    return this.db().listLedgerFeed(since)
  }

  /** Custom build (hq-ledger-feed): the owner's project for a conversation (and its channel). */
  pulseSetLedgerProject(key: string, project: string): void {
    this.db().setLedgerProject(key, project)
  }

  /** Custom build (hq-dm-default-project): routing.yaml's DM rules; false when nothing changed. */
  pulseReplaceLedgerDmRules(rules: readonly HqLedgerDmRule[]): boolean {
    return this.db().replaceLedgerDmRules(rules)
  }

  /** Custom build (hq-request-ledger): a message the owner handled from its card is not his move. */
  pulseSettleLedgerMessage(ts: string): void {
    this.db().settleLedgerMessage(ts)
  }

  /** Custom build (hq-request-ledger): Slack conversations waiting on the owner, for their cards. */
  pulseListLedgerCards(since: number): HqLedgerCardRow[] {
    return this.db().listLedgerCards(since)
  }

  /** Custom build (hq-in-work): conversations waiting on the owner that a chat may already work on. */
  pulseListInWorkCandidates(since: number): HqInWorkCandidate[] {
    return this.db().attribution.inWork.candidates(since)
  }

  pulseSetConversationInWork(
    conversationId: string,
    sessionId: string,
    how: 'named' | 'model',
    why: string | null,
    confidence: number | null = null
  ): boolean {
    return this.db().attribution.inWork.set(conversationId, sessionId, how, why, confidence)
  }

  pulseClearConversationInWork(conversationId: string): boolean {
    return this.db().attribution.inWork.clear(conversationId)
  }

  pulseListInWorkConversations(since: number): HqInWorkRow[] {
    return this.db().attribution.inWork.list(since)
  }

  /** Custom build (hq-ledger-sources): one reader's conversations that still show, by place. */
  pulseListLedgerOpenKeys(reader: string): string[] {
    return this.db().listLedgerOpenKeys(reader)
  }

  /** Custom build (hq-mr-comments, T14): the people's messages «Send to chat» still owes a chat. */
  pulseListLedgerUnsent(key: string, limit: number): HqFeedMessage[] {
    return this.db().listLedgerUnsent(key, limit)
  }

  /** Custom build (hq-ledger-sources): the owner is done with a conversation (its card, or its source). */
  pulseCloseLedgerConversation(key: string): boolean {
    return this.db().closeLedgerConversation(key)
  }

  /** Custom build (hq-intake-decide): the model's whole decision on a new conversation. */
  pulseSetLedgerDecision(conversationId: string, decision: HqLedgerDecision): void {
    this.db().attribution.decide(conversationId, decision)
  }

  /** Custom build (hq-ledger-draft): the guesses about conversations in one place — cards' drafts,
   *  the chats already checked for work in hand. */
  pulseAttribution(): PulseDb['attribution'] {
    return this.db().attribution
  }

  /** Custom build (hq-router): the 👾 router's reads. */
  pulseRouter(): PulseDb['router'] {
    return this.db().router
  }

  /** Custom build (hq-work-stages): the stage of each task, append-only. */
  pulseWorkStages(): PulseDb['workStages'] {
    return this.db().workStages
  }

  /** Reads the plans in HQ/runs now, as the mirror does on its timer. */
  async pulseSyncPlans(runsDir: string): Promise<void> {
    await this.db().works.syncFromRuns(runsDir)
  }

  /** Router v4 T2: the append-only chat event log. */
  pulseChatEvents(): PulseDb['chatEvents'] {
    return this.db().chatEvents
  }

  pulseOwnerAsksSeen(): PulseDb['ownerAsksSeen'] {
    return this.db().ownerAsksSeen
  }

  /** Custom build (hq-attribution-log): the owner sent a conversation to work from its card. */
  pulseNoteAttributionTake(take: HqAttributionTake): void {
    this.db().attribution.take(take)
  }

  /** Custom build (hq-attribution-log): the owner dropped a conversation's card. */
  pulseNoteAttributionSkip(key: string): void {
    this.db().attribution.skip(key)
  }

  /** Custom build (hq-intake-decide): the day's calls to the larger model, written before each. */
  pulseNoteLedgerDecisionAttempt(): void {
    this.db().attribution.attempt()
  }

  pulseLedgerDecisionAttemptsSince(since: number): number {
    return this.db().attribution.attemptsSince(since)
  }

  /** Custom build (hq-intake-decide): the owner's latest changes to guesses in one place. */
  pulseAttributionHints(keyPrefix: string): string[] {
    return this.db().attribution.hints(keyPrefix)
  }

  /** Custom build (hq-attribution-log): kept and changed guesses since a moment. */
  pulseAttributionAccuracy(since: number): HqAttributionAccuracy {
    return this.db().attribution.accuracy(since)
  }

  /** Custom build (router v4 T1): one 👾's chain — signal → chat → why → outcome. */
  pulseRouterExplain(key: string): HqRouteExplainResult {
    return this.db().routerExplain(key)
  }

  /** Router v4 T3b: the anchor resolver's hint for a 👾 — logged once per message, read back by T4/T5. */
  pulseRouterAnchor(): PulseDb['routerAnchor'] {
    return this.db().routerAnchor
  }

  /** Custom build (hq-router T0): how the routed cards ended, per route class, over the last days. */
  pulseRouterStats(
    days: number,
    autoThresholds: HqRouterAutoThresholds = HQ_ROUTER_AUTO_DEFAULTS
  ): HqRouterStats {
    const now = Date.now()
    const day = 24 * 60 * 60_000
    this.db().router.reconcileOutcomes(now)
    // Router v2 T4: the auto gate's own window, whatever --days the table asks for.
    const records = this.db().router.autoRecords(now - autoThresholds.days * day)
    return {
      days,
      classes: this.db().router.stats(now - days * day),
      auto: {
        thresholds: autoThresholds,
        classes: hqRouterAutoStatuses(records, autoThresholds)
      }
    }
  }

  /** Custom build (hq-request-ledger): whether a Slack message reached the ledger. */
  pulseLedgerHasSlackMessage(channel: string, ts: string): boolean {
    return this.db().ledgerShadow.hasSlackMessage(channel, ts)
  }

  /** Custom build (hq-plus-journal): main's journal adapters write here; agents read via hq.events. */
  pulseRecordJournal(inputs: readonly HqJournalInput[]): HqJournalRecordResult {
    return this.db().recordJournal(inputs)
  }

  pulseListJournal(query?: HqJournalQuery): HqJournalEntry[] {
    return this.db().listJournal(query)
  }

  /** Custom build (hq-plus-ladder): rows of a kind since a moment, counted by source. */
  pulseCountJournalBySource(
    kind: string,
    since: number
  ): { source: string | null; count: number }[] {
    return this.db().countJournalBySource(kind, since)
  }

  /** Custom build (hq-plus-ui): HQ+'s day count and River. */
  pulseCountJournal(since: number): number {
    return this.db().countJournal(since)
  }

  pulseJournalActivity(query: {
    since: number
    slotMs: number
    kinds: readonly string[]
  }): HqJournalActivity[] {
    return this.db().journalActivity(query)
  }

  pulseGetJournalEntry(id: string): HqJournalEntry | null {
    return this.db().getJournalEntry(id)
  }

  /** Custom build (codex-fix-skip): see releaseJournalAddress. */
  pulseReleaseJournalAddress(ids: readonly string[], address: string): number {
    return this.db().releaseJournalAddress(ids, address)
  }

  pulseNoteSessions(inputs: readonly HqSessionInput[]): number {
    return this.db().noteSessions(inputs)
  }

  /** Custom build (hq-chat-roles): see releaseSessionAddress. */
  pulseReleaseSessionAddress(sessionId: string, address: string, at: number): boolean {
    return this.db().releaseSessionAddress(sessionId, address, at)
  }

  pulseGetSession(sessionId: string): HqSession | null {
    return this.db().getSession(sessionId)
  }

  pulseListSessionsByAddress(address: string): HqSession[] {
    return this.db().listSessionsByAddress(address)
  }

  /** Custom build (hq-plus-context) */
  pulseListSessionsByProject(project: string): HqSession[] {
    return this.db().listSessionsByProject(project)
  }

  /** Custom build (hq-plus-sessions) */
  /** Custom build (Codex 02.12): one worktree's sessions since `since`, latest first. */
  pulseListWorktreeSessions(worktreeId: string, since: number): HqSession[] {
    return this.db().listWorktreeSessions(worktreeId, since)
  }

  pulseListRecentSessions(since: number): HqSession[] {
    return this.db().listRecentSessions(since)
  }

  /** Custom build (hq-plus-chat-tree): which chat started which. */
  pulseChats(): PulseDb['chats'] {
    return this.db().chats
  }

  /** Custom build (pulse-bell): see syncInboxKind. */
  pulseSyncInboxKind(
    kind: string,
    desired: readonly (PulseInboxInput & { dedupeKey: string })[],
    seen?: ReadonlyMap<string, string | null>
  ): { raised: number; closed: number } {
    return this.db().syncInboxKind(kind, desired, seen)
  }
}
