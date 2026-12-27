/* eslint-disable max-lines -- Why: custom build (owner 19.12) adds the stale-close rule; the close rules read best in one file */
// Close finished chats to History after their report or explicit final line. Keep active coordinators,
// shown chats and unresolved questions, unless the chat handed its work to a live successor.
import {
  HQ_CLEANUP_EMPTY_MS,
  HQ_CLEANUP_MAX_PER_SWEEP,
  HQ_CLEANUP_STALE_MS,
  HQ_CLEANUP_QUIET_MS,
  hqChatInSight,
  type HqCleanupReason,
  type HqLiveSession,
  type HqSweepAction
} from '../../shared/hq-sessions'
import { hqKeepsOpen, hqSaysCanClose, hqSaysWaiting } from '../../shared/hq-closing-line'
import type { HqPlanLeadRef } from '../hq-journal/hq-lead-plan-line'
import type { HqReportStatus } from './hq-report-status'
import { hqOwnerIn } from './hq-session-decide'
import { hqSameChainAddress } from '../../shared/hq-chat-chain'

export { hqKeepsOpen, hqSaysCanClose, hqSaysWaiting }

/** Why: a launch's first sighting lands a moment after it; activity this close to the launch is no turn. */
const EMPTY_ACTIVITY_SLACK_MS = 5 * 60_000

/**
 * Custom build (hq-owner-autoclose, T1 02.12): a finished chat closes this long after its turn ended. Why 10 s
 * and not 2 min (T2 22.12): in 220 of 221 chats the turn completed only after its Stop hooks (the handoff that
 * writes the summary and tells the Lead), the slowest took 5 s; at 2 min the owner had closed most by hand.
 */
export const HQ_OWNER_CLOSE_AFTER_MS = 10_000
/** Why: a turn's report reaches the journal within a sync of its end; an older one is a past turn's. */
export const HQ_REPORT_GRACE_MS = 2 * 60_000

/** The chat handed off and its successor is alive: the only close its last words do not hold back. */
export function hqHandedToLive(
  session: HqLiveSession,
  sessions: readonly HqLiveSession[]
): boolean {
  const next = session.handedOffTo
  return (
    !!next &&
    sessions.some(
      (candidate) =>
        candidate.sessionId === next && candidate.tabOpen && candidate.state !== 'closed'
    )
  )
}

/** Its live successor frees it from everything but a turn, a queue and the owner in it. A Lead goes by its
 *  plan, and so does a chat a plan names as its Lead when no handoff is on record (T29). */
export function hqFreedByHandoff(
  session: HqLiveSession,
  sessions: readonly HqLiveSession[],
  planLeads: readonly HqPlanLeadRef[] | null,
  liveOf?: HqLiveSessionOf
): boolean {
  return (
    session.role !== 'lead' &&
    hqHandedToLive(session, sessions) &&
    (!session.handoffInferred ||
      (planLeads !== null && plansLedBy(planLeads, session, liveOf).length === 0))
  )
}

function tokensOf(session: HqLiveSession): Set<string> {
  return new Set(
    [session.sessionId, session.sessionId.slice(0, 8), session.address].filter(
      (token): token is string => !!token
    )
  )
}

/** Follows a chat's handoffs to the chat that continues it now (`orca hq lead`'s resolution). */
export type HqLiveSessionOf = (sessionId: string) => string

/** The Lead line's words for its Lead now, each session also as the chat its handoffs led to. */
function currentLeadWords(ref: HqPlanLeadRef, liveOf: HqLiveSessionOf | undefined): string[] {
  return liveOf ? ref.current.flatMap((word) => [word, liveOf(word)]) : [...ref.current]
}

/** Custom build (hq-smart-close, 07.12): the plan's `Lead chat:` line names the chat as its Lead now.
 *  Why `liveOf` (Codex 07.12, r2): a line that names only the Lead's earlier session names its successor too. */
