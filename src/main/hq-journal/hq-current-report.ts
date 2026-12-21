import {
  HQ_JOURNAL_KIND,
  HQ_JOURNAL_REPORT_SOURCE,
  type HqJournalEntry
} from '../../shared/hq-journal'
import type { HqThreadsDeps } from './hq-journal-threads'
import { statusOf } from './hq-report-notice'

/** One turn can leave two rows, the Stop hook's and the finished chat's, this far apart at most. */
const SAME_TURN_MS = 120_000
const TURN_ROWS = 16
const TURN_SOURCES = new Set([HQ_JOURNAL_REPORT_SOURCE, 'chat-finished'])

/** When the turn `report` closes can have begun: right after the last report of the turn before it. */
export function turnSince(
  pulse: Pick<HqThreadsDeps['pulse'], 'list'>,
  child: string,
  report: HqJournalEntry
): number {
  const rows = pulse
    .list({ sessionId: child, kind: HQ_JOURNAL_KIND.chatReport, limit: TURN_ROWS })
    .filter((row) => TURN_SOURCES.has(row.source))
  const index = rows.findIndex((row) => row.id === report.id)
  if (index === -1) {
    return report.at
  }
  const [older, before] = rows.slice(index + 1)
  const twin = older && older.source !== report.source && report.at - older.at <= SAME_TURN_MS
  return ((twin ? before : older)?.at ?? -1) + 1
}

export function currentReport(pulse: Pick<HqThreadsDeps['pulse'], 'list'>, child: string) {
  const recent = pulse.list({ sessionId: child, kind: HQ_JOURNAL_KIND.chatReport, limit: 2 })
  const question = pulse.list({
    sessionId: child,
    kind: HQ_JOURNAL_KIND.chatReport,
    needs: 'owner',
    status: 'open',
    limit: 1
  })[0]
  // A stop summary must not replace the question its worker just sent.
  const explicit =
    recent[0]?.source === 'chat-finished'
      ? pulse.list({
          sessionId: child,
          kind: HQ_JOURNAL_KIND.chatReport,
          source: HQ_JOURNAL_REPORT_SOURCE,
          limit: 1
        })[0]
      : undefined
  const last =
    explicit &&
    explicit.status !== 'dropped' &&
    statusOf(explicit) === 'WAITING FOR LEAD' &&
    (recent[0].at - explicit.at <= SAME_TURN_MS ||
      pulse.list({ dedupeKey: `worker-report:${explicit.id}`, limit: 1 })[0]?.status === 'open')
      ? explicit
      : recent[0]
  const latest = question?.source === 'worker-report-recovery' ? recent[0] : (question ?? last)
  return { recent, latest }
}
