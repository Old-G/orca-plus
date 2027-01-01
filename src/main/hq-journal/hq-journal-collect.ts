// Custom build (hq-plus-journal): one pass over everything the journal follows — waitings and
// answers, Approve's drafts and decisions, finished agent turns, Codex review reports — as the rows
// and session sightings they mean now, each placed in its room.
import { callsBeingRead } from '../orca-plus/outgoing-approval/calls-being-read'
import { permissionJournal } from './hq-journal-permission'
import {
  HQ_JOURNAL_KIND,
  HQ_JOURNAL_MAX_LIMIT,
  HQ_JOURNAL_REPORT_SOURCE,
  type HqJournalEntry,
  type HqJournalInput,
  type HqJournalQuery,
  type HqJournalRecordResult,
  type HqSession,
  type HqSessionInput
} from '../../shared/hq-journal'
import type {
  PulseDecision,
  PulseDraft,
  PulseInboxItem,
  PulsePerson,
  PulseWaiting
} from '../../shared/pulse-types'
import { decisionJournal, finishedChatJournal, waitingJournal } from './hq-journal-adapters'
import { codexReviewJournal, readHqCodexReviews } from './hq-journal-codex-review'
import { approvalOwnerDecision, bellOwnerDecision } from './hq-owner-decisions'
import { hqPlaceOf, type HqRoomRef, type HqRoomSources } from './hq-journal-rooms'
import { yieldToEventLoop } from '../../shared/concurrency/event-loop-yield'

const DAY_MS = 24 * 60 * 60_000
// Why: a first run fills two weeks back; later runs re-read the same window and add only what is new.
export const HQ_JOURNAL_SYNC_WINDOW_MS = 14 * DAY_MS
const DECISIONS_DEPTH = 2000
const WINDOW_DECISIONS = 50_000

export type HqJournalPulse = {
  listWaitings: () => PulseWaiting[]
  /** Drafts with these ids, the pending ones and those changed since `updatedSince`. */
  listDrafts: (ids: readonly string[], updatedSince: number) => PulseDraft[]
  /** Newest first; with `since`, only those decided at or after it. */
  listDecisions: (limit: number, since?: number) => PulseDecision[]
  /** The bell's agent-finished items since `since`, done ones too. */
  listFinishedChats: (since: number) => PulseInboxItem[] | Promise<PulseInboxItem[]>
  /** Custom build (hq-plus-ladder): bell items created since `since` and closed with a button;
   *  with `doneSince`, only those closed at or after it (pulse-pressed). */
  listBell: (since: number, doneSince?: number) => PulseInboxItem[] | Promise<PulseInboxItem[]>
  listPeople: () => PulsePerson[]
  record: (inputs: readonly HqJournalInput[]) => HqJournalRecordResult
  noteSessions: (inputs: readonly HqSessionInput[]) => number
  getSession: (sessionId: string) => HqSession | null
  list: (query: HqJournalQuery) => HqJournalEntry[]
  /** Custom build (hq-lead-reassign): where `chat`'s message to a Lead it had before goes now. */
  leadMoveOf?: (
    chat: string,
    lead: string,
    between?: { from: string | null; to: string }
  ) => string | null
  /** Custom build (hq-handoff-parked, T7): the chat at the live end of `sessionId`'s handoff chain. */
  liveSessionOf?: (sessionId: string) => string
}

/** Custom build (pulse-pressed): where the last recorded pass left the bell, so the next one reads
 *  only what changed since. `place` is what rows were placed by; a change re-reads the whole window. */
export type HqBellMark = {
  at: number
  place: string
  fullAt: number
  /** Each chat's last finish the next pass no longer reads: its own reports up to it are spent. */
  finishes: ReadonlyMap<string, number>
}
// Why: an auto-closed card's action can turn into the owner's answer later with its done_at kept
// (pulse-inbox replacesAutoClose); an hourly whole-window read records such a change.
export const HQ_BELL_FULL_MS = 60 * 60_000
// Why: a card closed by another process or committed a moment late still has done_at < the mark.
export const HQ_BELL_MARK_SLACK_MS = 5 * 60_000
// Why an hour: a chat can be given its address minutes after a finish; a re-read fills it in.
export const HQ_FINISHED_MARK_SLACK_MS = 60 * 60_000

