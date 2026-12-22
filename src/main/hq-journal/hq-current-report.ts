import {
  HQ_JOURNAL_KIND,
  HQ_JOURNAL_REPORT_SOURCE,
  type HqJournalEntry
} from '../../shared/hq-journal'
import type { HqThreadsDeps } from './hq-journal-threads'
import { statusOf, withoutMarks } from './hq-report-notice'

/** One turn can leave two rows, the Stop hook's and the finished chat's, this far apart at most. */
const SAME_TURN_MS = 120_000
const TURN_ROWS = 16
const TURN_SOURCES = new Set([HQ_JOURNAL_REPORT_SOURCE, 'chat-finished'])
/** No prompt is typed and answered this fast, so rows this close are one turn's. */
const ONE_MOMENT_MS = 1_000

/** Why so strict (Codex pre-ship 22.12, twice): the owner can type the next turn's prompt at once, and that
 *  leaves no row. A pair not known for sure costs one repeat, a wrong one loses the next turn's report. */
function sameTurn(older: HqJournalEntry, report: HqJournalEntry): boolean {
  const apart = report.at - older.at
  const words = (row: HqJournalEntry): string => withoutMarks(row.body ?? row.title)
  return (
    older.source !== report.source &&
    (apart <= ONE_MOMENT_MS || (apart <= SAME_TURN_MS && words(older) === words(report)))
  )
}

/**
 * Since when a chat's own message can already say what `report` closes its turn with: after the last report
 * of the turn before and the last message the chat got, and at this turn's very end. After an earlier one the
 * work went on, and how it ended is news.
 */
export function ownReportSince(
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
  const twin = older && sameTurn(older, report)
  const turnEnd = twin ? older.at : report.at
  const asked = pulse
    .list({ sessionId: child, kind: HQ_JOURNAL_KIND.chatMessage, source: 'chat-send', limit: 8 })
    .find((row) => row.at <= report.at)
  return Math.max(
    ((twin ? before : older)?.at ?? -1) + 1,
    (asked?.at ?? -1) + 1,
    turnEnd - SAME_TURN_MS
  )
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
