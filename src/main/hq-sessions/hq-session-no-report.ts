// Custom build (hq-chain-parent, C5 30.11): the Lead's one line about a chat that closed without a report.
import { reportUrgency } from '../../shared/hq-report-urgency'
import { hqSameChainAddress } from '../../shared/hq-chat-chain'
import {
  HQ_JOURNAL_ALL_ROOMS,
  HQ_JOURNAL_KIND,
  HQ_JOURNAL_REPORT_SOURCE,
  hqJournalTitle,
  type HqJournalEntry,
  type HqSession
} from '../../shared/hq-journal'
import { hqSessionClosed, type HqLiveSession } from '../../shared/hq-sessions'
import { hqReportStatus, hqSentReport, type HqReportStatus } from './hq-report-status'
import type { HqSessionJournal, HqSessionsDeps } from './hq-session-journal'

// Why: a finished turn's report reaches the journal within a couple of minutes of its end.
const REPORT_FRESH_MS = 2 * 60_000

function liveLauncherOf(
  deps: Pick<HqSessionsDeps, 'launchOf' | 'liveSessionOf'>,
  sessionId: string
): string | null {
  const by = deps.launchOf?.(sessionId)?.by
  return by ? (deps.liveSessionOf?.(by) ?? by) : null
}

/**
 * What a chat's last turn says to its Lead, for the cleanup: its own report's first line, else the DONE /
 * NEEDS DECISION it sent the Lead (C5). A report older than the chat's last turn is not its status now (a
 * follow-up reopened it). The chats' sent messages are read lazily, once per sweep.
 */
export function hqCleanupReportStatus(
  deps: Pick<
    HqSessionsDeps,
    'pulse' | 'launchOf' | 'liveSessionOf' | 'reportLeadOf' | 'leadSuccessorOf'
  >,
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
      const lead = deps.reportLeadOf?.(sessionId) ?? liveLauncherOf(deps, sessionId)
      const prefix = `chat-send:${sessionId}:`
      const toLead =
        lead &&
        hqSentReport(
          sentRows().filter(
            (row) =>
              row.dedupeKey?.startsWith(prefix) &&
              (row.sessionId === lead ||
                // Why: the Lead that got the DONE may have handed over since.
                (row.sessionId !== null && deps.leadSuccessorOf?.(row.sessionId) === lead) ||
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

/** Its Lead now; with none known, the chat that launched it. Null when that one is closed: a housekeeping
 *  notice must not bring a chat back from History. */
function noReportReader(deps: HqSessionsDeps, sessionId: string): HqSession | null {
  // Why not the launcher first: after a Lead change or in a later chat of the task it is not the Lead.
  const leadId = deps.reportLeadOf?.(sessionId)
  const readerId = leadId ?? liveLauncherOf(deps, sessionId)
  const reader = readerId ? deps.pulse.getSession(readerId) : null
  if (!reader?.address || hqSessionClosed(reader)) {
    return null
  }
  if (leadId) {
    return reader
  }
  const chat = deps.pulse.getSession(sessionId)
  const sameRoom = reader.workspace === chat?.workspace || reader.workspace === HQ_JOURNAL_ALL_ROOMS
  // Why not the chat before it: that one is finished, and the line would wake it.
  const before =
    !!chat?.address &&
    hqSameChainAddress(chat.address, reader.address, deps.threadExists ?? (() => false))
  return sameRoom && !before ? reader : null
}

/** Custom build (hq-chain-parent, C5): a chat whose row went DONE without a report to its Lead closed; the
 *  Lead gets one line with the row's last «Ход» line, so it does not wait for a report that is not coming.
 *  With nobody to tell, or a send that failed, the line stays in the journal. */
export async function tellLeadNoReport(
  deps: HqSessionsDeps,
  journal: HqSessionJournal,
  sessionId: string,
  label: string
): Promise<void> {
  const note = (await deps.doneRowNote?.(sessionId).catch(() => null)) ?? label
  const line = `${note.split(':')[0]} закончен без отчёта: ${note.includes(':') ? note.slice(note.indexOf(':') + 1).trim() : 'в «Ход» итога нет'}`
  try {
    const reader = noReportReader(deps, sessionId)
    if (reader?.address) {
      await deps.send(deps.dispatcherCaller(), {
        address: reader.address,
        text: `${line}. Вкладка чата закрыта, History хранит.`
      })
      return
    }
    deps.log(`sweep: ${label} closed, no open Lead or launcher to tell`)
  } catch (error) {
    deps.log(
      `sweep: ${label} closed, the Lead was not told: ${error instanceof Error ? error.message : String(error)}`
    )
  }
  const chat = deps.pulse.getSession(sessionId)
  deps.pulse.record([
    journal.row({
      workspace: chat?.workspace ?? HQ_JOURNAL_ALL_ROOMS,
      kind: HQ_JOURNAL_KIND.sessionPlan,
      at: deps.now(),
      project: chat?.project ?? null,
      address: chat?.address ?? null,
      sessionId,
      title: hqJournalTitle(line),
      needs: 'nobody',
      status: 'done',
      refKind: 'session',
      refId: sessionId,
      dedupeKey: `${HQ_JOURNAL_KIND.sessionPlan}:no-report:${sessionId}:${deps.now()}`
    })
  ])
}
