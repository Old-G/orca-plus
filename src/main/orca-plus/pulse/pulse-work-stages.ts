// Custom build (hq-work-stages, P2): what stage a task is at, as chats, Leads and the owner recorded it.
// Append-only: a step back is a new row. A side table like chat_events — no schema version, an older
// Orca+ still opens the file; undo = DROP TABLE work_stages.
import type { HqChatContinuation } from '../../../shared/hq-chat-links'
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
import { HQ_PROGRESS_KEEPS_SINCE } from '../../../shared/hq-work-done'
import { getRepoIdFromWorktreeId } from '../../../shared/worktree/id'
import type { SqliteRow } from '../../sqlite/sqlite-statement'
import type { PulseCore } from './pulse-core'
import { chatStarts, ownChats, type ChatStart } from './pulse-own-chats'
import { integer, oneOf, optionalText, text } from './pulse-row-fields'
import { chainBack } from './pulse-router-graph'
import { parseCard } from './pulse-work-tasks'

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
CREATE TABLE IF NOT EXISTS work_stage_returns (
  accepted_id INTEGER PRIMARY KEY REFERENCES work_stages(id),
  at INTEGER NOT NULL
);
CREATE TRIGGER IF NOT EXISTS work_stage_returns_no_update BEFORE UPDATE ON work_stage_returns
BEGIN SELECT RAISE(ABORT, 'work_stage_returns is append-only'); END;
CREATE TRIGGER IF NOT EXISTS work_stage_returns_no_delete BEFORE DELETE ON work_stage_returns
BEGIN SELECT RAISE(ABORT, 'work_stage_returns is append-only'); END;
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

/** The plan's lasting id: hq_work keeps it through a rename of the plan file. */
export function workIdOf(core: PulseCore, plan: string): string | null {
  const row = core.db.prepare('SELECT work_id FROM hq_work WHERE plan_key = ?').get(plan)
  return row ? text(row, 'work_id') : null
}

/** Appends one record; the task's last record said again adds nothing. */
export function appendWorkStage(core: PulseCore, entry: WorkStageEntry): WorkStageAppended {
  return core.transaction(() => addWorkStage(core, entry))
}

/** The same inside the caller's own transaction. */
export function addWorkStage(core: PulseCore, entry: WorkStageEntry): WorkStageAppended {
  const last = workStageStates(core, entry.task).find((state) => state.work === entry.work)?.current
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
      entry.note
    )
  return { status: 'written', record: { ...entry, id: Number(added.lastInsertRowid) } }
}

