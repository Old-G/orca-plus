// Custom build (hq-organism, B1 29.11): a worker's report to its Lead starts with its status, so the Lead
// reads the verdict first and a NEEDS DECISION or BLOCKED goes through at once.
const STATUS = /^(?:[^\s\d]*\d\S*\s*(?:[:·-]\s*)?)?(DONE|NEEDS DECISION|BLOCKED)\b/i

/** A hint for stderr when a message to a Lead does not open with DONE / NEEDS DECISION / BLOCKED; else null. */
export function hqStatusHint(text: string): string | null {
  const first = text.split('\n').find((line) => line.trim() !== '') ?? ''
  if (STATUS.test(first.trim())) {
    return null
  }
  return 'Hint: a report to the Lead starts with its status — DONE, NEEDS DECISION or BLOCKED — so it reads the verdict first and a NEEDS DECISION or BLOCKED is not held. Sent as written.'
}
