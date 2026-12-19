/* eslint-disable max-lines -- Why: custom build (owner 19.12) adds the BLOCKED line rule; the close rules read best in one file */
// Custom build (hq-dispatcher-cleanup, A5 28.11): which open chats the dispatcher's sweep closes to
// History by itself — only finished chats off every plan row, that the owner neither opened himself nor
// is looking at: parked after a handoff, launched by another chat and quiet with a report, or launched
// and never used. A close is the tab's ×; History brings the chat back.
// Custom build (chat-kept-while-shown, 05.12): a chat in sight — a pane's active tab or the right sidebar's
// Chat panel, window focused or not — never closes, however long it is quiet.
// Custom build (hq-smart-close, owner 07.12: «чаты должны закрываться умно»): a chat's last words decide for
// every chat — «Не закрывай» or a question to the owner keeps it, whatever freed it, unless it handed off to a
// live successor; a chat that launched live chats or leads a plan is their coordinator and stays.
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
import { markdownCodeFenceRanges } from '../../shared/markdown/markdown-html-comment-guard'
import type { HqPlanLeadRef } from '../hq-journal/hq-lead-plan-line'
import { hqReportStatus, type HqReportStatus } from './hq-report-status'
import { hqOwnerIn } from './hq-session-decide'

/** Why: a launch's first sighting lands a moment after it; activity this close to the launch is no turn. */
const EMPTY_ACTIVITY_SLACK_MS = 5 * 60_000

/**
 * Custom build (hq-owner-autoclose, T1 02.12): an owner's chat closes this long after its turn ended — Orca's
 * own Stop hook marks the turn done while the other Stop hooks (the handoff that writes the chat's summary
 * and tells its Lead) still run; closing the tab before they end would cut them off.
 */
