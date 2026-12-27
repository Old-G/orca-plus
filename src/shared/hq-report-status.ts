// Custom build (hq-autoclose, C4 30.11): what a chat's last report says to its Lead, by its first line —
// «DONE · C3 …» (the work is finished), «NEEDS DECISION» / «BLOCKED» (it waits for the owner). The sweep
// closes the first at the turn's end and never closes the second.
import { reportUrgency } from './hq-report-urgency'

export type HqReportStatus = 'done' | 'waiting'

// Why upper case: it is the report format; a casual «Done, now …» is not a report to the Lead.
// Why the optional id: «C3 DONE · …» and «DONE · C3» are both how workers write it (as reportUrgency reads them).
const DONE = /^(?:[^\s\d]*\d\S*\s*(?:[:·-]\s*)?)?DONE(?![\p{L}\p{N}])/u

/** The status the report's first line gives; null when it is neither done nor waiting. */
export function hqReportStatus(body: string | null | undefined): HqReportStatus | null {
  // Why without marks: a finished turn's raw text says `**DONE · T1**`, as much a DONE as the plain word.
  const text = (body ?? '').replace(/[`*_#>~]/g, '')
  const first = text.split('\n').find((line) => line.trim() !== '') ?? ''
  if (reportUrgency(first) !== null) {
    return 'waiting'
  }
  return DONE.test(first.trim().replace(/^Done:\s*/, '')) ? 'done' : null
}