// Why (w-t4): the hourly pass handles 40k rows; a click waits for one part of them, 20–40 ms.
export const HQ_JOURNAL_PART = 2000

// Why: the finish notice can land a moment before the report the turn wrote last.
const REPORT_GRACE_MS = 60_000

/** What places a row. A folder moved to another group is not in it; the hourly pass sees that. */
function placedBy(sources: HqRoomSources): string {
  const { spaces, groupRooms, projectOfRepo, defaultRoom, repos, hqPath } = sources
  return JSON.stringify([
    spaces,
    [...groupRooms],
    [...projectOfRepo],
    defaultRoom,
    repos.map(({ id, path, displayName }) => [id, path, displayName]),
    hqPath
  ])
}

/** When each session reported a turn itself (`orca hq report`), by session. */
function explicitReports(pulse: HqJournalPulse, since: number): Map<string, number[]> {
  const bySession = new Map<string, number[]>()
  for (const entry of pulse.list({
    kind: HQ_JOURNAL_KIND.chatReport,
    source: HQ_JOURNAL_REPORT_SOURCE,
    since,
    limit: HQ_JOURNAL_MAX_LIMIT
  })) {
    if (entry.sessionId) {
      bySession.set(entry.sessionId, [...(bySession.get(entry.sessionId) ?? []), entry.at])
    }
  }
  return bySession
}

function recentWaiting(waiting: PulseWaiting, since: number): boolean {
  return (
    waiting.status === 'open' ||
    waiting.createdAt >= since ||
    (waiting.resolvedAt ?? 0) >= since ||
    (waiting.repliedAt ?? 0) >= since
  )
}

