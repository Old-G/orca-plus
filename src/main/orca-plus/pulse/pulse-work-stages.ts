// Custom build (hq-work-stages, P2): what stage a task is at, as chats, Leads and the owner recorded it.
// Append-only: a step back is a new row. A side table like chat_events — no schema version, an older
// Orca+ still opens the file; undo = DROP TABLE work_stages.
import {
  HQ_WORK_AGENT_STAGES,
  type HqWorkAgentStage,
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
CREATE INDEX IF NOT EXISTS work_stages_by_task ON work_stages(work, task, stage, id);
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

/** Appends one record; the task's last record said again adds nothing. */
export function appendWorkStage(core: PulseCore, entry: WorkStageEntry): WorkStageAppended {
  return core.transaction(() => {
    const row = core.db
      .prepare('SELECT * FROM work_stages WHERE work = ? AND task = ? ORDER BY id DESC LIMIT 1')
      .get(entry.work, entry.task)
    const last = row ? toRecord(row) : null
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
        'INSERT INTO work_stages (work, task, stage, session_id, at, by, evidence, partial, report, ask, note) ' +
          'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run(
        entry.work,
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
    return { status: 'written', record: { ...entry, id: Number(added.lastInsertRowid) } }
  })
}

/** Every task with a record, the one written last first. */
export function workStageStates(core: PulseCore): HqWorkStageState[] {
  const latestOf = (group: string, where = ''): HqWorkStageRecord[] =>
    core.db
      .prepare(
        `SELECT * FROM work_stages WHERE id IN (SELECT MAX(id) FROM work_stages ${where} GROUP BY ${group}) ORDER BY id`
      )
      .all()
      .map(toRecord)
  const keyOf = (task: HqWorkStageTask): string => `${task.work}\u0000${task.task}`
  const named = (field: 'report' | 'ask'): Map<string, string | null> =>
    new Map(
      latestOf('work, task', `WHERE ${field} IS NOT NULL`).map((row) => [keyOf(row), row[field]])
    )
  const reports = named('report')
  const asks = named('ask')
  const tasks = new Map<string, HqWorkStageRecord[]>()
  for (const record of latestOf('work, task, stage')) {
    const key = keyOf(record)
    tasks.set(key, [...(tasks.get(key) ?? []), record])
  }
  return [...tasks]
    .map(([key, stages]) => {
      const current = stages.at(-1) as HqWorkStageRecord
      return {
        work: current.work,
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
    /** The chat and the chats it continued, back to the first. */
    chainOf: (sessionId: string): string[] => chainBack(core(), sessionId),
    leadsOpenPlan: (sessionId: string): boolean => leadsOpenPlan(core(), sessionId)
  }
}
