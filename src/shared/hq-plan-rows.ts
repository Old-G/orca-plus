// Custom build (hq-organism, B1 29.11): the rows of a Lead's plan (HQ/runs/<plan>.md) as its table says
// them — id, task, chat and status. A DONE row frees its chat: the sweep closes the chat 10 minutes after
// it went quiet (owner 29.11, «a»), and `orca hq board` reads «идёт / ждёт» from the same cells.

export type HqPlanRow = {
  /** The row id in the `#` column: T3, B1, R5c. */
  id: string
  task: string
  chat: string
  /** The «Status / waiting for» cell as written. */
  status: string
}

// Why the same words: HQ/scripts/hq_plan_compact.py treats these as done rows too.
// Why \p{L}: JS \W without the u flag counts Cyrillic as non-word, so «ждёт: DONE T1» read as done.
const DONE =
  /^[^\p{L}\p{N}]*(?:(?:DONE|CANCEL(?:L?ED)?|\u0441\u043b\u0438\u0442\u043e|\u0432\u043b\u0438\u0442\u043e?|\u0437\u0430\u043a\u0440\u044b\u0442\u043e?|\u043e\u0442\u043c\u0435\u043d[\u0435\u0451]\u043d\u043e?|\u043e\u0442\u043c\u0435\u043d[\u0435\u0451]\u043d)(?![\p{L}\p{N}])|\u2705)/iu
const STATUS_HEAD = /status|\u0441\u0442\u0430\u0442\u0443\u0441/i
const ROW_ID = /^[A-Z][A-Za-z0-9]{0,23}$/

/** A status cell that says the row is finished (DONE, ✅, влит, отменён…). */
export function hqPlanRowDone(status: string): boolean {
  return DONE.test(status.trim())
}

export function hqTableCells(line: string): string[] {
  const parts = line.trim().split(/(?<!\\)\|/)
  return parts.length >= 2 ? parts.slice(1, -1).map((cell) => cell.trim()) : []
}

const SEPARATOR = /^[\s:-]*$/

export function isHqTableSeparator(row: readonly string[]): boolean {
  return row.length > 0 && row.every((cell) => SEPARATOR.test(cell))
}

const HASH_HEAD = /^\W*(?:#|id|\u2116)\W*$/i

/** Custom build (T15 23.12): a row of the plan still waits for work. Why not hqPlanRows: it leaves out ids like
 *  «1», «retro» or «T1 (AC-1)», later tables and rows after a blank line, and a Lead that closes on this must
 *  miss none. Rows with no status column anywhere count as open: nobody can read them as finished. */
export function hqPlanHasOpenRow(text: string): boolean {
  const lines = text
    .split('\n')
    .map((line) => (line.trimStart().startsWith('|') ? hqTableCells(line) : null))
  const isSeparator = (row: string[] | null | undefined): boolean =>
    !!row && isHqTableSeparator(row)
  // The table the rows belong to: its status column, -1 without one, null for a table that is not the plan's.
  let status: number | null = -1
  let withStatus = false
  let unread = false
  for (const [i, row] of lines.entries()) {
    if (!row || row.length === 0 || isSeparator(row)) {
      continue
    }
    if (HASH_HEAD.test(row[0])) {
      status = row.findIndex((cell) => STATUS_HEAD.test(cell))
      withStatus ||= status !== -1
    } else if (isSeparator(lines[i + 1])) {
      status = null
    } else if (status === -1) {
      unread = true
    } else if (status !== null && !hqPlanRowDone(row[status] ?? '')) {
      return true
    }
  }
  return unread && !withStatus
}

/** The rows of the plan's table — the first table whose header starts with `#` and has a status column. */
export function hqPlanRows(text: string): HqPlanRow[] {
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trimStart().startsWith('|')) {
      continue
    }
    const head = hqTableCells(lines[i])
    const status = head.findIndex((cell) => STATUS_HEAD.test(cell))
    if (head[0] !== '#' || status === -1) {
      continue
    }
    const task = head.findIndex((cell) => /task|\u0437\u0430\u0434\u0430\u0447/i.test(cell))
    const chat = head.findIndex((cell) => /^(chat|\u0447\u0430\u0442)$/i.test(cell))
    const rows: HqPlanRow[] = []
    for (let j = i + 1; j < lines.length && lines[j].trimStart().startsWith('|'); j++) {
      const row = hqTableCells(lines[j])
      const id = row[0] ?? ''
      if (!ROW_ID.test(id)) {
        continue
      }
      rows.push({
        id,
        task: task !== -1 ? (row[task] ?? '') : '',
        chat: chat !== -1 ? (row[chat] ?? '') : '',
        status: row[status] ?? ''
      })
    }
    return rows
  }
  return []
}
