import {
  HQ_DELIVERY_CARD_SOURCE,
  HQ_JOURNAL_KIND,
  HQ_JOURNAL_REPORT_SOURCE,
  HQ_OWNER_CARD_SOURCES,
  type HqJournalEntry,
  type HqJournalInput,
  type HqJournalQuery
} from '../../shared/hq-journal'
import { journalEntryAsInput } from './hq-journal-adapters'
import type { HqThreadsDeps } from './hq-journal-threads'
import { statusOf } from './hq-report-notice'

export const DELIVERY_CARD_SOURCE = HQ_DELIVERY_CARD_SOURCE

/** The owner's cards are rows of the same chat and kind, but never the chat's own words. */
export const isChatsOwnReport = (row: Pick<HqJournalEntry, 'source'>): boolean =>
  row.source === null || !HQ_OWNER_CARD_SOURCES.includes(row.source)
export const REPORT_DELIVERY_KIND = 'chat.report-delivery'

export const carriedQuestionKey = (reportId: string) => `worker-report:carried:${reportId}`

/** A question whose chat another one continues: off the owner's list, still offered to that chat's Lead. */
export function carriedQuestion(row: HqJournalEntry, reportId: string, at: number): HqJournalInput {
  return journalEntryAsInput(row, {
    at,
    kind: REPORT_DELIVERY_KIND,
    title: 'Question awaiting the Lead of the chat that continues this one',
    status: 'open',
    needs: 'nobody',
    replyTo: reportId,
    source: DELIVERY_CARD_SOURCE,
    dedupeKey: carriedQuestionKey(reportId)
  })
}

export function currentReport(pulse: Pick<HqThreadsDeps['pulse'], 'list'>, child: string) {
  const own = (query: Partial<HqJournalQuery>) =>
    pulse
      .list({ sessionId: child, kind: HQ_JOURNAL_KIND.chatReport, limit: 16, ...query })
      .filter(isChatsOwnReport)
  const recent = own({}).slice(0, 2)
  const question = own({ needs: 'owner', status: 'open' })[0]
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
    (recent[0].at - explicit.at <= 120_000 ||
      pulse.list({ dedupeKey: `worker-report:${explicit.id}`, limit: 1 })[0]?.status === 'open')
      ? explicit
      : recent[0]
  return { recent, latest: question ?? last }
}

/** Whether an answered question is still the last word of its chat: no later report, no chat after it. */
export function hqStillAsked(
  pulse: Pick<HqThreadsDeps['pulse'], 'list' | 'deliverySession' | 'liveSessionOf'>,
  question: HqJournalEntry
): boolean {
  const id = question.sessionId
  if (!id || currentReport(pulse, id).recent[0]?.id !== question.id) {
    return false
  }
  const continued = (pulse.deliverySession ?? pulse.liveSessionOf)?.(id)
  return continued === undefined || continued === id
}

/** The question again, its answer taken back unsent. A new row, since a closed one never opens; marked as
 *  a handoff marks its copy, so readers know it for the same question. */
export function hqAskedAgain(row: HqJournalEntry, dedupeKey: string, at: number): HqJournalInput {
  return journalEntryAsInput(row, {
    at,
    body: row.body,
    links: row.links,
    status: 'open',
    replyTo: row.id,
    source: 'handoff',
    dedupeKey
  })
}

/** The chat's own report before this one: what it sent to a Lead since then belongs to this report. */
export function previousReportAt(
  pulse: Pick<HqThreadsDeps['pulse'], 'list'>,
  report: HqJournalEntry
): number {
  const rows = pulse
    .list({
      sessionId: report.sessionId ?? undefined,
      kind: HQ_JOURNAL_KIND.chatReport,
      limit: 200
    })
    .filter(isChatsOwnReport)
  const index = rows.findIndex((row) => row.id === report.id)
  return index === -1 ? report.at - 1 : (rows[index + 1]?.at ?? 0)
}
