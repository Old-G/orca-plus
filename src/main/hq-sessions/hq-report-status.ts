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
  const first = (body ?? '').split('\n').find((line) => line.trim() !== '') ?? ''
  if (hqLeadUrgent(first)) {
    return 'waiting'
  }
  return DONE.test(first.trim()) ? 'done' : null
}