function plansLedBy(
  refs: readonly HqPlanLeadRef[],
  session: HqLiveSession,
  liveOf?: HqLiveSessionOf
): HqPlanLeadRef[] {
  const tokens = tokensOf(session)
  return refs.filter((ref) => currentLeadWords(ref, liveOf).some((word) => tokens.has(word)))
}

/** Custom build (T15 23.12): what keeps a Lead — by role or by a plan's `Lead chat:` line — open; null: nothing,
 *  or it is no Lead. It closes once none of its plans has an open row and no report waits for it.
 *  `mayClose`: it said it can close, or (owner 19.12) it has been quiet two days; nothing else closes a Lead.
 *  The decision and the check right before the close both ask it. */
export function hqLeadHoldWhy(
  session: HqLiveSession,
  mayClose: boolean,
  known: {
    planLeads: readonly HqPlanLeadRef[]
    liveSessionOf?: HqLiveSessionOf
    reportsHeld?: (session: HqLiveSession) => boolean | null
  }
): string | null {
  const plans = plansLedBy(known.planLeads, session, known.liveSessionOf)
  if (session.role !== 'lead' && plans.length === 0) {
    return null
  }
  const open = plans.find((plan) => plan.openRows !== false)
  if (open) {
    return `plan has open rows: ${open.file}`
  }
  if (!mayClose) {
    return 'leadsPlan: a Lead closes only on its own «Чат можно закрывать»'
  }
  const held = known.reportsHeld?.(session) ?? null
  if (held === null) {
    return 'batch: the reports held for it were not read'
  }
  return held ? 'batch: reports are held for it' : null
}

/** One plan's Lead line names `lead` now and `from` as «(was: …)»: `from` handed that plan to `lead`. */
function passedPlanTo(
  refs: readonly HqPlanLeadRef[],
  from: HqLiveSession,
  lead: HqLiveSession,
  liveOf: HqLiveSessionOf | undefined
): boolean {
  const was = tokensOf(from)
  const now = tokensOf(lead)
  return refs.some(
    (ref) =>
      ref.was.some((word) => was.has(word)) &&
      currentLeadWords(ref, liveOf).some((word) => now.has(word))
  )
}

/** Custom build (T2 22.12): `child` is a later chat of `parent`'s own task, which handed its work on to it.
 *  Why `threadExists`: the first chat of a long chain is gone from `sessions`, its thread is not. */
function laterChatOf(
  sessions: readonly HqLiveSession[],
  threadExists: ((address: string) => boolean) | undefined
): (parent: HqLiveSession, child: HqLiveSession) => boolean {
  const threads = new Set(sessions.map((session) => session.address))
  return (parent, child) =>
    parent.address !== null &&
    child.address !== null &&
    hqSameChainAddress(
      child.address,
      parent.address,
      (address) => threads.has(address) || threadExists?.(address) === true
    )
}

/** Custom build (hq-smart-close, 07.12): a chat with live chats it launched coordinates them, role or not;
 *  after a Lead change the new Lead does —
 *  a successor on its own thread and a Lead it handed its plan to («was: <it>» in the plan) are not its team.
 *  The sweep asks it, and the close asks it again on a fresh snapshot (Codex 07.12, r2). */
export function hqCoordinators(
  sessions: readonly HqLiveSession[],
  launch: (sessionId: string) => HqChatLaunchRef | null,
  /** Its Lead now; a chat with none known counts for its launcher. */
  leadOf: ((sessionId: string) => string | null) | undefined,
  planLeads: readonly HqPlanLeadRef[] | null | undefined,
  liveOf: HqLiveSessionOf | undefined,
  threadExists: ((address: string) => boolean) | undefined
): Map<string, string> {
  const byId = new Map(sessions.map((session) => [session.sessionId, session]))
  const goesOnWith = laterChatOf(sessions, threadExists)
  /** Each coordinator and one of its open chats, for the log. */
  const coordinators = new Map<string, string>()
  for (const child of sessions) {
    const launcher =
      child.tabOpen && child.state !== 'closed' ? launch(child.sessionId)?.by : undefined
    // Why the Lead (T39): a replaced Lead stayed open for chats that report to the new one.
    const by = launcher && (leadOf?.(child.sessionId) ?? launcher)
    const parent = by ? byId.get(by) : undefined
    if (
      by &&
      by !== child.sessionId &&
      !(
        child.role === 'lead' &&
        parent &&
        planLeads &&
        passedPlanTo(planLeads, parent, child, liveOf)
      ) &&
      parent?.handedOffTo !== child.sessionId &&
      !(parent && goesOnWith(parent, child))
    ) {
      coordinators.set(by, child.address ?? child.sessionId)
    }
  }
  return coordinators
}

