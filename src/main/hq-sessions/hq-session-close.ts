// Custom build (hq-plus-sessions): may a chat close, and the journal's row when it does — a chat closes
// only once its turn is in the journal. Custom build (hq-dispatcher-cleanup, A5): the sweep's own closes
// ask the same check, close the tab, and only then write the row.
import {
  HQ_JOURNAL_ALL_ROOMS,
  HQ_JOURNAL_KIND,
  hqJournalTitle,
  type HqSession
} from '../../shared/hq-journal'
import { hqSessionClosed, type HqMayCloseResult } from '../../shared/hq-sessions'
import type { HqSessionJournal, HqSessionsDeps } from './hq-session-journal'
import { hqSubagentsHold } from './hq-live-subagents'
import { HQ_REPORT_GRACE_MS } from './hq-session-cleanup'

/** `cleanup`: its last turn must be reported; `handoff`: a new chat took it over; `empty`: it had no turn;
 *  `done` (C5, 02.12): its plan row is DONE — the Lead checked it, no turn report is asked for.
 *  `owner` (T1, 02.12): the owner's chat said «Чат можно закрывать»; the sweep read that from the journal itself,
 *  a one-line reply makes no report row. */
export type HqCloseReason = 'cleanup' | 'handoff' | 'empty' | 'done' | 'owner'

export async function hqCloseCheck(
  deps: HqSessionsDeps,
  journal: HqSessionJournal,
  sessionId: string,
  reason: HqCloseReason
): Promise<{ ok: true; session: HqSession | null } | { ok: false; why: string }> {
  await deps.sync().catch(() => undefined)
  const session = deps.pulse.getSession(sessionId)
  // HX T1 (owner 10.12): any reason, a handoff too — running subagents' results would be lost.
  const held = (deps.subagentsHold ?? hqSubagentsHold)(sessionId)
  if (held) {
    return { ok: false, why: held }
  }
  // Why: a handoff's chat is closed the moment its successor starts; its handoff file is the report.
  if (reason !== 'handoff') {
    const live = (await deps.live()).find((candidate) => candidate.sessionId === sessionId)
    if (live?.midTurn) {
      return { ok: false, why: 'its turn has not ended' }
    }
  }
  if (session && reason === 'cleanup') {
    const report = journal.lastReport(sessionId)
    if (!report || report.at < session.lastActivityAt - HQ_REPORT_GRACE_MS) {
      return { ok: false, why: 'noReport: its last turn has no report in the journal yet' }
    }
  }
  if (reason === 'empty' && journal.lastReport(sessionId)) {
    return { ok: false, why: 'it has a report' }
  }
  return { ok: true, session }
}

function closeTitle(
  reason: HqCloseReason,
  session: HqSession | null,
  now: number,
  why?: string
): string {
  if (reason === 'handoff') {
    return `Closed to History: a new chat took ${session?.address ?? 'its work'} over`
  }
  if (reason === 'empty') {
    return 'Closed to History: launched and never used'
  }
  if (reason === 'owner') {
    return 'Closed to History: its last turn ended «Чат можно закрывать»'
  }
  // Custom build (hq-smart-close, 07.12): a DONE row's or a DONE report's close says so, not «quiet 0 min».
  if (reason === 'done' && why) {
    return `Closed to History: ${why}`
  }
  if (!session) {
    return 'Closed to History'
  }
  // Custom build (hq-organism, B1): a DONE row's chat closes after 10 min, which read «quiet 0 h».
  const minutes = Math.round((now - session.lastActivityAt) / 60_000)
  return `Closed to History: quiet ${minutes >= 120 ? `${Math.round(minutes / 60)} h` : `${minutes} min`}`
}

export function hqRecordClose(
  deps: HqSessionsDeps,
  journal: HqSessionJournal,
  sessionId: string,
  reason: HqCloseReason,
  session: HqSession | null,
  /** Custom build (hq-smart-close): the sweep's own words for its close. */
  why?: string
): void {
  // The close marker advances lastActivityAt once. A retry must not create a new journal key.
  if (session && hqSessionClosed(session)) {
    return
  }
  deps.pulse.record([
    journal.row({
      workspace: session?.workspace ?? HQ_JOURNAL_ALL_ROOMS,
      kind: HQ_JOURNAL_KIND.sessionClose,
      project: session?.project ?? null,
      address: session?.address ?? null,
      sessionId,
      title: hqJournalTitle(closeTitle(reason, session, deps.now(), why)),
      needs: 'nobody',
      status: 'done',
      refKind: 'session',
      refId: sessionId,
      dedupeKey: `${HQ_JOURNAL_KIND.sessionClose}:${sessionId}:${session?.lastActivityAt ?? 0}`
    })
  ])
  if (session) {
    // Match tab-close reconciliation: an equal-time replay of this turn must not undo the close.
    deps.pulse.noteSessions([{ ...session, state: 'closed', at: session.lastActivityAt + 1 }])
  }
}

/** The check chat cleanup asks before it closes a chat; ok writes the close row. */
export async function hqMayClose(
  deps: HqSessionsDeps,
  journal: HqSessionJournal,
  sessionId: string,
  reason: 'cleanup' | 'handoff',
  /** Custom build (hq-close-keeps-messages, T2c): asked once the journal synced, right before the row. */
  stays?: () => Promise<boolean>
): Promise<HqMayCloseResult> {
  if (!deps.enabled()) {
    return { ok: true }
  }
  const checked = await hqCloseCheck(deps, journal, sessionId, reason)
  if (!checked.ok) {
    return checked
  }
  if (await stays?.()) {
    return { ok: false, why: 'it is in use again' }
  }
  hqRecordClose(deps, journal, sessionId, reason, checked.session)
  return { ok: true }
}