/** Oldest first, so rows land in the order things happened. */
export async function collectHqJournal(
  pulse: HqJournalPulse,
  roomSources: HqRoomSources,
  now: number,
  bellFrom: HqBellMark | null = null
): Promise<{ entries: HqJournalInput[]; sessions: HqSessionInput[]; bellMark: HqBellMark }> {
  const since = now - HQ_JOURNAL_SYNC_WINDOW_MS
  const place = (ref: HqRoomRef) => hqPlaceOf(roomSources, ref)
  const names = new Map(pulse.listPeople().map((person) => [person.id, person.name]))
  const personName = (id: string): string | null => names.get(id) ?? null
  const addresses = new Map<string, string | null>()
  const address = (sessionId: string): string | null => {
    const known = addresses.get(sessionId)
    if (known !== undefined) {
      return known
    }
    const found = pulse.getSession(sessionId)?.address ?? null
    addresses.set(sessionId, found)
    return found
  }

  const entries: HqJournalInput[] = []
  for (const waiting of pulse.listWaitings()) {
    if (recentWaiting(waiting, since)) {
      entries.push(...waitingJournal(waiting, place, personName, address))
    }
  }
  await yieldToEventLoop()
  // Why (pulse-pressed): a pass within the hour after a recorded one reads only what changed since it;
  // the hourly whole-window pass re-reads the rest.
  const bellPlace = placedBy(roomSources)
  const incremental =
    bellFrom !== null && bellFrom.place === bellPlace && now - bellFrom.fullAt < HQ_BELL_FULL_MS
  const changedSince = incremental ? bellFrom.at - HQ_BELL_MARK_SLACK_MS : since
  // Why (Codex r3): every decision of the window, so an auto-approved draft never turns back into a request.
  // Why the mark (Codex r4): auto-approvals make tens of thousands of decisions; a pass reads the new ones.
  const decisions = [
    ...new Map(
      [
        ...pulse.listDecisions(DECISIONS_DEPTH),
        ...pulse.listDecisions(WINDOW_DECISIONS, changedSince)
      ].map((decision) => [decision.id, decision])
    ).values()
  ]
  const drafts = pulse.listDrafts(
    decisions.flatMap((decision) => (decision.draftId ? [decision.draftId] : [])),
    changedSince
  )
  const answers = new Map(
    decisions.flatMap((decision) => (decision.draftId ? [[decision.draftId, decision]] : []))
  )
  for (const draft of drafts) {
    // Why: a permission answer's delivery can settle long after the draft did; its card follows it.
    const delivery = answers.get(draft.id)?.sentContext?.permissionDelivery
    // Custom build (auto-approve): an auto-approved call is one audit row (its result), not a closed request.
    if (answers.get(draft.id)?.source === 'auto') {
      continue
    }
    // Custom build (approve-judge): a model still reads this call, so it is not a question to the owner yet.
    if (draft.status === 'pending' && callsBeingRead.has(draft.id)) {
      continue
    }
    // Why changedSince: a draft decided before the mark may have its decision outside this read.
    if (draft.updatedAt >= changedSince || draft.status === 'pending' || delivery) {
      entries.push(...permissionJournal(draft, place, answers.get(draft.id) ?? null))
    }
  }
  const draftsById = new Map(drafts.map((draft) => [draft.id, draft]))
  for (const decision of decisions) {
    const draft = decision.draftId ? (draftsById.get(decision.draftId) ?? null) : null
    const entry = decision.decidedAt >= since ? decisionJournal(decision, place, draft) : null
    if (entry) {
      entries.push(entry)
      const owner = decision.source === 'auto' ? null : approvalOwnerDecision(decision, entry)
      if (owner) {
        entries.push(owner)
      }
    }
  }
  // Why (pulse-pressed): two weeks of button-closed cards are 18k rows; re-recording them every
  // pass froze the main thread for 0.5–5 s. They are recorded once; later passes add new closures.
  const bell = await (incremental ? pulse.listBell(since, changedSince) : pulse.listBell(since))
  for (const item of bell) {
    const owner = bellOwnerDecision(item, place)
    if (owner) {
      entries.push(owner)
    }
  }
  const sessions: HqSessionInput[] = []
  // Why (w-t4): two weeks of finishes are 19k rows, 25 MB; a pass reads those since the mark.
  const finishedChats = (
    await pulse.listFinishedChats(incremental ? bellFrom.at - HQ_FINISHED_MARK_SLACK_MS : since)
  ).sort((a, b) => a.createdAt - b.createdAt)
  // Why after the finishes: a turn can report itself and finish while the worker reads them.
  const reported = explicitReports(pulse, since)
  const lastFinish = new Map<string, number>(incremental ? bellFrom.finishes : [])
  const nextReadFrom = now - HQ_FINISHED_MARK_SLACK_MS
  const finishes = new Map(lastFinish)
  for (const [index, item] of finishedChats.entries()) {
    if (index > 0 && index % HQ_JOURNAL_PART === 0) {
      await yieldToEventLoop()
    }
    const finished = finishedChatJournal(item, place)
    const sessionId = finished.entry?.sessionId ?? finished.session?.sessionId ?? null
    const after = sessionId ? (lastFinish.get(sessionId) ?? 0) : 0
    if (sessionId) {
      lastFinish.set(sessionId, item.createdAt)
      if (item.createdAt < nextReadFrom) {
        finishes.set(sessionId, item.createdAt)
      }
    }
    // Why: a turn the agent reported itself needs no second row read off its last message.
    const saidItself = sessionId
      ? (reported.get(sessionId) ?? []).some(
          (at) => at > after && at <= item.createdAt + REPORT_GRACE_MS
        )
      : false
    if (finished.entry && !saidItself) {
      entries.push(finished.entry)
    }
    if (finished.session) {
      sessions.push(finished.session)
    }
  }
  const hqPath = roomSources.hqPath
  for (const report of hqPath ? await readHqCodexReviews(hqPath, since) : []) {
    entries.push(...codexReviewJournal(report.fileName, report.text, place))
  }
  for (const entry of entries) {
    entry.address ??= entry.sessionId ? address(entry.sessionId) : null
  }
  return {
    entries: entries.sort((a, b) => (a.at ?? 0) - (b.at ?? 0)),
    sessions: sessions.sort((a, b) => a.at - b.at),
    bellMark: { at: now, place: bellPlace, fullAt: incremental ? bellFrom.fullAt : now, finishes }
  }
}

/** What HQ+ threads read and write in Pulse, besides their own extras. */
export type HqThreadsPulseBase = Pick<
  HqJournalPulse,
  'record' | 'list' | 'getSession' | 'noteSessions' | 'leadMoveOf' | 'liveSessionOf'
>
