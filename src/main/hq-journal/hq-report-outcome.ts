import { createHash } from 'node:crypto'
import { HQ_JOURNAL_KIND, type HqJournalEntry } from '../../shared/hq-journal'
import { hqReportStatus } from '../hq-sessions/hq-report-status'
import { DELIVERY_CARD_SOURCE } from './hq-current-report'
import { journalEntryAsInput } from './hq-journal-adapters'
import type { NativeReceipt, RelayDeps } from './hq-parent-reports'
import { statusOf } from './hq-report-notice'

export const PENDING = 'chat.report-delivery'
export const SOURCE = 'worker-report'

export function operationIdOf(row: HqJournalEntry): string {
  const digest = createHash('sha256').update(row.id).digest('hex').slice(0, 32)
  return `${String(row.at).padStart(13, '0')}-${digest}`
}

/** How a worker's report ends: taken by a Lead, dropped quietly, or the owner's card. */
export function createHqReportOutcome(deps: Pick<RelayDeps, 'pulse' | 'now'>) {
  const { pulse } = deps
  const asks = (report: HqJournalEntry) => statusOf(report) !== 'TURN REPORT'
  const continuationOf = (id: string) => (pulse.deliverySession ? pulse.deliverySession(id) : id)
  const continued = (id: string) => continuationOf(id) !== id

  /** The one place a card is made: only for an ask, and only while no other chat carries it on. */
  function recover(job: HqJournalEntry, report: HqJournalEntry, reason: string) {
    if (!asks(report) || (job.sessionId && continued(job.sessionId))) {
      pulse.record([journalEntryAsInput(job, { status: 'dropped' })])
      return
    }
    const asking = report.needs.startsWith('owner:') && report.status === 'open'
    pulse.record([
      journalEntryAsInput(job, { status: 'dropped' }),
      journalEntryAsInput(job, {
        at: deps.now(),
        kind: asking ? PENDING : HQ_JOURNAL_KIND.chatReport,
        title: `Check report delivery · ${reason}. Review the supervising chat.`,
        body: report.body ?? report.title,
        status: asking ? 'done' : 'open',
        needs: asking ? 'nobody' : 'owner:decide',
        refId: job.sessionId,
        source: DELIVERY_CARD_SOURCE,
        dedupeKey: `${SOURCE}:recovery:${report.id}`
      })
    ])
  }

  const rowOf = (dedupeKey: string) => pulse.list({ dedupeKey, limit: 1 })[0]

  /** Whether the chat's next report settles an unsent question: it reached someone, or asks by itself. */
  function carriedBy(next: HqJournalEntry): boolean | 'pending' {
    const delivery = rowOf(`${SOURCE}:${next.id}`)?.status
    if (delivery === 'open') {
      return asks(next) || 'pending'
    }
    return (
      delivery === 'done' ||
      next.needs.startsWith('owner:') ||
      hqReportStatus(next.body) === 'done' ||
      !!rowOf(`${SOURCE}:recovery:${next.id}`)
    )
  }

  /** A question no Lead got outlives a later report that no Lead got either. */
  function superseded(job: HqJournalEntry, report: HqJournalEntry, next?: HqJournalEntry) {
    if (next && next.id !== report.id && asks(report)) {
      const carried = carriedBy(next)
      if (carried === 'pending') {
        return
      }
      if (!carried) {
        recover(job, report, 'no open supervising chat')
        return
      }
    }
    pulse.record([journalEntryAsInput(job, { status: 'dropped' })])
  }

  function accepted(
    job: HqJournalEntry,
    report: HqJournalEntry,
    receipt: NativeReceipt,
    card?: HqJournalEntry
  ) {
    const receiver = pulse.getSession(receipt.sessionId)
    if (!receiver) {
      return
    }
    pulse.record([
      journalEntryAsInput(job, { status: 'done' }),
      ...(card ? [journalEntryAsInput(card, { status: 'done' })] : []),
      journalEntryAsInput(job, {
        workspace: receiver.workspace,
        project: receiver.project,
        address: receiver.address,
        sessionId: receipt.sessionId,
        kind: HQ_JOURNAL_KIND.chatMessage,
        at: receipt.at,
        title: `${statusOf(report)} · ${receipt.kind} · ${report.address ?? job.sessionId}`,
        refId: job.sessionId,
        status: 'done',
        dedupeKey: `${SOURCE}:accepted:${report.id}`
      })
    ])
  }

  return { asks, continuationOf, continued, recover, superseded, accepted }
}
