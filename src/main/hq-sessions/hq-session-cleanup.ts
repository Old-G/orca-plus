// Custom build (hq-dispatcher-cleanup, A5 28.11): which open chats the dispatcher's sweep closes to
// History by itself — only finished chats off every plan row, that the owner neither opened himself nor
// is looking at: parked after a handoff, launched by another chat and quiet with a report, or launched
// and never used. A close is the tab's ×; History brings the chat back.
// Custom build (chat-kept-while-shown, 05.12): a chat in sight — a pane's active tab or the right sidebar's
// Chat panel, window focused or not — never closes, however long it is quiet.
import {
  HQ_CLEANUP_EMPTY_MS,
  HQ_CLEANUP_MAX_PER_SWEEP,
  HQ_CLEANUP_QUIET_MS,
  hqChatInSight,
  type HqCleanupReason,
  type HqLiveSession,
  type HqSweepAction
} from '../../shared/hq-sessions'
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

/** An owner's chat the sweep may read the last reply of: no role, nobody launched it, finished, off screen, and
 *  its turn ended long enough ago for the Stop hooks to be through. */
export function hqOwnerCloseCandidate(
  session: HqLiveSession,
  launched: boolean,
  now: number
): boolean {
  return (
    session.role === null &&
    !launched &&
    session.tabOpen &&
    session.state === 'done' &&
    !session.midTurn &&
    !hqChatInSight(session) &&
    session.worktreeId !== null &&
    now - session.lastActivityAt >= HQ_OWNER_CLOSE_AFTER_MS
  )
}

/** The reply's last line says the chat can close, and nothing in it asks to keep it open. */
export function hqSaysCanClose(text: string | null | undefined): boolean {
  const body = text ?? ''
  const last = body.split('\n').findLast((line) => line.trim() !== '') ?? ''
  return CAN_CLOSE_LINE.test(last.trim()) && !KEEP_OPEN.test(body)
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
  /** Custom build (hq-owner-autoclose, T1): the chat's last reply in the journal and when it ended. */
  lastSaid?: (sessionId: string) => { text: string; at: number } | null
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

/** The chats to close now, the quietest first, at most five. */
export function decideHqChatCleanup(input: HqCleanupInput): HqCleanupAction[] {
  if (!input.onRow) {
    return []
  }
  const doneRow = input.doneRow
  // Why: a DONE row no longer holds its chat (B1), nor does a DONE report (C4); a chat with any open row stays held.
  const freed = (id: string): boolean =>
    doneRow?.has(id) === true || input.reportStatus?.(id) === 'done'
  const onRow = new Set([...input.onRow].filter((id) => !freed(id)))
  // Why (C4 3): who launched each chat now on a row; a Lead launching its workers is not a handover.
  const handedRowTo = new Map<string, string>()
  for (const holder of input.onRow) {
    const by = input.launch(holder)?.by
    if (by && by !== holder) {
      handedRowTo.set(by, holder)
    }
  }
  const found: (HqCleanupAction & { quietSince: number })[] = []
  for (const session of input.sessions) {
    if (!closable(session, onRow, input.now)) {
      continue
    }
    const verdict = reasonOf(session, input, handedRowTo)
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
