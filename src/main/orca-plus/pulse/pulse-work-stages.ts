// Custom build (hq-work-stages, P2): what stage a task is at, as chats, Leads and the owner recorded it.
// Append-only: a step back is a new row. A side table like chat_events — no schema version, an older
// Orca+ still opens the file; undo = DROP TABLE work_stages.
import { join, sep } from 'node:path'
import {
  HQ_WORK_AGENT_STAGES,
  type HqWorkAgentStage,
  type HqWorkStage,
  type HqWorkStageDetails,
  type HqWorkStageRecord,
  type HqWorkStageState,
  type HqWorkStageTask
} from '../../../shared/hq-work-stage'
import type { HqProgressFacts, HqProgressWork } from '../../../shared/hq-progress'
import type { HqTaskKey } from '../../../shared/hq-task-lock'
import type { SqliteRow } from '../../sqlite/sqlite-statement'
import type { PulseCore } from './pulse-core'
import { isNamelessPlan, samePlanSince } from './pulse-plan-names'
import { integer, oneOf, optionalText, text } from './pulse-row-fields'
import { chainBack } from './pulse-router-graph'
import { taskLockOf } from './pulse-task-locks'
import { parseCard } from './pulse-work-tasks'

const WORK_STAGES_TABLE = `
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
  hq TEXT,
  CHECK ((stage = 'accepted') = (by = 'owner')),
  CHECK (stage <> 'works' OR trim(coalesce(evidence, '')) <> '')
);
CREATE INDEX IF NOT EXISTS work_stages_by_task ON work_stages(work, work_id, task, stage, id);
CREATE TRIGGER IF NOT EXISTS work_stages_no_update BEFORE UPDATE ON work_stages
BEGIN SELECT RAISE(ABORT, 'work_stages is append-only'); END;
CREATE TRIGGER IF NOT EXISTS work_stages_no_delete BEFORE DELETE ON work_stages
BEGIN SELECT RAISE(ABORT, 'work_stages is append-only'); END;
`

export function ensureWorkStages(db: PulseCore['db']): void {
  db.exec(WORK_STAGES_TABLE)
  // Why: a dev database made on 26.12 has the table without hq.
  if (
    !db
      .prepare('PRAGMA table_info(work_stages)')
      .all()
      .some((row) => row.name === 'hq')
  ) {
    db.exec('ALTER TABLE work_stages ADD COLUMN hq TEXT')
  }
}

export type WorkStageEntry = HqWorkStageTask &
  /** `hq`: the HQ folder it was recorded in; its report path is read from there. */
  HqWorkStageDetails & { at: number; hq: string | null } & (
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

/** The plan's lasting id: hq_work keeps it through a rename of the plan file. */
function workIdOf(core: PulseCore, plan: string): string | null {
  const row = core.db.prepare('SELECT work_id FROM hq_work WHERE plan_key = ?').get(plan)
  return row ? text(row, 'work_id') : null
}

/** Appends one record; the task's last record said again adds nothing. */
export function appendWorkStage(core: PulseCore, entry: WorkStageEntry): WorkStageAppended {
  return core.transaction(() => {
    const last = workStageStates(core, { task: entry.task }).find(
      (state) => state.work === entry.work
    )?.current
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
        'INSERT INTO work_stages (work, work_id, task, stage, session_id, at, by, evidence, partial, report, ask, note, hq) ' +
          'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run(
        entry.work,
        workIdOf(core, entry.work),
        entry.task,
        entry.stage,
        entry.sessionId,
        entry.at,
        entry.by,
        entry.evidence,
        entry.partial,
        entry.report,
        entry.ask,
        entry.note,
        entry.hq
      )
    const { hq: _, ...said } = entry
    return { status: 'written', record: { ...said, id: Number(added.lastInsertRowid) } }
  })
}