export type HqChatLaunchRef = { by: string; at: number }

export type HqCleanupInput = {
  sessions: readonly HqLiveSession[]
  /** Custom build (T2 22.12): decide for these chats alone; the others only tell who coordinates whom. */
  only?: ReadonlySet<string>
  /** The live chats on a plan row now; null when not known — then nothing closes. */
  onRow: ReadonlySet<string> | null
  /** Custom build (hq-organism, B1): chats whose every plan row is DONE — off the row, closed as soon as its turn ends. */
  doneRow?: ReadonlySet<string> | null
  /** Who launched the chat with `orca agent launch`, and when; null for a chat the owner opened. */
  launch: (sessionId: string) => HqChatLaunchRef | null
  /** Its Lead now; null, or absent, when not known. */
  leadOf?: (sessionId: string) => string | null
  /** The chat has a report in the journal. */
  hasReport: (sessionId: string, since?: number) => boolean
  /**
   * Custom build (hq-autoclose, C4): what the chat's last report says to its Lead — «DONE ·» frees the chat
   * at once, whatever its plan row says; «NEEDS DECISION» / «BLOCKED» keeps it open for the owner.
   */
  reportStatus?: (sessionId: string) => HqReportStatus | null
  /** Custom build (hq-owner-autoclose, T1): the chat's last reply in the journal and when it ended; null when
   *  it has none. Custom build (hq-smart-close): undefined — not read (yet) — closes nothing but a handoff. */
  lastSaid?: (sessionId: string) => { text: string; at: number } | null | undefined
  /** Custom build (T23 23.12): the owner's own chats whose last reply he has not seen; their word closes none. */
  unseen?: ReadonlySet<string>
  /** Custom build (CR1): the owner's own chats whose long reply he looked at under an hour ago. */
  reading?: ReadonlySet<string>
  /** Custom build (hq-smart-close, 07.12): the plans' `Lead chat:` lines; a chat named there is no one's to close. */
  planLeads?: readonly HqPlanLeadRef[] | null
  /** Custom build (T15): reports held for this Lead; null, or absent, when not read. */
  reportsHeld?: (session: HqLiveSession) => boolean | null
  /** The chat a session's handoffs led to; a Lead line naming an earlier session names it. */
  liveSessionOf?: HqLiveSessionOf
  /** A chat was ever on this thread; without it only the threads of `sessions` count. */
  threadExists?: (address: string) => boolean
  /** Custom build (T17a): why a chat the rules would close, or whose last turn says it can close, stays open. */
  held?: HqHeldLog
  now: number
}

/** why null: nothing holds it now, so the same reason later is logged again. */
export type HqHeldLog = (sessionId: string, label: string, why: string | null) => void

type HqCleanupAction = Extract<HqSweepAction, { kind: 'cleanup' }>

function minutes(ms: number): string {
  const value = Math.round(ms / 60_000)
  return value >= 120 ? `${Math.round(value / 60)} h` : `${value} min`
}

/** Custom build (T2 22.12): its last turn says it can close and nothing came after it. Then the half hour after
 *  the owner looked at a chat does not hold it: he need not come back to close it by hand. */
export function hqSaidItCanClose(
  session: HqLiveSession,
  said: { text: string; at: number } | null | undefined
): boolean {
  return (
    !!said && said.at >= session.lastActivityAt - HQ_REPORT_GRACE_MS && hqSaysCanClose(said.text)
  )
}

