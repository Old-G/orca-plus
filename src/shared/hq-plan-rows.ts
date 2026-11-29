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
  /^[^\p{L}\p{N}]*(?:(?:DONE|CANCEL(?:L?ED)?|слито|влито?|закрыто?|отмен[её]но?|отмен[её]н)(?![\p{L}\p{N}])|✅)/iu
const ROW_ID = /^[A-Z][A-Za-z0-9]{0,23}$/

/** A status cell that says the row is finished (DONE, ✅, влит, отменён…). */
export function hqPlanRowDone(status: string): boolean {
  return DONE.test(status.trim())
}

function cells(line: string): string[] {
  const parts = line.trim().split(/(?<!\\)\|/)
  return parts.length >= 2 ? parts.slice(1, -1).map((cell) => cell.trim()) : []
}

/** The rows of the plan's table — the first table whose header starts with `#` and has a status column. */
export function hqPlanRows(text: string): HqPlanRow[] {
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trimStart().startsWith('|')) {
      continue
    }
    const head = cells(lines[i])
    const status = head.findIndex((cell) => /status|статус/i.test(cell))
    if (head[0] !== '#' || status === -1) {
      continue
    }
    const task = head.findIndex((cell) => /task|задач/i.test(cell))
    const chat = head.findIndex((cell) => /^(chat|чат)$/i.test(cell))
    const rows: HqPlanRow[] = []
    for (let j = i + 1; j < lines.length && lines[j].trimStart().startsWith('|'); j++) {
      const row = cells(lines[j])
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
