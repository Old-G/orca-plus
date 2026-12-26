// Custom build (hq-organism, B1 29.11): the rows of a Lead's plan (HQ/runs/<plan>.md) as its table says
// them — id, task, chat and status. A DONE row frees its chat: the sweep closes the chat 10 minutes after
// it went quiet (owner 29.11, «a»), and `orca hq board` reads «идёт / ждёт» from the same cells.

export type HqPlanRow = {
  /** The row id in the `#` column: T3, B1, R5c. */
  id: string
  task: string
  /** The Project cell as written; '' when the table has no such column. */
  project: string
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

type HqPlanColumns = {
  width: number
  task: number
  project: number
  chat: number
  status: number
}

/** A table of the plan, or rows that go on after a blank line with the same columns. */
type HqPlanTable = { head: string; columns: HqPlanColumns; rows: string[][] }

function columnsOf(head: string[]): HqPlanColumns | null {
  const find = (name: RegExp): number => head.findIndex((cell) => name.test(cell))
  const status = find(STATUS_HEAD)
  const chat = find(/\b(?:chat)\b|^\u0447\u0430\u0442$/i)
  if (status === -1 && chat === -1) {
    return null
  }
  const task = find(/task|\u0437\u0430\u0434\u0430\u0447/i)
  return {
    width: head.length,
    task: task === -1 ? 1 : task,
    project: find(/^(?:project|\u043f\u0440\u043e\u0435\u043a\u0442)/i),
    chat,
    status
  }
}

function tableBlocks(text: string): string[][][] {
  const blocks: string[][][] = []
  let block: string[][] | null = null
  for (const line of text.split('\n')) {
    if (!line.trimStart().startsWith('|')) {
      block = null
      continue
    }
    const row = hqTableCells(line)
    // Why a header splits too: two tables with no blank line between them have their own columns.
    if (!block || (HASH_HEAD.test(row[0] ?? '') && columnsOf(row))) {
      block = []
      blocks.push(block)
    }
    block.push(row)
  }
  return blocks
}

/** Every task table of a plan or its archive — the one place that says which tables are the plan's.
 *  `inherited`: the plan's columns, for an archive whose rows were moved without their header. */
export function hqPlanTables(text: string, inherited: HqPlanColumns | null = null): HqPlanTable[] {
  let columns = inherited
  const tables: HqPlanTable[] = []
  for (const block of tableBlocks(text)) {
    const head = block[0][0] ?? ''
    const headed = HASH_HEAD.test(head)
    const foreign = !headed && !!block[1] && isHqTableSeparator(block[1])
    const own = foreign ? null : headed ? columnsOf(block[0]) : columns
    // Why not the columns before another table: rows that go on below it are its rows, not the plan's.
    columns = own ?? inherited
    if (!own) {
      continue
    }
    const { width } = own
    // Why width - 1: rows moved without their header may miss the last column; a narrower one is not a row.
    const rows = headed ? block.slice(1) : block.filter((row) => row.length >= width - 1)
    tables.push({ head, columns: own, rows })
  }
  return tables
}

/** The rows that lead chats: those of the first `#` table with a status column, and of every other table that
 *  has both a status and a chat column. An id may come twice, from two tables. */
export function hqPlanRows(text: string): HqPlanRow[] {
  const tables = hqPlanTables(text)
  const first = tables.find((table) => table.head === '#' && table.columns.status !== -1)
  return tables
    .filter(
      (table) => table === first || (table.columns.status !== -1 && table.columns.chat !== -1)
    )
    .flatMap(({ columns, rows }) =>
      rows
        .filter((row) => ROW_ID.test(row[0] ?? ''))
        .map((row) => ({
          id: row[0],
          task: row[columns.task] ?? '',
          project: row[columns.project] ?? '',
          chat: row[columns.chat] ?? '',
          status: row[columns.status] ?? ''
        }))
    )
}

/** The ids whose chat is free: a row of `hqPlanRows` says DONE, and no table of the plan has that id open —
 *  also as «T1 (DEV-1)» or where there is no chat or status column. Strict for done, wide for open. */
export function hqPlanDoneIds(text: string): Set<string> {
  const done = new Set(hqPlanRows(text).map((row) => row.id))
  for (const { columns, rows } of hqPlanTables(text)) {
    for (const row of rows) {
      if (!hqPlanRowDone(row[columns.status] ?? '')) {
        done.delete((row[0] ?? '').split(/[\s(]/)[0])
      }
    }
  }
  return done
}

/** The work of the plan is not finished: an open row, or a task table that gives chats and no status. Why not in
 *  hqPlanHasOpenRow: it also keeps Leads open, and there a table with no status beside one with it is read as done. */
export function hqPlanWorkOpen(text: string): boolean {
  return (
    hqPlanHasOpenRow(text) ||
    hqPlanTables(text).some(
      ({ columns, rows }) =>
        columns.status === -1 && rows.some((row) => /[\p{L}\p{N}]/u.test(row[0] ?? ''))
    )
  )
}
