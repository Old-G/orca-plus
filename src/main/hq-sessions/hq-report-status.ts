// Custom build (hq-autoclose, C4 30.11): what a chat's last report says to its Lead, by its first line —
// «DONE · C3 …» (the work is finished), «NEEDS DECISION» / «BLOCKED» (it waits for the owner). The sweep
// closes the first at the turn's end and never closes the second.
import { hqLeadUrgent } from '../hq-journal/hq-lead-batch'

export type HqReportStatus = 'done' | 'waiting'

// Why upper case: it is the report format; a casual «Done, now …» is not a report to the Lead.
// Why the optional id: «C3 DONE · …» and «DONE · C3» are both how workers write it (as hqLeadUrgent reads them).
const DONE = /^(?:\S*\d\S*\s*[:·-]?\s*)?DONE(?![\p{L}\p{N}])/u

/** The status the report's first line gives; null when it is neither done nor waiting. */
export function hqReportStatus(body: string | null | undefined): HqReportStatus | null {
  // Why without marks: a finished turn's raw text says `**DONE · T1**`, as much a DONE as the plain word.
  const text = (body ?? '').replace(/[`*_#>~]/g, '')
  const first = text.split('\n').find((line) => line.trim() !== '') ?? ''
  if (hqLeadUrgent(first)) {
    return 'waiting'
  }
  return DONE.test(first.trim().replace(/^Done:\s*/, '')) ? 'done' : null
}

/**
 * Custom build (hq-chain-parent, C5): what the chat's own `orca chat send` to its Lead says. The Stop hook's
 * report is the chat's closing words to the owner («T6 влит …»), not the DONE it sent the Lead — T6's chat 2
 * sent DONE and was still taken for unreported. `rows` are the journal's chat-send rows, newest first;
 * a row counts when it is from `address` (its title opens «From <address>: ») and not older than `since`.
 */
export function hqSentReportStatus(
  rows: readonly { title: string; body: string | null; at: number }[],
  address: string | null,
  since: number
): HqReportStatus | null {
  return hqSentReport(rows, address, since)?.status ?? null
}

/** As hqSentReportStatus, with the row's time: the newest message of the chat that reads as a report (a plain
 *  note to a peer is skipped, it does not undo a DONE / NEEDS DECISION sent before it). */
export function hqSentReport(
  rows: readonly { title: string; body: string | null; at: number }[],
  address: string | null,
  since: number
): { status: HqReportStatus; at: number } | null {
  if (!address) {
    return null
  }
  const prefix = `From ${address}: `
  for (const entry of rows) {
    if (entry.at < since || !entry.title.startsWith(prefix)) {
      continue
    }
    const status = hqReportStatus(entry.body ?? entry.title.slice(prefix.length))
    if (status) {
      return { status, at: entry.at }
    }
  }
  return null
}
