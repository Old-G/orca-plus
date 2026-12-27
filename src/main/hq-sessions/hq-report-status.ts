import { hqReportStatus, type HqReportStatus } from '../../shared/hq-report-status'

export { hqReportStatus, type HqReportStatus }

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
