import type { OgeValue } from '../../kernel/contract'
import type { OgeRow, OgeTx } from '../../store/oge-tx'

export type DispatchTask = {
  id: string
  /** The lead's task; null = this chat leads. */
  parent: string | null
  cwd: string
  brief: string
  plan_path: string | null
  state: 'queued' | 'running' | 'stopped' | 'done'
  failed_starts: number
  note: string
  /** A fresh chat was already given after five failures of one check. */
  fresh: number
  step: 'plan' | 'compact' | 'reread' | null
  step_mark: string | null
}

export type DispatchAttempt = {
  /** Also the chat's name in the window. */
  id: string
  task: string
  n: number
  state: 'starting' | 'live' | 'asleep' | 'ended'
  window: string
  host_id: string | null
  session_id: string | null
  status: string | null
  start_error: string | null
  started_at: number
  silent_checks: number
  checked_at: number
  screen: string | null
  report: 'done' | 'failed' | null
}

/** `text` is for whoever carries the task; the others only for the chat that has it now. */
export type LetterKind = 'text' | 'answer' | 'step' | 'nudge'
export type DispatchLetter = { id: string; kind: LetterKind; body: string; tries: number }
export type DispatchQuestion = { id: string; task: string; body: string }

/** The dispatcher's own tables: every call is one plain read or write inside the caller's transaction. */
export class DispatchBook {
  constructor(readonly tx: OgeTx) {}

  private rows<T>(query: string, ...values: OgeValue[]): T[] {
    return this.tx.all(query, ...values) as OgeRow[] as T[]
  }

  task(id: string): DispatchTask | undefined {
    return this.rows<DispatchTask>('SELECT * FROM dispatch_task WHERE id = ?', id)[0]
  }

  queued(): DispatchTask[] {
    return this.rows("SELECT * FROM dispatch_task WHERE state = 'queued' ORDER BY queued_at, rowid")
  }

  addTask(
    task: Pick<DispatchTask, 'id' | 'parent' | 'cwd' | 'brief' | 'plan_path'>,
    work: string | null
  ): void {
    this.tx.all(
      `INSERT INTO dispatch_task (id, parent, work_id, cwd, brief, plan_path, state, queued_at)
       VALUES (?, ?, ?, ?, ?, ?, 'queued', ?) ON CONFLICT (id) DO NOTHING`,
      task.id,
      task.parent,
      work,
      task.cwd,
      task.brief,
      task.plan_path,
      this.tx.now()
    )
  }

  setTask(id: string, fields: Partial<DispatchTask>): void {
    this.set('dispatch_task', id, fields)
  }

  attempt(id: string): DispatchAttempt | undefined {
    return this.rows<DispatchAttempt>('SELECT * FROM dispatch_attempt WHERE id = ?', id)[0]
  }

  latest(task: string): DispatchAttempt | undefined {
    return this.rows<DispatchAttempt>(
      'SELECT * FROM dispatch_attempt WHERE task = ? ORDER BY n DESC LIMIT 1',
      task
    )[0]
  }

  attempts(...states: DispatchAttempt['state'][]): DispatchAttempt[] {
    return this.rows(
      'SELECT * FROM dispatch_attempt WHERE state IN (SELECT value FROM json_each(?)) ORDER BY rowid',
      JSON.stringify(states)
    )
  }

  addAttempt(task: string, window: string): DispatchAttempt {
    const n = (this.latest(task)?.n ?? 0) + 1
    const id = `${task}#${n}`
    this.tx.all(
      `INSERT INTO dispatch_attempt (id, task, n, state, window, started_at) VALUES (?, ?, ?, 'starting', ?, ?)`,
      id,
      task,
      n,
      window,
      this.tx.now()
    )
    return this.attempt(id)!
  }

  setAttempt(id: string, fields: Partial<DispatchAttempt> & { report_text?: string }): void {
    this.set('dispatch_attempt', id, fields)
  }