/** Finished, closable at all: open, its turn over, not the owner's to read now. */
function closable(session: HqLiveSession, now: number, saidSo: boolean): boolean {
  return (
    session.tabOpen &&
    session.state === 'done' &&
    !session.midTurn &&
    !session.pinned &&
    !session.answerUnread &&
    !hqChatInSight(session) &&
    (saidSo || !hqOwnerIn(session, now)) &&
    session.worktreeId !== null
  )
}

/** Custom build (T17a): the first thing that keeps a finished, open chat from closing at all. */
export function notClosableWhy(
  session: HqLiveSession,
  now: number,
  saidSo: boolean
): string | null {
  if (session.pinned) {
    return 'pinned'
  }
  if (session.answerUnread) {
    return 'answerUnread: the owner has not read the answer to his message'
  }
  if (hqChatInSight(session)) {
    return 'inSight: the owner has it on screen'
  }
  if (!saidSo && hqOwnerIn(session, now)) {
    return 'ownerIn: the owner was in it within 30 min'
  }
  return session.worktreeId === null ? 'no worktree' : null
}

export const UNSEEN_WHY = 'unseen: the owner opened it and has not seen its last reply'

export const READING_WHY = 'reading: its last reply is long, he looked at it under an hour ago'

export const TOO_FRESH_WHY = `tooFresh: its turn ended under ${HQ_OWNER_CLOSE_AFTER_MS / 1000} s ago`

/** Custom build (T2 22.12): the hold ends by itself in a moment — a report on its way to the journal or to a
 *  busy Lead — so the chat is worth another look before the next sweep. */
export function hqHoldPasses(why: string): boolean {
  return /^(?:tooFresh|unread|waiting|staleReport|noReport|queued)\b/.test(why)
}

/** Custom build (T17a): why a chat whose last turn says it can close got no owner close. */
function ownerCloseHeldWhy(session: HqLiveSession, input: HqCleanupInput): string {
  const assigned = input.onRow?.has(session.sessionId) || !!input.launch(session.sessionId)
  if (!assigned && session.role !== null && session.role !== 'lead') {
    return `role ${session.role} with no plan row or launch`
  }
  if (input.now - session.lastActivityAt < HQ_OWNER_CLOSE_AFTER_MS) {
    return TOO_FRESH_WHY
  }
  if (input.reportStatus?.(session.sessionId) === 'waiting') {
    return 'waiting: it reported NEEDS DECISION or BLOCKED, or its report is not with its Lead yet'
  }
  if (input.unseen?.has(session.sessionId)) {
    return UNSEEN_WHY
  }
  if (input.reading?.has(session.sessionId)) {
    return READING_WHY
  }
  if (assigned && !input.hasReport(session.sessionId)) {
    return 'noReport: no turn report in the journal'
  }
  return 'another rule keeps it'
}

