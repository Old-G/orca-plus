// Custom build (hq-work-stages, P2): what stage a task is at, as chats, Leads and the owner recorded it.
// Append-only: a step back is a new row. A side table like chat_events — no schema version, an older
// Orca+ still opens the file; undo = DROP TABLE work_stages.
import {
  HQ_WORK_AGENT_STAGES,
  type HqWorkAgentStage,
  type HqWorkStage,
  type HqWorkStageDetails,
  type HqWorkStageRecord,
  type HqWorkStageState,
  type HqWorkStageTask
} from '../../../shared/hq-work-stage'
import type { SqliteRow } from '../../sqlite/sqlite-statement'
import type { PulseCore } from './pulse-core'
import { integer, oneOf, optionalText, text } from './pulse-row-fields'
import { chainBack } from './pulse-router-graph'

export const WORK_STAGES_TABLE = `
CREATE TABLE IF NOT EXISTS work_stages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  work TEXT NOT NULL,
  work_id TEXT,
  task TEXT NOT NULL,
  stage TEXT NOT NULL CHECK (stage IN ('plan', 'doing', 'checking', 'works', 'accepted')),
  session_id TEXT,
  at INTEGER NOT NULL,
  by TEXT NOT NULL CHECK (by IN ('agent', 'owner')),
  evidence TEXT,
  partial TEXT CHECK (partial IS NULL OR trim(partial) <> ''),
  report TEXT,
  ask TEXT,
  note TEXT,
  CHECK ((stage = 'accepted') = (by = 'owner')),
  CHECK (stage <> 'works' OR trim(coalesce(evidence, '')) <> '')
);
CREATE INDEX IF NOT EXISTS work_stages_by_task ON work_stages(work, work_id, task, stage, id);
CREATE TRIGGER IF NOT EXISTS work_stages_no_update BEFORE UPDATE ON work_stages
BEGIN SELECT RAISE(ABORT, 'work_stages is append-only'); END;
CREATE TRIGGER IF NOT EXISTS work_stages_no_delete BEFORE DELETE ON work_stages
BEGIN SELECT RAISE(ABORT, 'work_stages is append-only'); END;
`

export type WorkStageEntry = HqWorkStageTask &
  HqWorkStageDetails & { at: number } & (
    | { by: 'agent'; stage: HqWorkAgentStage; sessionId: string }
    | { by: 'owner'; stage: 'accepted'; sessionId: string | null }
  )

export type WorkStageAppended = { status: 'written' | 'duplicate'; record: HqWorkStageRecord }

const STAGES = [...HQ_WORK_AGENT_STAGES, 'accepted'] as const

function toRecord(row: SqliteRow): HqWorkStageRecord {
  return {
    id: integer(row, 'id'),
    work: text(row, 'work'),
    task: text(row, 'task'),
    stage: oneOf(row, 'stage', STAGES),
    by: oneOf(row, 'by', ['agent', 'owner']),
    sessionId: optionalText(row, 'session_id'),
    at: integer(row, 'at'),
    evidence: optionalText(row, 'evidence'),
    partial: optionalText(row, 'partial'),
    report: optionalText(row, 'report'),
    ask: optionalText(row, 'ask'),
    note: optionalText(row, 'note')
  }
}

const SAID = ['stage', 'by', 'sessionId', 'evidence', 'partial', 'report', 'ask', 'note'] as const

/** The plan's lasting id: it survives a rename of the plan file (hq_work). Null for a chat without a plan. */
function workIdOf(core: PulseCore, work: string): string | null {
  const row =
    core.db.prepare('SELECT work_id FROM hq_work WHERE plan_key = ?').get(work) ??
    core.db
      .prepare(
        'SELECT work_id FROM work_stages WHERE work = ? AND work_id IS NOT NULL ORDER BY id DESC LIMIT 1'
      )
      .get(work)
  return row ? text(row, 'work_id') : null
}

/** What the plan is called now; a name nobody recorded stays as it is. */
function currentWorkName(core: PulseCore, work: string): string {
  const id = workIdOf(core, work)
  const row = id && core.db.prepare('SELECT plan_key FROM hq_work WHERE work_id = ?').get(id)
  return row ? text(row, 'plan_key') : work
}