  private set(table: string, id: string, fields: Record<string, OgeValue | undefined>): void {
    const names = Object.keys(fields)
    this.tx.all(
      `UPDATE ${table} SET ${names.map((name) => `${name} = ?`).join(', ')} WHERE id = ?`,
      ...names.map((name) => fields[name] ?? null),
      id
    )
  }

  /** The same id is one letter, however often it is written. */
  write(id: string, task: string, kind: LetterKind, body: string): boolean {
    return (
      this.tx.all(
        `INSERT INTO dispatch_letter (id, task, kind, body, at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (id) DO NOTHING RETURNING seq`,
        id,
        task,
        kind,
        body,
        this.tx.now()
      ).length > 0
    )
  }

  unsent(task: string, kinds?: readonly LetterKind[]): DispatchLetter[] {
    return this.rows<DispatchLetter>(
      `SELECT id, kind, body, tries FROM dispatch_letter WHERE task = ? AND state <> 'sent' ORDER BY seq`,
      task
    ).filter(({ kind }) => !kinds || kinds.includes(kind))
  }

  dropPersonal(task: string): void {
    this.tx.all(
      "DELETE FROM dispatch_letter WHERE task = ? AND state <> 'sent' AND kind <> 'text'",
      task
    )
  }

  setLetter(id: string, state: 'sending' | 'sent'): void {
    this.tx.all(
      `UPDATE dispatch_letter SET state = ?1, tries = tries + (?1 = 'sending') WHERE id = ?2`,
      state,
      id
    )
  }

  addCheck(run: string, task: string, name: string, green: boolean, why: string): boolean {
    return (
      this.tx.all(
        `INSERT INTO dispatch_check (run, task, name, green, why, at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (run) DO NOTHING RETURNING seq`,
        run,
        task,
        name,
        green ? 1 : 0,
        why,
        this.tx.now()
      ).length > 0
    )
  }

  /** Why this check failed, time after time, since it was last green or a fresh chat took over. */
  failures(task: string, name: string): string[] {
    return this.rows<{ why: string }>(
      `SELECT why FROM dispatch_check WHERE task = ?1 AND name = ?2 AND seq > MAX(
         (SELECT checks_from FROM dispatch_task WHERE id = ?1),
         COALESCE((SELECT MAX(seq) FROM dispatch_check WHERE task = ?1 AND name = ?2 AND green = 1), 0))
       ORDER BY seq`,
      task,
      name
    ).map((row) => row.why)
  }

  countAnew(task: string): void {
    this.tx.all(
      `UPDATE dispatch_task SET failed_starts = 0,
         checks_from = COALESCE((SELECT MAX(seq) FROM dispatch_check), 0) WHERE id = ?`,
      task
    )
  }

  addNote(task: string, text: string): void {
    this.tx.all('UPDATE dispatch_task SET note = note || ? WHERE id = ?', `${text.trim()}\n`, task)
  }

  /** One open question per id; its lead hears of it once. */
  ask(id: string, task: string, body: string): void {
    const opened = this.tx.all(
      `INSERT INTO dispatch_question (id, task, body, at) VALUES (?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET body = excluded.body, at = excluded.at, closed_at = NULL
       WHERE closed_at IS NOT NULL RETURNING at`,
      id,
      task,
      body,
      this.tx.now()
    )
    if (opened.length > 0) {
      this.tx.event('dispatch.question', 'dispatch_task', task, { id, body })
      const parent = this.task(task)?.parent
      if (parent) {
        this.write(
          `question:${id}:${this.tx.now()}`,
          parent,
          'text',
          `Question on ${task}: ${body}`
        )
      }
    }
  }

  questions(task?: string): DispatchQuestion[] {
    return this.rows(
      `SELECT id, task, body FROM dispatch_question
       WHERE closed_at IS NULL AND task = COALESCE(?, task) ORDER BY at, rowid`,
      task ?? null
    )
  }

  closeQuestion(id: string): void {
    this.tx.all(
      'UPDATE dispatch_question SET closed_at = ? WHERE id = ? AND closed_at IS NULL',
      this.tx.now(),
      id
    )
  }
}
