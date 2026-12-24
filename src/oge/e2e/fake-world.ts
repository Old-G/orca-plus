import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FakeWindow } from '../host/fake-window'
import { OGE_PARTS } from '../parts'
import { Dispatcher } from '../parts/dispatch/dispatcher'
import { FakeSender } from '../parts/sending/fake-sender'
import { SendDoor } from '../parts/sending/send-door'
import { WorksFixture } from '../parts/works/works-fixture'
import { runPass, type OgePassResult } from '../run/oge-pass'
import { OgeStore } from '../store/oge-store'
import type { OgeRow, OgeTx } from '../store/oge-tx'

export const PLAN_KEY = '2026-12-24-demo'
export type Service = 'slack' | 'clickup'
export const THREAD: Record<Service, string> = { slack: 'slack:C1:1.1', clickup: 'clickup:DEV-1' }

/** What stays when OGE dies: Orca+'s base, the plans, the window, Slack and ClickUp. OGE itself is `store`,
 *  `door` and `dispatcher`; `restart` makes them anew from the file. */
export class FakeWorld {
  readonly dir = mkdtempSync(join(tmpdir(), 'oge-e2e-'))
  readonly pulseDb = join(this.dir, 'pulse.db')
  readonly runsDir = join(this.dir, 'runs')
  readonly orca: WorksFixture
  readonly sender = new FakeSender()
  window = new FakeWindow('A')
  store!: OgeStore
  door!: SendDoor
  dispatcher!: Dispatcher
  private planStatus = ''

  constructor() {
    mkdirSync(this.runsDir)
    this.orca = new WorksFixture(this.pulseDb)
    this.orca.db.exec(`
ALTER TABLE waitings ADD COLUMN sent_ts TEXT;
ALTER TABLE waitings ADD COLUMN reply_ts TEXT;
ALTER TABLE waitings ADD COLUMN reply_author_id TEXT;
ALTER TABLE journal ADD COLUMN title TEXT;
ALTER TABLE journal ADD COLUMN needs TEXT;
ALTER TABLE journal ADD COLUMN status TEXT;
ALTER TABLE waitings ADD COLUMN reply_parts TEXT;
ALTER TABLE chat_events ADD COLUMN ts TEXT;
CREATE TABLE inbox (id TEXT PRIMARY KEY, kind TEXT, ref_id TEXT, dedupe_key TEXT, created_at INTEGER, done_at INTEGER,
  done_action TEXT);
CREATE TABLE events (seq INTEGER PRIMARY KEY, at INTEGER, kind TEXT, entity_id TEXT, payload TEXT);
CREATE TABLE slack_ai_marks (channel TEXT, ts TEXT, chat TEXT, via TEXT, at INTEGER);
CREATE TABLE router_log (key TEXT PRIMARY KEY, at INTEGER, how TEXT, target TEXT, chosen TEXT, outcome TEXT,
  outcome_at INTEGER);`)
    this.restart()
  }

  /** A new OGE process over the same file. */
  restart(): void {
    if (this.store?.db.isOpen) {
      this.store.close()
    }
    this.store = new OgeStore(join(this.dir, 'oge.db'), OGE_PARTS)
    this.door = new SendDoor(this.store, this.sender)
    this.openWindow(this.window)
  }

  openWindow(window: FakeWindow): void {
    this.window = window
    this.dispatcher = new Dispatcher(this.store, window, {
      diffOf: async () => '',
      planMark: () => null
    })
  }

  remove(): void {
    if (this.store.db.isOpen) {
      this.store.close()
    }
    this.orca.db.close()
    rmSync(this.dir, { recursive: true, force: true })
  }

  get tx(): OgeTx {
    return this.store.as('test')
  }

  look(): Promise<OgePassResult> {
    const { store, pulseDb, runsDir } = this
    return runPass({ store, pulseDb, runsDir, parts: OGE_PARTS })
  }

  /** Written once per status: a step done again is no new edit of the plan. */
  writePlan(status: string): void {
    if (this.planStatus === status) {
      return
    }
    this.planStatus = status
    writeFileSync(
      join(this.runsDir, `${PLAN_KEY}.md`),
      `# Demo work

Lead chat: acme/lead-demo (11111111)

Goal: Ann knows when the report comes

| # | Task | Chat | Status |
|---|---|---|---|
| A1 | Answer Ann | x | ${status} |
`
    )
  }

  /** Orca+ sees the chat too, takes it for the work's lead and knows it wrote in both threads before. */
  orcaKnowsLead(chat: string): void {
    this.writePlan('in work')
    this.orca.chat(chat, { role: 'lead', address: 'acme/lead-demo' })
    this.orca.plan('W1', PLAN_KEY, chat)
    this.orca.db.prepare('UPDATE works SET plan_path = ?').run(join(this.runsDir, `${PLAN_KEY}.md`))
    this.orca.sent('1.1', '1.2', chat, this.orca.start)
    this.orca.sent('DEV-1', '7', chat, this.orca.start)
    this.orca.db.exec("UPDATE conversations SET key = 'clickup:DEV-1' WHERE id = 'DEV-1'")
  }

  /** Orca+ took in Ann's words: a request card for Slack, a line of the task for ClickUp. */
  annWrites(service: Service, text: string, at = Date.now()): string {
    const ts = service === 'slack' ? `${Math.floor(at / 1000)}.000100` : '8'
    const { db } = this.orca
    if (service === 'slack') {
      const card = {
        channel: 'C1',
        ts,
        threadTs: '1.1',
        author: 'Ann',
        authorSlackId: 'U1',
        at,
        text
      }
      db.prepare(
        'INSERT OR IGNORE INTO inbox (id, kind, ref_id, dedupe_key, created_at, done_at) VALUES (?, ?, ?, ?, ?, NULL)'
      ).run('card-1', 'hq-intake', JSON.stringify(card), 'ann-1', at)
    } else {
      db.prepare(
        `INSERT OR IGNORE INTO conversation_messages (conversation_id, ts, direction, author_id, text, at, reader)
         VALUES ('DEV-1', ?, 'in', 'U1', ?, ?, 'clickup-api')`
      ).run(ts, text, at)
    }
    return `${THREAD[service]}#${ts}`
  }

  /** The owner is done with Ann's card. */
  cardDone(): void {
    this.orca.db.prepare('UPDATE inbox SET done_at = ? WHERE done_at IS NULL').run(Date.now())
  }

  orcaClosesWork(): void {
    this.writePlan('DONE')
    this.orca.db
      .prepare("UPDATE works SET state = 'done', updated_at = ? WHERE key = ? AND state <> 'done'")
      .run(Date.now(), PLAN_KEY)
  }

  /** OGE forgets how far it had read and takes in every record of Orca+ again. */
  async readAllAgain(): Promise<void> {
    this.store.db.exec("DELETE FROM oge_state WHERE name LIKE 'pulse:%'")
    await this.look()
    await this.look() // what the parts wrote in the first one reaches them in the next
  }

  rows(query: string, ...values: string[]): OgeRow[] {
    return this.tx.all(query, ...values)
  }

  /** All OGE holds but its own clock: cursors and the moments of the looks. */
  dump(): Record<string, unknown[]> {
    const tables = this.rows(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'oge_state' ORDER BY name"
    )
    return Object.fromEntries(
      tables.map(({ name }) => [
        String(name),
        this.store.db.prepare(`SELECT * FROM ${String(name)}`).all()
      ])
    )
  }
}