function reasonOf(
  session: HqLiveSession,
  input: HqCleanupInput,
  handedRowTo: ReadonlyMap<string, string>
): { reason: HqCleanupReason; why: string; noReport?: true; reported?: true } | null {
  // Custom build (T15): neither a handoff, a DONE row nor quiet closes a Lead, only its own word.
  if (session.role === 'lead') {
    return explicitClose(session, input)
  }
  if (session.handedOffTo) {
    return { reason: 'parked', why: `handed off to ${session.handedOffTo}` }
  }
  const launch = input.launch(session.sessionId)
  // Why: a chat the owner opened himself is his to close — unless its last turn says it can close (T1).
  if (!launch) {
    return explicitClose(session, input)
  }
  const status = input.reportStatus?.(session.sessionId) ?? null
  // Why (C4): a chat that waits for the owner stays, whatever else says it is finished.
  if (status === 'waiting') {
    return null
  }
  // Custom build (hq-autoclose, C4 3): the chat that launched the chat now on a plan row has handed it the
  // row — chat 1 of a chain after chat 2 took over. Its handoff note is the report, none is asked for.
  // Why not a sub-lead: it launches the workers on its rows and stays their coordinator.
  const next = session.role === 'sublead' ? undefined : handedRowTo.get(session.sessionId)
  if (next) {
    return { reason: 'parked', why: `its plan row went on to ${next}` }
  }
  const quiet = input.now - session.lastActivityAt
  if (status === 'done' && input.hasReport(session.sessionId)) {
    // Why (C4 1): its last turn ended with «DONE ·» to the Lead; the row's cell may not say DONE yet.
    // Why `reported` (Codex 02.12): its row is open, so only the chat's word frees it — the close still
    // asks for its last turn's report, as a quiet chat's does; a DONE row (below) does not.
    return {
      reason: 'done',
      why: 'its turn ended with a DONE report, its turn is over',
      ...(input.doneRow?.has(session.sessionId) ? {} : { reported: true as const })
    }
  }
  if (input.doneRow?.has(session.sessionId)) {
    // Why no quiet wait (owner 29.11): closable() already needs its turn over and the tab off screen; History brings it back.
    // Why no Lead report needed (C5): the Lead wrote DONE on the row after its check; the chat is finished
    // whether or not it wrote to the Lead — the sweep tells the Lead it came without one. «noReport» is
    // the DONE it never sent the Lead (status), not the turn's own journal report.
    return {
      reason: 'done',
      why: 'its plan row is DONE, its turn is over',
      ...(status === 'done' ? {} : { noReport: true as const })
    }
  }
  const explicit = explicitClose(session, input)
  if (explicit) {
    return explicit
  }
  if (input.hasReport(session.sessionId)) {
    return quiet >= HQ_CLEANUP_QUIET_MS
      ? {
          reason: 'quiet',
          why: `launched by ${launch.by}, quiet ${minutes(quiet)}, reported`
        }
      : null
  }
  const age = input.now - launch.at
  const used =
    session.lastActivityAt > 0 && session.lastActivityAt - launch.at >= EMPTY_ACTIVITY_SLACK_MS
  return age >= HQ_CLEANUP_EMPTY_MS && quiet >= HQ_CLEANUP_EMPTY_MS && !used
    ? {
        reason: 'empty',
        why: `launched by ${launch.by} ${minutes(age)} ago and never used`
      }
    : null
}

// A finished worker can still hold a lock after the Lead moved its DONE row out of the plan.
function explicitClose(
  session: HqLiveSession,
  input: HqCleanupInput
): { reason: 'owner'; why: string; noReport?: true; reported?: true } | null {
  const assigned = input.onRow?.has(session.sessionId) || !!input.launch(session.sessionId)
  if (
    (!assigned && session.role !== null && session.role !== 'lead') ||
    session.lastActivityAt <= 0 ||
    input.now - session.lastActivityAt < HQ_OWNER_CLOSE_AFTER_MS
  ) {
    return null
  }
  // Why: a chat that told its Lead / someone «NEEDS DECISION» or «BLOCKED» waits, whatever its last line says.
  if (input.reportStatus?.(session.sessionId) === 'waiting') {
    return null
  }
  if (!hqSaidItCanClose(session, input.lastSaid?.(session.sessionId))) {
    return null
  }
  if (input.unseen?.has(session.sessionId) || input.reading?.has(session.sessionId)) {
    return null
  }
  if (assigned && !input.hasReport(session.sessionId)) {
    return null
  }
  return {
    reason: 'owner',
    why: 'its last turn ended «Чат можно закрывать»',
    ...(assigned ? { reported: true as const } : {})
  }
}

/** Custom build (hq-smart-close, 07.12): what keeps a chat the rules above would close; null: nothing. A handoff
 *  to a live successor always closes; anything else stays for a coordinator, a plan's Lead, or last words that
 *  wait. Custom build (T2 22.12): the reason by its own name — one «heldBack» for all hid the real one. */
