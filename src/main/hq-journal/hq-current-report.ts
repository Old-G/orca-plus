import { HQ_JOURNAL_KIND, HQ_JOURNAL_REPORT_SOURCE } from '../../shared/hq-journal'
import type { HqThreadsDeps } from './hq-journal-threads'
import { statusOf } from './hq-report-notice'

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
    (recent[0].at - explicit.at <= 120_000 ||
      pulse.list({ dedupeKey: `worker-report:${explicit.id}`, limit: 1 })[0]?.status === 'open')
      ? explicit
      : recent[0]
  const latest = question?.source === 'worker-report-recovery' ? recent[0] : (question ?? last)
  return { recent, latest }
}