/** Every task with a record (or those of one row id), the one written last first. A Done he took back is not one. */
export function workStageStates(core: PulseCore, task?: string): HqWorkStageState[] {
  const latestOf = (group: string, where: string): SqliteRow[] =>
    core.db
      .prepare(
        `SELECT * FROM work_stages WHERE id IN (SELECT MAX(id) FROM work_stages WHERE id NOT IN (SELECT accepted_id FROM work_stage_returns) AND ${where} ${task === undefined ? '' : 'AND task = ?'} GROUP BY ${group}) ORDER BY id`
      )
      .all(...(task === undefined ? [] : [task]))
  const names = new Map(
    core.db
      .prepare('SELECT work_id, plan_key FROM hq_work')
      .all()
      .map((row) => [text(row, 'work_id'), text(row, 'plan_key')])
  )
  const workOf = (row: SqliteRow): string =>
    names.get(optionalText(row, 'work_id') ?? '') ?? text(row, 'work')
  const keyOf = (row: SqliteRow): string => `${workOf(row)}\u0000${text(row, 'task')}`
  const named = (field: 'report' | 'ask') =>
    new Map(
      latestOf('work, work_id, task', `${field} IS NOT NULL`).map((row) => [
        keyOf(row),
        { id: integer(row, 'id'), said: optionalText(row, field) }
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
        report: reports.get(key)?.said ?? null,
        reportId: reports.get(key)?.id ?? null,
        ask: asks.get(key)?.said ?? null,
        askId: asks.get(key)?.id ?? null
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

/** A chat without a plan has no row to name its project, and a closed one is not in the chat tree. */
function withChatProjects(core: PulseCore, states: HqWorkStageState[]): HqProgressFacts['tasks'] {
  const session = core.db.prepare('SELECT project, worktree_id FROM sessions WHERE session_id = ?')
  return states.map((state) => {
    if (!state.work.startsWith('chat:')) {
      return { ...state, workId: workIdOf(core, state.work) }
    }
    const rows = [state.current.sessionId, state.work.slice('chat:'.length)].map(
      (id) => (id ? session.get(id) : undefined) ?? {}
    )
    const chatProject = rows.map((row) => optionalText(row, 'project')).find(Boolean)
    // Why: the project name comes from HQ and may be empty; the worktree still says which repo.
    const worktreeId = rows.map((row) => optionalText(row, 'worktree_id')).find(Boolean)
    return {
      ...state,
      chatProject: chatProject ?? null,
      chatRepoId: worktreeId ? getRepoIdFromWorktreeId(worktreeId) : null
    }
  })
}

/**
 * The plans as the Progress screen reads them, each with its Leads, past ones too. A removed plan stays:
 * only Done takes its tasks off. A renamed one does not — its lasting id went to the new name.
 */
function progressWorks(core: PulseCore): HqProgressWork[] {
  return core.db
    .prepare(
      'SELECT w.card, w.plan_path, h.lead, h.work_id FROM works w LEFT JOIN hq_work h ON h.plan_key = w.key WHERE w.gone_at IS NULL OR (w.gone_at >= ? AND h.work_id IS NOT NULL) ORDER BY w.updated_at DESC, w.key'
    )
    .all(HQ_PROGRESS_KEEPS_SINCE)
    .map((row) => {
      const { key, title, planPath, state, stateWhy, chats, tasks } = parseCard(row)
      const lead = optionalText(row, 'lead')
      return {
        key,
        workId: optionalText(row, 'work_id'),
        title,
        planPath,
        // The column is emptied once another plan has the file (claimPlanNames); the card keeps the old path.
        ...(text(row, 'plan_path') ? {} : { pathTaken: true as const }),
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
    states: (): HqProgressFacts['tasks'] => withChatProjects(core(), workStageStates(core())),
    works: (): HqProgressWork[] => progressWorks(core()),
    chatStarts: (): ChatStart[] => chatStarts(core()),
    ownChats: (
      firsts: readonly string[],
      works: readonly HqProgressWork[],
      nameOf: (sessionId: string) => string | null
    ) => ownChats(core(), firsts, works, nameOf),
    planIdOf: (plan: string): string | null => workIdOf(core(), plan),
    /** The name the plan has now. */
    planNameOf: (id: string): string | null => {
      const row = core().db.prepare('SELECT plan_key FROM hq_work WHERE work_id = ?').get(id)
      return row ? text(row, 'plan_key') : null
    },
    /** The plan of this name is known, and it is this very file (null: the disk cannot say). */
    knowsPlan: (plan: string, fileId: string | null): boolean => {
      const row = core().db.prepare('SELECT file_id FROM hq_work WHERE plan_key = ?').get(plan)
      return !!row && (fileId === null || optionalText(row, 'file_id') === fileId)
    },
    /** Launched by another chat; a chat that only got a message from one (`send`) is not. */
    startedByChat: (sessionId: string): boolean =>
      !!core()
        .db.prepare("SELECT 1 AS one FROM chat_links WHERE session_id = ? AND via = 'launch'")
        .get(sessionId),
    /** The chat and the chats it continued, back to the first. */
    chainOf: (sessionId: string): string[] => chainBack(core(), sessionId),
    /** Every step back from these chats, as `hq.chatLinks` gives them for all. */
    handoffsBehind: (sessionIds: readonly string[]): HqChatContinuation[] =>
      core()
        .db.prepare(
          `WITH RECURSIVE back(id) AS (SELECT value FROM json_each(?) UNION
             SELECT s.parent_session_id FROM sessions s JOIN back ON s.session_id = back.id
             WHERE s.parent_session_id IS NOT NULL)
           SELECT s.session_id, s.parent_session_id FROM sessions s JOIN back ON s.session_id = back.id
           WHERE s.parent_session_id IS NOT NULL`
        )
        .all(JSON.stringify(sessionIds))
        .map((row) => ({
          sessionId: text(row, 'session_id'),
          fromSessionId: text(row, 'parent_session_id')
        })),
    leadsOpenPlan: (sessionId: string): boolean => leadsOpenPlan(core(), sessionId)
  }
}