function heldBackWhy(
  session: HqLiveSession,
  input: HqCleanupInput,
  coordinators: ReadonlyMap<string, string>
): string | null {
  if (hqFreedByHandoff(session, input.sessions, input.planLeads ?? [], input.liveSessionOf)) {
    return null
  }
  const runs = coordinators.get(session.sessionId)
  if (runs) {
    return `coordinates: it launched ${runs}, still open`
  }
  const saidSo = hqSaidItCanClose(session, input.lastSaid?.(session.sessionId))
  const lead = hqLeadHoldWhy(session, saidSo, { ...input, planLeads: input.planLeads ?? [] })
  if (lead) {
    return lead
  }
  if (!input.lastSaid) {
    return null
  }
  const said = input.lastSaid(session.sessionId)
  // Why: a chat whose reply was not read this sweep waits for the next one. Even a launch that looks never
  // used (Codex 07.12, r2): a short question within its first minutes leaves no activity the sweep sees.
  if (said === undefined) {
    return input.now - session.lastActivityAt < HQ_OWNER_CLOSE_AFTER_MS
      ? TOO_FRESH_WHY
      : 'unread: its last turn did not finish, or its journal could not be read'
  }
  return hqLastWordsHold(said?.text)
}

/** Why its last words keep a chat open; null when they do not. */
export function hqLastWordsHold(text: string | null | undefined): string | null {
  if (hqSaysWaiting(text)) {
    return 'waits: its last reply says BLOCKED or NEEDS DECISION'
  }
  return hqKeepsOpen(text) ? 'asks: its last reply asks something or says «Не закрывай»' : null
}

/** Custom build (owner 19.12): ~80 tabs sat 2–15 days — owner-opened and codex-fix chats without the closing
 *  line, workers on rows no one marked DONE, Leads with no live team, tabs whose process had ended. Past
 *  HQ_CLEANUP_STALE_MS such a chat goes to History; a message with --revive (always, to a Lead) brings it back. */
function staleOf(
  session: HqLiveSession,
  input: HqCleanupInput,
  coordinators: ReadonlyMap<string, string>
): { reason: HqCleanupReason; why: string; noReport?: true; reported?: true } | null {
  const quiet = input.now - session.lastActivityAt
  if (
    !session.tabOpen ||
    session.pinned ||
    (session.state !== 'done' && session.state !== 'closed') ||
    session.midTurn ||
    hqChatInSight(session) ||
    hqOwnerIn(session, input.now) ||
    session.worktreeId === null ||
    quiet < HQ_CLEANUP_STALE_MS ||
    coordinators.has(session.sessionId) ||
    input.reportStatus?.(session.sessionId) === 'waiting' ||
    input.reading?.has(session.sessionId) ||
    !input.lastSaid
  ) {
    return null
  }
  const said = input.lastSaid(session.sessionId)
  if (
    said === undefined ||
    hqLastWordsHold(said?.text) ||
    hqLeadHoldWhy(session, true, { ...input, planLeads: input.planLeads ?? [] })
  ) {
    return null
  }
  return { reason: 'stale', why: `finished, quiet ${minutes(quiet)}, nothing waits on it` }
}