/** Every task with a record (or those of one row id, or of one HQ folder), the one written last first. */
export function workStageStates(
  core: PulseCore,
  only: { task?: string; hq?: { folder: string | null; plans: readonly string[] } } = {}
): HqWorkStageState[] {
  const { task, hq } = only
  // Why the plans too: a plan here keeps its history when the HQ folder itself was moved.
  const plans = hq?.plans.flatMap((plan) => workIdOf(core, plan) ?? []) ?? []
  const scope =
    (task === undefined ? '' : ' AND task = ?') +
    (hq ? ' AND (hq IS ? OR work_id IN (SELECT value FROM json_each(?)))' : '')
  const values = [
    ...(task === undefined ? [] : [task]),
    ...(hq ? [hq.folder, JSON.stringify(plans)] : [])
  ]
  const latestOf = (group: string, where: string): SqliteRow[] =>
    core.db
      .prepare(
        `SELECT * FROM work_stages WHERE id IN (SELECT MAX(id) FROM work_stages WHERE ${where}${scope} GROUP BY ${group}) ORDER BY id`
      )
      .all(...values)
  const names = new Map(
    core.db
      .prepare('SELECT work_id, plan_key FROM hq_work')
      .all()
      .map((row) => [text(row, 'work_id'), text(row, 'plan_key')])
  )
  const workOf = (row: SqliteRow): string =>
    names.get(optionalText(row, 'work_id') ?? '') ?? text(row, 'work')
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

/** What Progress is drawn from: only the plans of this HQ folder and what was recorded in it. */
export function progressFacts(core: PulseCore, hq: string | null): HqProgressFacts {
  const runs = hq === null ? null : `${join(hq, 'runs')}${sep}`
  const works = runs === null ? [] : progressWorks(core).filter((w) => w.planPath.startsWith(runs))
  const tasks = workStageStates(core, { hq: { folder: hq, plans: works.map((work) => work.key) } })
  return { works, tasks: tasks.filter((state) => !isNamelessPlan(state.work)) }
}

/** The live plans as the Progress screen reads them, each with its Leads, past ones too. */
function progressWorks(core: PulseCore): HqProgressWork[] {
  return core.db
    .prepare(
      'SELECT w.card, h.lead FROM works w LEFT JOIN hq_work h ON h.plan_key = w.key WHERE w.gone_at IS NULL ORDER BY w.updated_at DESC, w.key'
    )
    .all()
    .map((row) => {
      const { key, planPath, state, stateWhy, chats, tasks } = parseCard(row)
      const lead = optionalText(row, 'lead')
      return {
        key,
        planPath,
        state,
        stateWhy,
        chats,
        tasks,
        leads: lead ? chainBack(core, lead) : []
      }
    })
}

export function pulseWorkStages(core: () => PulseCore) {
  return {
    append: (entry: WorkStageEntry): WorkStageAppended => appendWorkStage(core(), entry),
    states: (): HqWorkStageState[] => workStageStates(core()),
    works: (): HqProgressWork[] => progressWorks(core()),
    facts: (hq: string | null): HqProgressFacts => progressFacts(core(), hq),
    /** The plan of this name is known, and it is this very file. */
    knowsPlan: (plan: string, fileId: string | null): boolean => {
      const row = core().db.prepare('SELECT file_id FROM hq_work WHERE plan_key = ?').get(plan)
      return !!row && (fileId === null || optionalText(row, 'file_id') === fileId)
    },
    /** The row was locked in the plan that has this name now, not in the one that had it before. */
    lockHolds: (key: HqTaskKey): boolean => {
      const lock = taskLockOf(core(), key)
      return lock !== null && samePlanSince(core())(key.plan, lock.at)
    },
    /** Launched by another chat; a chat that only got a message from one (`send`) is not. */
    startedByChat: (sessionId: string): boolean =>
      !!core()
        .db.prepare("SELECT 1 AS one FROM chat_links WHERE session_id = ? AND via = 'launch'")
        .get(sessionId),
    /** The chat and the chats it continued, back to the first. */
    chainOf: (sessionId: string): string[] => chainBack(core(), sessionId),
    leadsOpenPlan: (sessionId: string): boolean => leadsOpenPlan(core(), sessionId)
  }
}
