// Custom build (hq-chain-parent, C5 30.11): the Lead's one line about a chat that closed without a report.
import { reportUrgency } from '../../shared/hq-report-urgency'
import {
  HQ_JOURNAL_KIND,
  HQ_JOURNAL_REPORT_SOURCE,
  type HqJournalEntry
} from '../../shared/hq-journal'
import { hqSessionClosed, type HqLiveSession } from '../../shared/hq-sessions'
import { hqReportStatus, hqSentReport, type HqReportStatus } from './hq-report-status'
import type { HqSessionJournal, HqSessionsDeps } from './hq-session-journal'

// Why: a finished turn's report reaches the journal within a couple of minutes of its end.
const REPORT_FRESH_MS = 2 * 60_000

/**
 * What a chat's last turn says to its Lead, for the cleanup: its own report's first line, else the DONE /
 * NEEDS DECISION it sent the Lead (C5). A report older than the chat's last turn is not its status now (a
 * follow-up reopened it). The chats' sent messages are read lazily, once per sweep.
 */
export function hqCleanupReportStatus(
  deps: Pick<HqSessionsDeps, 'pulse' | 'launchOf' | 'liveSessionOf'>,
  journal: HqSessionJournal,
  live: readonly HqLiveSession[]
): (sessionId: string) => HqReportStatus | null {
  let sent: HqJournalEntry[] | null = null
  const sentRows = (): HqJournalEntry[] =>
    (sent ??= deps.pulse.list({
      kind: HQ_JOURNAL_KIND.chatMessage,
      source: 'chat-send',
      limit: 300
    }))
  return (sessionId) => {
    const chat = live.find((session) => session.sessionId === sessionId)
    if (!chat) {
      return null
    }
    const since = chat.lastActivityAt - REPORT_FRESH_MS
    const report = journal.lastReport(sessionId)
    const sentReport = hqSentReport(sentRows(), chat.address, since)
    if (report?.source === 'chat-finished' && report.at >= since) {
      const explicit = deps.pulse.list({
        sessionId,
        kind: HQ_JOURNAL_KIND.chatReport,
        source: HQ_JOURNAL_REPORT_SOURCE,
        limit: 1
      })[0]
      const parent = deps.launchOf?.(sessionId)?.by
      const lead = parent && (deps.liveSessionOf?.(parent) ?? parent)
      const prefix = `chat-send:${sessionId}:`
      const toLead =
        lead &&
        hqSentReport(
          sentRows().filter(
            (row) =>
              row.dedupeKey?.startsWith(prefix) &&
              (row.sessionId === lead ||
                row.dedupeKey.startsWith(`${prefix}lead:current:`) ||
                row.dedupeKey.startsWith(`${prefix}lead:${encodeURIComponent(lead)}:`))
          ),
          chat.address,
          since
        )
      if (
        explicit &&
        explicit.status !== 'dropped' &&
        !(toLead && toLead.status === 'done' && toLead.at > explicit.at) &&
        reportUrgency(explicit.body ?? explicit.title) === 'WAITING FOR LEAD' &&
        hqReportStatus(report.body) !== 'done'
      ) {
        return 'waiting'
      }
    }
    if (report && report.at >= since) {
      if (report.status === 'open' && report.needs !== 'nobody') {
        return 'waiting'
      }
      // Admission is durable. A pending worker report must not lose its live chat to the sweep.
      const delivery = deps.pulse.list({ dedupeKey: `worker-report:${report.id}`, limit: 1 })[0]
      if (delivery?.status === 'open' && delivery.replyTo === report.id) {
        return 'waiting'
      }
    }
    const own =
      report && report.at >= since && report.status !== 'dropped'
        ? hqReportStatus(report.body)
        : null
    // Why the newer wins: closing words «DONE …» then a NEEDS DECISION sent to the Lead is a chat that waits.
    return sentReport && (!own || !report || sentReport.at >= report.at) ? sentReport.status : own
  }
}

/** Custom build (hq-chain-parent, C5): a chat whose row went DONE without a report to its Lead closed; the
 *  Lead gets one line with the row's last «Ход» line, so it does not wait for a report that is not coming. */
export async function tellLeadNoReport(
  deps: HqSessionsDeps,
  sessionId: string,
  label: string
): Promise<void> {
  try {
    // Why not the launcher: after a Lead change or in a later chat of the task it is not the Lead.
    const leadId = deps.reportLeadOf?.(sessionId)
    const lead = leadId ? deps.pulse.getSession(leadId) : null
    // A housekeeping notice must not bring a retired Lead back from History.
    if (!lead?.address || hqSessionClosed(lead)) {
      deps.log(`sweep: ${label} closed without a report, no open Lead to tell`)
      return
    }
    const note = (await deps.doneRowNote?.(sessionId).catch(() => null)) ?? label
    await deps.send(deps.dispatcherCaller(), {
      address: lead.address,
      text: `${note.split(':')[0]} закончен без отчёта: ${note.includes(':') ? note.slice(note.indexOf(':') + 1).trim() : 'в «Ход» итога нет'}. Вкладка чата закрыта, History хранит.`
    })
  } catch (error) {
    deps.log(
      `sweep: ${label} closed, the Lead was not told: ${error instanceof Error ? error.message : String(error)}`
    )
  }
}
