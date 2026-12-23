import {
  HQ_JOURNAL_KIND,
  HQ_JOURNAL_REPORT_SOURCE,
  type HqJournalQuery
} from '../../shared/hq-journal'
import type { HqThreadsDeps } from './hq-journal-threads'
import { statusOf } from './hq-report-notice'

export const DELIVERY_CARD_SOURCE = 'worker-report-recovery'

export function currentReport(pulse: Pick<HqThreadsDeps['pulse'], 'list'>, child: string) {
  // A delivery card is a row of the same chat and kind, but never the chat's own words.
  const own = (query: Partial<HqJournalQuery>) =>
    pulse
      .list({ sessionId: child, kind: HQ_JOURNAL_KIND.chatReport, limit: 16, ...query })
      .filter((row) => row.source !== DELIVERY_CARD_SOURCE)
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
