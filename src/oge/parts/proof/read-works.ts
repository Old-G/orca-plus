import { readFileSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { OgeEvent } from '../../kernel/contract'
import type { PulseSource } from '../../read-orca/pulse-source'
import type { OgeTx } from '../../store/oge-tx'
import { checkResult, type CheckResult } from './check-result'
import { readLessons } from './lessons'
import { checkRow, nameHolders, reportRow } from './work-evidence'
import { readWorkBrief, type WorkBrief } from './work-brief'

const LOOK_EVERY_MS = 60_000
const LOOKED = 'proof:looked'
const UNREAD = 'proof:unread'
/** Raise it with the rules of `check-result` or `work-brief`: every plan is then read again. */
const RULES = 2

const mark = (path: string): number => statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0

/** Null = the file is not there. A file that is there but cannot be read is an error, not a missing one. */
const read = (path: string): string | null =>
  statSync(path, { throwIfNoEntry: false }) ? readFileSync(path, 'utf8') : null

const isDue = (tx: OgeTx): boolean => tx.now() - (tx.state<number>(LOOKED) ?? 0) >= LOOK_EVERY_MS

/** Wakes the part once a minute: a task file changes with no event, and without events a part is not called. */
export const LOOK_SOURCE: PulseSource = {
  name: 'proof_look',
  from: 'works t',
  columns: '1 AS one',
  where: 't.rowid = (SELECT MAX(rowid) FROM works)',
  apply: (_row, tx) => {
    if (isDue(tx)) {
      tx.event('proof.look', 'proof', 'files', {})
    }
  }
}

type Seen = Record<string, { said: string; at: number }>

function readWork(
  tx: OgeTx,
  work: string,
  path: string,
  rowsSeen: readonly string[],
  before: Seen
): string[] {
  const text = read(path)
  if (text === null) {
    return [...rowsSeen] // the plan is put away; what it proved stays
  }
  const brief = readWorkBrief(text)
  const folder = path.replace(/\.md$/, '')
  const at = mark(path)
  const ids = brief.rows.map((row) => row.id)
  const results: Seen = {}
  /** A file is saved for many reasons: a result keeps the time it was first seen. */
  const dated = (result: CheckResult | null, source: string, by: string, savedAt: number) => {
    if (!result) {
      return null
    }
    // A PASS with other words around it is the same PASS; a failure on a new line is a new failure.
    const said = result.passed ? 'PASS' : `${result.line} ${result.output}`
    const seen = before[source]?.said === said ? before[source] : { said, at: savedAt }
    results[source] = seen
    return { result, source: by === 'plan' ? path : `${source}:${result.line}`, by, at: seen.at }
  }
  for (const row of brief.rows) {
    const taskFile = join(folder, `${row.id}.md`)
    reportRow(tx, work, row.id, { claim: row.done ? row.status : null, source: path, at })
    const fileAt = mark(taskFile)
    const inPlan = dated(checkResult(row.status, row.id, ids), `plan:${row.id}`, 'plan', at)
    const inFile = dated(
      checkResult(read(taskFile) ?? '', row.id, ids),
      taskFile,
      basename(taskFile),
      fileAt
    )
    // The lead's cell speaks for the row unless the task file says otherwise and later.
    const isFile =
      inFile &&
      (!inPlan || (inFile.result.passed !== inPlan.result.passed && inFile.at >= inPlan.at))
    const last = isFile ? inFile : inPlan
    checkRow(tx, work, row.id, {
      command: row.check,
      ...(last ?? { result: null, source: path, by: 'plan', at })
    })
  }
  tx.db
    .prepare('UPDATE proof_plan SET brief = ?, results = ? WHERE work_id = ?')
    .run(JSON.stringify(brief), JSON.stringify(results), work)
  return ids
}

/** Plans and task files as they are now. Only reads them: a Check is somebody else's command. */
export function readWorks(events: readonly OgeEvent[], tx: OgeTx): void {
  let isNew = false
  for (const event of events) {
    if (event.kind === 'plan.changed' && typeof event.payload.path === 'string') {
      isNew = true
      tx.db
        .prepare(
          `INSERT INTO proof_plan (work_id, path) VALUES (?, ?)
           ON CONFLICT (work_id) DO UPDATE SET path = excluded.path`
        )
        .run(event.entityId, event.payload.path)
    }
  }
  nameHolders(tx, mark)
  if (!isNew && !isDue(tx)) {
    return
  }
  const unread: string[] = []
  for (const plan of tx.all('SELECT * FROM proof_plan')) {
    const [work, path] = [String(plan.work_id), String(plan.path)]
    const folder = path.replace(/\.md$/, '')
    const seenAs = (rows: readonly string[]): string =>
      JSON.stringify([
        RULES,
        path,
        mark(path),
        mark(join(folder, 'rakes.md')),
        ...rows.map((id) => mark(join(folder, `${id}.md`)))
      ])
    const rows = plan.brief
      ? (JSON.parse(String(plan.brief)) as WorkBrief).rows.map((row) => row.id)
      : []
    try {
      // Taken before reading, so a file saved meanwhile is read again.
      const seen = seenAs(rows)
      if (plan.seen !== seen) {
        const now = readWork(tx, work, path, rows, JSON.parse(String(plan.results ?? '{}')) as Seen)
        readLessons(tx, work, path, plan.brief === null)
        const isSameRows = now.join() === rows.join()
        tx.db
          .prepare('UPDATE proof_plan SET seen = ? WHERE work_id = ?')
          .run(isSameRows ? seen : null, work)
      }
    } catch {
      unread.push(path) // read again at the next look; the other works go on
    }
  }
  tx.setState(UNREAD, unread)
  tx.setState(LOOKED, tx.now())
}

/** Plans that could not be read at the last look: what is known of them may be old. */
export const unreadPlans = (tx: OgeTx): string[] => tx.state<string[]>(UNREAD) ?? []

/** What the work was asked for. The goal falls back to the owner's words Orca+ keeps. */
export function briefOfWork(tx: OgeTx, work: string): WorkBrief | null {
  const row = tx.all(
    'SELECT p.brief, w.goal FROM proof_plan p LEFT JOIN work w ON w.id = p.work_id WHERE p.work_id = ?',
    work
  )[0]
  if (!row?.brief) {
    return null
  }
  const brief = JSON.parse(String(row.brief)) as WorkBrief
  return { ...brief, goal: brief.goal ?? (typeof row.goal === 'string' ? row.goal : null) }
}
