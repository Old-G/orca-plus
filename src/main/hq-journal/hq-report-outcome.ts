import { createHash } from 'node:crypto'
import { HQ_JOURNAL_KIND, type HqJournalEntry } from '../../shared/hq-journal'
import { hqSessionClosed } from '../../shared/hq-sessions'
import { hqReportStatus } from '../hq-sessions/hq-report-status'
import {
  carriedQuestion,
  carriedQuestionKey,
  currentReport,
  DELIVERY_CARD_SOURCE,
  REPORT_DELIVERY_KIND as PENDING
} from './hq-current-report'
import { journalEntryAsInput } from './hq-journal-adapters'
import type { NativeReceipt, RelayDeps } from './hq-parent-reports'
import { statusOf } from './hq-report-notice'

export { PENDING }
export const SOURCE = 'worker-report'

export function operationIdOf(row: HqJournalEntry, at = row.at): string {
  const digest = createHash('sha256').update(row.id).digest('hex').slice(0, 32)
  return `${String(at).padStart(13, '0')}-${digest}`
}

/** How a worker's report ends: taken by a Lead, dropped quietly, or the owner's card. */
export function createHqReportOutcome(deps: Pick<RelayDeps, 'pulse' | 'now'>) {
  const { pulse } = deps
  const asks = (report: HqJournalEntry) => statusOf(report) !== 'TURN REPORT'
  const continuationOf = (id: string) => (pulse.deliverySession ? pulse.deliverySession(id) : id)
  // A fork has no confirmed heir, so its question still needs someone.
  const continued = (id: string) => ![id, null].includes(continuationOf(id))

  /** The one place a card is made: only for an ask, and only while no other chat carries it on. */
  function recover(job: HqJournalEntry, report: HqJournalEntry, reason: string) {
    const carried = !!job.sessionId && continued(job.sessionId)
    if (!asks(report) || carried) {
      pulse.record([
        journalEntryAsInput(job, { status: 'dropped' }),
        ...(asks(report) ? [carriedQuestion(job, report.id, deps.now())] : [])
      ])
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
        // Not the session: the chat's next report would settle the card along with its own old rows.
        refKind: 'journal',
        refId: report.id,
        source: DELIVERY_CARD_SOURCE,
        dedupeKey: `${SOURCE}:recovery:${report.id}`
      })
    ])
  }

  const rowOf = (dedupeKey: string) => pulse.list({ dedupeKey, limit: 1 })[0]

  // Why all of them: a plain report can follow the DONE before the next pass looks.
  const doneSince = (report: HqJournalEntry) =>
    pulse
      .list({
        sessionId: report.sessionId ?? undefined,
        kind: HQ_JOURNAL_KIND.chatReport,
        limit: 16
      })
      .some(
        (row) =>
          row.source !== DELIVERY_CARD_SOURCE &&
          row.id !== report.id &&
          row.at >= report.at &&
          hqReportStatus(row.body) === 'done'
      )

  /** The chat that continues the author finished, asked for itself or closed: the question ends with it. */
  function endedByHeir(report: HqJournalEntry): boolean {
    const heir = report.sessionId && continuationOf(report.sessionId)
    if (!heir || heir === report.sessionId || !asks(report)) {
      return false
    }
    // A DONE that also asks is still the Lead's news; it ends here only once nobody could take it.
    if (hqReportStatus(report.body) === 'done' && !rowOf(carriedQuestionKey(report.id))) {
      return false
    }
    const session = pulse.getSession(heir)
    return (
      (!!session && hqSessionClosed(session)) ||
      pulse
        .list({ sessionId: heir, kind: HQ_JOURNAL_KIND.chatReport, limit: 16 })
        .some(
          (row) =>
            row.source !== DELIVERY_CARD_SOURCE &&
            row.source !== 'handoff' &&
            row.at >= report.at &&
            (asks(row) || hqReportStatus(row.body) === 'done')
        )
    )
  }

  /** Still to deliver. Only a later DONE or a later question settles a question; a plain report does not. */
  function standing(report: HqJournalEntry): boolean {
    const now = pulse.getEntry(report.id)
    if (
      !now ||
      now.status === 'dropped' ||
      (report.needs.startsWith('owner:') && now.status !== 'open') ||
      endedByHeir(report)
    ) {
      return false
    }
    const next = report.sessionId && currentReport(pulse, report.sessionId).latest
    if (!next || next.id === report.id) {
      return !!next
    }
    if (!asks(report) || doneSince(report) || next.needs.startsWith('owner:')) {
      return false
    }
    // Why the row check: a summary of the same turn can ask too, yet have no delivery of its own.
    const delivery = rowOf(`${SOURCE}:${next.id}`)?.status
    const carried =
      delivery === 'open' ||
      delivery === 'done' ||
      !!(rowOf(`${SOURCE}:recovery:${next.id}`) ?? rowOf(carriedQuestionKey(next.id)))
    return !asks(next) || !carried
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

  return { asks, continuationOf, continued, recover, standing, accepted }
}