/** Appends one record; the task's last record said again adds nothing. */
export function appendWorkStage(core: PulseCore, entry: WorkStageEntry): WorkStageAppended {
  return core.transaction(() => {
    const work = currentWorkName(core, entry.work)
    const last = workStageStates(core, entry.task).find((state) => state.work === work)?.current
    if (last && SAID.every((field) => last[field] === entry[field])) {
      return { status: 'duplicate', record: last }
    }
    // Why: a late «works» from the chat would silently take the owner's Done off the screen.
    if (last?.stage === 'accepted' && entry.stage !== 'plan' && entry.stage !== 'doing') {
      throw new Error(
        'Not written: the owner already accepted this task. If work on it started again, record «doing» first.'
      )
    }
    const added = core.db
      .prepare(
        'INSERT INTO work_stages (work, work_id, task, stage, session_id, at, by, evidence, partial, report, ask, note) ' +
          'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run(
        work,
        workIdOf(core, work),
        entry.task,
        entry.stage,
        entry.sessionId,
        entry.at,
        entry.by,
        entry.evidence,
        entry.partial,
        entry.report,
        entry.ask,
        entry.note
      )
    return { status: 'written', record: { ...entry, work, id: Number(added.lastInsertRowid) } }
  })
}

/** Every task with a record (or those of one row id), the one written last first. */
export function workStageStates(core: PulseCore, task?: string): HqWorkStageState[] {
  const latestOf = (group: string, where: string): SqliteRow[] =>
    core.db
      .prepare(
        `SELECT * FROM work_stages WHERE id IN (SELECT MAX(id) FROM work_stages WHERE ${where} ${task === undefined ? '' : 'AND task = ?'} GROUP BY ${group}) ORDER BY id`
      )
      .all(...(task === undefined ? [] : [task]))
  const names = new Map<string, string>()
  // Why by the row's own id first: a new plan may take the name another plan had before its rename.
  const workOf = (row: SqliteRow): string => {
    const id = optionalText(row, 'work_id')
    const name = text(row, 'work')
    const key = id ?? `name:${name}`
    let found = names.get(key)
    if (found === undefined) {
      const plan = id && core.db.prepare('SELECT plan_key FROM hq_work WHERE work_id = ?').get(id)
      found = plan ? text(plan, 'plan_key') : currentWorkName(core, name)
      names.set(key, found)
    }
    return found
  }
  const keyOf = (row: SqliteRow): string => `${workOf(row)}\u0000${text(row, 'task')}`
  const named = (field: 'report' | 'ask'): Map<string, string | null> =>
    new Map(
      latestOf('work, work_id, task', `${field} IS NOT NULL`).map((row) => [
        keyOf(row),
        optionalText(row, field)
      ])
    )
  const reports = named('report')
  const asks = named('ask')
  const tasks = new Map<string, { work: string; stages: Map<HqWorkStage, HqWorkStageRecord> }>()
  for (const row of latestOf('work, work_id, task, stage', '1 = 1')) {
    const key = keyOf(row)
    const found = tasks.get(key) ?? { work: workOf(row), stages: new Map() }
    const record = toRecord(row)
    // Why delete first: the map keeps the order of writing, and the last one is the current stage.
    found.stages.delete(record.stage)
    found.stages.set(record.stage, record)
    tasks.set(key, found)
  }
  return [...tasks]
    .map(([key, { work, stages: latest }]) => {
      const stages = [...latest.values()]
      const current = stages.at(-1) as HqWorkStageRecord
      return {
        work,
        task: current.task,
        current,
        stages,
        report: reports.get(key) ?? null,
        ask: asks.get(key) ?? null
      }
    })
    .sort((a, b) => b.current.id - a.current.id)
}

/** The Lead of a plan that is still going: its own stages belong to plan rows, not to its chat. */
function leadsOpenPlan(core: PulseCore, sessionId: string): boolean {
  return !!core.db
    .prepare(
      "SELECT 1 AS one FROM hq_work h JOIN works w ON w.key = h.plan_key WHERE h.lead = ? AND w.state <> 'done' AND w.gone_at IS NULL LIMIT 1"
    )
    .get(sessionId)
}

export function pulseWorkStages(core: () => PulseCore) {
  return {
    append: (entry: WorkStageEntry): WorkStageAppended => appendWorkStage(core(), entry),
    states: (): HqWorkStageState[] => workStageStates(core()),
    currentName: (work: string): string => currentWorkName(core(), work),
    /** The chat and the chats it continued, back to the first. */
    chainOf: (sessionId: string): string[] => chainBack(core(), sessionId),
    leadsOpenPlan: (sessionId: string): boolean => leadsOpenPlan(core(), sessionId)
  }
}