/** The chats to close now, the quietest first, at most five. */
export function decideHqChatCleanup(input: HqCleanupInput): HqCleanupAction[] {
  // Why (hq-smart-close): plans not read could name a chat as their Lead — then nothing closes, as with rows.
  if (!input.onRow || input.planLeads === null) {
    return []
  }
  const doneRow = input.doneRow
  // Why: a DONE row no longer holds its chat (B1), nor does a DONE report (C4); a chat with any open row stays held.
  const freed = (id: string): boolean =>
    doneRow?.has(id) === true || input.reportStatus?.(id) === 'done'
  const onRow = new Set([...input.onRow].filter((id) => !freed(id)))
  const byId = new Map(input.sessions.map((session) => [session.sessionId, session]))
  // Why (C4 3): who launched each chat now on a row. Custom build (hq-smart-close, 07.12): only a holder that
  // goes on with its launcher's thread, as a worker's or a Lead's successor does, took the row over; a Lead
  // that launched a worker onto another row handed nothing.
  const goesOnWith = laterChatOf(input.sessions, input.threadExists)
  const handedRowTo = new Map<string, string>()
  for (const holder of input.onRow) {
    const by = input.launch(holder)?.by
    const next = byId.get(holder)
    const first = by ? byId.get(by) : undefined
    if (by && by !== holder && next && first && goesOnWith(first, next)) {
      handedRowTo.set(by, holder)
    }
  }
  const coordinators = hqCoordinators(
    input.sessions,
    input.launch,
    input.leadOf,
    input.planLeads,
    input.liveSessionOf,
    input.threadExists
  )
  const found: (HqCleanupAction & { quietSince: number })[] = []
  for (const session of input.sessions) {
    if (input.only && !input.only.has(session.sessionId)) {
      continue
    }
    const saidSo = hqSaidItCanClose(session, input.lastSaid?.(session.sessionId))
    const freedByNext = hqFreedByHandoff(
      session,
      input.sessions,
      input.planLeads ?? [],
      input.liveSessionOf
    )
    const usual = closable(session, input.now, saidSo)
      ? onRow.has(session.sessionId) && !freedByNext
        ? explicitClose(session, input)
        : reasonOf(session, input, handedRowTo)
      : null
    // A stale report will fail the final check. Don't let it take a slot every sweep.
    const fresh =
      (usual?.reported || usual?.reason === 'quiet') &&
      !input.hasReport(session.sessionId, session.lastActivityAt - HQ_REPORT_GRACE_MS)
        ? null
        : usual
    const held = fresh ? heldBackWhy(session, input, coordinators) : null
    const ordinary = fresh && !held ? fresh : null
    // Why (Codex 19.12): a quiet close waits for a report the stale chat may never write; stale goes first.
    const verdict =
      ordinary && ordinary.reason !== 'quiet'
        ? ordinary
        : (staleOf(session, input, coordinators) ?? ordinary)
    if (!verdict && input.held) {
      const why = cleanupHeldWhy(session, input, { usual, fresh, held })
      input.held(session.sessionId, session.address ?? session.sessionId, why)
    }
    if (verdict && session.worktreeId) {
      found.push({
        kind: 'cleanup',
        sessionId: session.sessionId,
        worktreeId: session.worktreeId,
        address: session.address,
        reason: verdict.reason,
        why: verdict.why,
        ...(verdict.noReport ? { noReport: true as const } : {}),
        ...(verdict.reported ? { reported: true as const } : {}),
        quietSince: session.lastActivityAt
      })
    }
  }
  found.sort((a, b) => a.quietSince - b.quietSince)
  for (const late of found.slice(HQ_CLEANUP_MAX_PER_SWEEP)) {
    input.held?.(
      late.sessionId,
      late.address ?? late.sessionId,
      `queued: over ${HQ_CLEANUP_MAX_PER_SWEEP} closes this sweep`
    )
  }
  return found
    .slice(0, HQ_CLEANUP_MAX_PER_SWEEP)
    .map(({ quietSince: _quietSince, ...action }) => action)
}

/** Custom build (T17a): a chat a rule picked, or whose last turn says it can close, and why it stays. */
function cleanupHeldWhy(
  session: HqLiveSession,
  input: HqCleanupInput,
  step: { usual: { reason: HqCleanupReason } | null; fresh: unknown; held: string | null }
): string | null {
  if (step.usual && !step.fresh) {
    return `staleReport: its ${step.usual.reason} close waits for this turn's report`
  }
  if (step.held) {
    return step.held
  }
  if (!session.tabOpen || session.state !== 'done' || session.midTurn) {
    return null
  }
  if (!hqSaidItCanClose(session, input.lastSaid?.(session.sessionId))) {
    return null
  }
  return notClosableWhy(session, input.now, true) ?? ownerCloseHeldWhy(session, input)
}