export const HQ_OWNER_CLOSE_AFTER_MS = 2 * 60_000
/** Why: a turn's report reaches the journal within a sync of its end; an older one is a past turn's. */
const OWNER_REPORT_GRACE_MS = 2 * 60_000
const CAN_CLOSE_LINE = /^[^\p{L}]*Чат можно закрывать[^\p{L}]*$/u
const KEEP_OPEN = /не закрывай/iu
/** Why: a question to the owner sits at the end of a reply, before its closing lines. */
const LAST_WORDS_LINES = 8
// Why (Codex 07.12): «Выкатить сейчас? Могу сегодня.» asks too — a «?» ending a sentence, not a URL's «?q=».
const ENDS_ASKING = /\?[*_`)»"'.]*(?:\s|$)/u
// Why: the owner's choices are written «… : a / b?», «а / б / в» — one letter, spaced slashes.
const OFFERS_CHOICE = /(?<![\p{L}\p{N}])\p{L}\s+\/\s+\p{L}(?![\p{L}\p{N}])/u

/** Custom build (hq-smart-close, 07.12): the reply keeps its chat open — «Не закрывай» anywhere, or a question
 *  or an «a / b» choice in its last lines: it waits for the owner's answer, whatever line follows it. */
export function hqKeepsOpen(text: string | null | undefined): boolean {
  const body = text ?? ''
  if (KEEP_OPEN.test(body)) {
    return true
  }
  // Why (Codex 07.12): code in a fence (`return a / b`) is no question to the owner. The Markdown parser finds
  // the fences (Codex 07.12, r2): ```x``` opening a line is an inline span, and the question after it stays.
  let prose = ''
  let from = 0
  for (const [start, end] of markdownCodeFenceRanges(body)) {
    prose += `${body.slice(from, start)}\n`
    from = end
  }
  prose += body.slice(from)
  const lines = prose
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .slice(-LAST_WORDS_LINES)
  return lines.some((line) => ENDS_ASKING.test(line) || OFFERS_CHOICE.test(line))
}

// Why upper case: the report format; «blocked by CI» in prose is no status. Any line, with a row id or a list mark.
const WAITS_LINE =
  /^[\s*_>#-]*(?:\S*\d\S*\s*[:·-]?\s*)?[*_]*(?:NEEDS DECISION|BLOCKED)(?![\p{L}\p{N}])/mu

/** Custom build (owner 19.12): a reply with a BLOCKED / NEEDS DECISION line waits for its Lead or the owner —
 *  it outranks a closing «Чат можно закрывать»; the chat's next turn (the answer came) decides anew. */
export function hqSaysWaiting(text: string | null | undefined): boolean {
  return WAITS_LINE.test(text ?? '')
}

/** The reply's last line says the chat can close, and nothing in it asks to keep it open. */
export function hqSaysCanClose(text: string | null | undefined): boolean {
  const body = text ?? ''
  const last = body.split('\n').findLast((line) => line.trim() !== '') ?? ''
  return CAN_CLOSE_LINE.test(last.trim()) && !hqKeepsOpen(body) && !hqSaysWaiting(body)
}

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
export function hqLeadsAPlan(
  refs: readonly HqPlanLeadRef[],
  session: HqLiveSession,
  liveOf?: HqLiveSessionOf
): boolean {
  const tokens = tokensOf(session)
  return refs.some((ref) => currentLeadWords(ref, liveOf).some((word) => tokens.has(word)))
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

/** Custom build (hq-smart-close, 07.12): a chat with live chats it launched coordinates them, role or not —
 *  a successor on its own thread and a Lead it handed its plan to («was: <it>» in the plan) are not its team.
 *  The sweep asks it, and the close asks it again on a fresh snapshot (Codex 07.12, r2). */
export function hqCoordinators(
  sessions: readonly HqLiveSession[],
  launch: (sessionId: string) => HqChatLaunchRef | null,
  planLeads: readonly HqPlanLeadRef[] | null | undefined,
  liveOf?: HqLiveSessionOf
): Set<string> {
  const byId = new Map(sessions.map((session) => [session.sessionId, session]))
  const coordinators = new Set<string>()
  for (const child of sessions) {
    const by = launch(child.sessionId)?.by
    const parent = by ? byId.get(by) : undefined
    if (
      by &&
      by !== child.sessionId &&
      child.tabOpen &&
      child.state !== 'closed' &&
      !(
        child.role === 'lead' &&
        parent &&
        planLeads &&
        passedPlanTo(planLeads, parent, child, liveOf)
      ) &&
      parent?.handedOffTo !== child.sessionId &&
      (!child.address || child.address !== parent?.address)
    ) {
      coordinators.add(by)
    }
  }
  return coordinators
}

export type HqChatLaunchRef = { by: string; at: number }

export type HqCleanupInput = {
  sessions: readonly HqLiveSession[]
  /** The live chats on a plan row now; null when not known — then nothing closes. */
  onRow: ReadonlySet<string> | null
  /** Custom build (hq-organism, B1): chats whose every plan row is DONE — off the row, closed as soon as its turn ends. */
  doneRow?: ReadonlySet<string> | null
  /** Who launched the chat with `orca agent launch`, and when; null for a chat the owner opened. */
  launch: (sessionId: string) => HqChatLaunchRef | null
  /** The chat has a report in the journal. */
  hasReport: (sessionId: string) => boolean
  /**
   * Custom build (hq-autoclose, C4): what the chat's last report says to its Lead — «DONE ·» frees the chat
   * at once, whatever its plan row says; «NEEDS DECISION» / «BLOCKED» keeps it open for the owner.
   */
  reportStatus?: (sessionId: string) => HqReportStatus | null
  /** Custom build (hq-owner-autoclose, T1): the chat's last reply in the journal and when it ended; null when
   *  it has none. Custom build (hq-smart-close): undefined — not read (yet) — closes nothing but a handoff. */
  lastSaid?: (sessionId: string) => { text: string; at: number } | null | undefined
  /** Custom build (hq-smart-close, 07.12): the plans' `Lead chat:` lines; a chat named there is no one's to close. */
  planLeads?: readonly HqPlanLeadRef[] | null
  /** The chat a session's handoffs led to; a Lead line naming an earlier session names it. */
  liveSessionOf?: HqLiveSessionOf
  now: number
}

type HqCleanupAction = Extract<HqSweepAction, { kind: 'cleanup' }>

function minutes(ms: number): string {
  const value = Math.round(ms / 60_000)
  return value >= 120 ? `${Math.round(value / 60)} h` : `${value} min`
}

/** Finished, closable at all: open, its turn over, not the owner's to read now, no Lead, no plan row. */
function closable(session: HqLiveSession, onRow: ReadonlySet<string>, now: number): boolean {
  return (
    session.tabOpen &&
    session.state === 'done' &&
    !session.midTurn &&
    !hqChatInSight(session) &&
    !hqOwnerIn(session, now) &&
    session.role !== 'lead' &&
    session.worktreeId !== null &&
    !onRow.has(session.sessionId)
  )
}

function reasonOf(
  session: HqLiveSession,
  input: HqCleanupInput,
  handedRowTo: ReadonlyMap<string, string>
): { reason: HqCleanupReason; why: string; noReport?: true; reported?: true } | null {
  if (session.handedOffTo) {
    return { reason: 'parked', why: `handed off to ${session.handedOffTo}` }
  }
  const launch = input.launch(session.sessionId)
  // Why: a chat the owner opened himself is his to close — unless its last turn says it can close (T1).
  if (!launch) {
    return ownerCanClose(session, input)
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

/** Custom build (hq-owner-autoclose, T1 02.12, owner: «когда чат сообщает, что его можно закрывать, пусть он
 *  автоматически закрывается»): a chat without a role whose last turn ended «Чат можно закрывать». */
function ownerCanClose(
  session: HqLiveSession,
  input: HqCleanupInput
): { reason: HqCleanupReason; why: string } | null {
  if (session.role !== null || input.now - session.lastActivityAt < HQ_OWNER_CLOSE_AFTER_MS) {
    return null
  }
  // Why: a chat that told its Lead / someone «NEEDS DECISION» or «BLOCKED» waits, whatever its last line says.
  if (input.reportStatus?.(session.sessionId) === 'waiting') {
    return null
  }
  const said = input.lastSaid?.(session.sessionId) ?? null
  if (
    !said ||
    said.at < session.lastActivityAt - OWNER_REPORT_GRACE_MS ||
    // Why (Codex 04.12): a short «BLOCKED: …» reply has no report row, the reply itself says it waits.
    hqReportStatus(said.text) === 'waiting' ||
    !hqSaysCanClose(said.text)
  ) {
    return null
  }
  return { reason: 'owner', why: 'its last turn ended «Чат можно закрывать»' }
}

/** Custom build (hq-smart-close, 07.12): what keeps a chat the rules above would close. A handoff to a live
 *  successor always closes; anything else stays for a coordinator, a plan's Lead, or last words that wait. */
function heldBack(
  session: HqLiveSession,
  input: HqCleanupInput,
  coordinators: ReadonlySet<string>
): boolean {
  if (hqHandedToLive(session, input.sessions)) {
    return false
  }
  if (coordinators.has(session.sessionId)) {
    return true
  }
  if (input.planLeads && hqLeadsAPlan(input.planLeads, session, input.liveSessionOf)) {
    return true
  }
  if (!input.lastSaid) {
    return false
  }
  const said = input.lastSaid(session.sessionId)
  // Why: a chat whose reply was not read this sweep waits for the next one. Even a launch that looks never
  // used (Codex 07.12, r2): a short question within its first minutes leaves no activity the sweep sees.
  if (said === undefined) {
    return true
  }
  return hqKeepsOpen(said?.text) || hqSaysWaiting(said?.text)
}

/** Custom build (owner 19.12): ~80 tabs sat 2–15 days — owner-opened and codex-fix chats without the closing
 *  line, workers on rows no one marked DONE, Leads with no live team, tabs whose process had ended. Past
 *  HQ_CLEANUP_STALE_MS such a chat goes to History; a message with --revive (always, to a Lead) brings it back. */
function staleOf(
  session: HqLiveSession,
  input: HqCleanupInput,
  coordinators: ReadonlySet<string>
): { reason: HqCleanupReason; why: string; noReport?: true; reported?: true } | null {
  const quiet = input.now - session.lastActivityAt
  if (
    !session.tabOpen ||
    (session.state !== 'done' && session.state !== 'closed') ||
    session.midTurn ||
    hqChatInSight(session) ||
    hqOwnerIn(session, input.now) ||
    session.worktreeId === null ||
    quiet < HQ_CLEANUP_STALE_MS ||
    coordinators.has(session.sessionId) ||
    input.reportStatus?.(session.sessionId) === 'waiting' ||
    !input.lastSaid
  ) {
    return null
  }
  const said = input.lastSaid(session.sessionId)
  if (said === undefined || hqKeepsOpen(said?.text) || hqSaysWaiting(said?.text)) {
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
  // goes on with its launcher's thread — the same address, as a worker's or a Lead's successor does — took
  // the row over; a Lead that launched a worker onto another row handed nothing.
  const handedRowTo = new Map<string, string>()
  for (const holder of input.onRow) {
    const by = input.launch(holder)?.by
    const address = byId.get(holder)?.address
    if (by && by !== holder && address && address === byId.get(by)?.address) {
      handedRowTo.set(by, holder)
    }
  }
  const coordinators = hqCoordinators(
    input.sessions,
    input.launch,
    input.planLeads,
    input.liveSessionOf
  )
  const found: (HqCleanupAction & { quietSince: number })[] = []
  for (const session of input.sessions) {
    const usual = closable(session, onRow, input.now) ? reasonOf(session, input, handedRowTo) : null
    const ordinary = usual && !heldBack(session, input, coordinators) ? usual : null
    // Why (Codex 19.12): a quiet close waits for a report the stale chat may never write; stale goes first.
    const verdict =
      ordinary && ordinary.reason !== 'quiet'
        ? ordinary
        : (staleOf(session, input, coordinators) ?? ordinary)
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
  return found
    .sort((a, b) => a.quietSince - b.quietSince)
    .slice(0, HQ_CLEANUP_MAX_PER_SWEEP)
    .map(({ quietSince: _quietSince, ...action }) => action)
}
