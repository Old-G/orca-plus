import {
  HQ_JOURNAL_KIND,
  HQ_JOURNAL_REPORT_SOURCE,
  type HqJournalEntry
} from '../../shared/hq-journal'
import type { HqThreadsDeps } from './hq-journal-threads'
import { normalized, statusOf } from './hq-report-notice'

/** One turn can leave two rows, the Stop hook's and the finished chat's, this far apart at most. */
const SAME_TURN_MS = 120_000
const TURN_ROWS = 16
const TURN_SOURCES = new Set([HQ_JOURNAL_REPORT_SOURCE, 'chat-finished'])
const SAME_OPENING = 40

/** A row's closing words without the marks only one of the rows keeps, and what `orca hq report` puts under them. */
function closing(row: HqJournalEntry): { words: string; under: string } {
  const [words, ...under] = (row.body ?? row.title).split(/\n(?=(?:Next|Question|Waiting on): )/)
  const plain = (text: string): string =>
    normalized(text.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[`*_#>~]/g, ''))
  return { words: plain(words), under: plain(under.join('\n')) }
}

/** Why by words (Codex pre-ship 22.12): the owner can type the next turn's prompt within seconds, and that
 *  leaves no row; but the two rows of one turn hold the same closing words. */
function sameTurnWords(a: HqJournalEntry, b: HqJournalEntry): boolean {
  const [x, y] = [closing(a), closing(b)]
  if (x.under && y.under && x.under !== y.under) {
    return false
  }
  return (
    x.words === y.words ||
    (Math.min(x.words.length, y.words.length) >= SAME_OPENING &&
      x.words.slice(0, SAME_OPENING) === y.words.slice(0, SAME_OPENING))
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
  const twin =
    older &&
    older.source !== report.source &&
    report.at - older.at <= SAME_TURN_MS &&
    sameTurnWords(older, report)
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
