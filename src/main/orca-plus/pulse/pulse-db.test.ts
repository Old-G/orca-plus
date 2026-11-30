import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import { onPulseChanged } from './pulse-change-events'
import { PulseCore } from './pulse-core'
import { PulseDb, pulseDbPath } from './pulse-db'
import { latestEventSeq } from './pulse-events'
import { PULSE_SCHEMA_VERSION } from './pulse-schema'

// Why: version 10 (hq-request-ledger) and 13 (hq-attribution-log) came after every lifted version below.
function undoLedger(raw: { exec: (sql: string) => unknown }): void {
  raw.exec(
    'DROP TABLE attribution_log; DROP TABLE ledger_rules; DROP TABLE conversation_messages; DROP TABLE conversations; DROP INDEX waitings_by_conversation'
  )
  for (const column of [
    'conversation_id',
    'draft_id',
    'decision_id',
    'sent_text',
    'sent_at',
    'expects'
  ]) {
    raw.exec(`ALTER TABLE waitings DROP COLUMN ${column}`)
  }
}

const directories: string[] = []
const open: PulseDb[] = []

async function tempPath(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'orca-pulse-'))
  directories.push(directory)
  return pulseDbPath(directory)
}

function openDb(path = ':memory:'): PulseDb {
  let tick = 1_000
  let id = 0
  const db = new PulseDb(path, { now: () => (tick += 1_000), newId: () => `id-${++id}` })
  open.push(db)
  return db
}

afterEach(async () => {
  for (const db of open.splice(0)) {
    try {
      db.close()
    } catch {
      // closed by the test
    }
  }
  await Promise.all(directories.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

const WAITING_REPLY_COLUMNS = [
  'agent_session_id',
  'pane_key',
  'worktree_id',
  'reply',
  'reply_author',
  'reply_ts',
  'replied_at',
  'reply_delivered_at',
  'reply_link',
  'reply_author_id'
]

function dropWaitingReplyColumns(raw: Database.Database): void {
  for (const column of WAITING_REPLY_COLUMNS) {
    raw.exec(`ALTER TABLE waitings DROP COLUMN ${column}`)
  }
  // Why: version 4 (hq-sent-history) came after; an older file has none of it either.
  raw.exec('ALTER TABLE decisions DROP COLUMN context')
}

describe('PulseDb schema', () => {
  it('creates every table at the current version', async () => {
    const path = await tempPath()
    openDb(path).close()
    const raw = new Database(path)
    try {
      expect(raw.pragma('user_version', { simple: true })).toBe(PULSE_SCHEMA_VERSION)
      const tables = raw
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .all()
        .map((row) => row.name)
      expect(tables).toEqual(
        expect.arrayContaining(['decisions', 'drafts', 'events', 'inbox', 'people', 'waitings'])
      )
      expect(raw.pragma('journal_mode', { simple: true })).toBe('wal')
    } finally {
      raw.close()
    }
  })

  it('keeps records across a reopen and does not migrate twice', async () => {
    const path = await tempPath()
    const first = openDb(path)
    first.addWaiting({ direction: 'on-them', title: 'Contract from Ann', source: 'manual' })
    first.close()
    const second = openDb(path)
    expect(second.listWaitings().map((w) => w.title)).toEqual(['Contract from Ann'])
  })

  it('adds the next-step column to a current-version file without touching its version', async () => {
    const path = await tempPath()
    const first = openDb(path)
    first.addWaiting({ direction: 'on-them', title: 'Contract from Ann', source: 'manual' })
    first.close()
    const raw = new Database(path)
    raw.exec('ALTER TABLE waitings DROP COLUMN next_action')
    raw.close()
    const reopened = openDb(path)
    expect(reopened.listWaitings().map((w) => [w.title, w.nextAction])).toEqual([
      ['Contract from Ann', null]
    ])
    const check = new Database(path)
    expect(check.pragma('user_version', { simple: true })).toBe(PULSE_SCHEMA_VERSION)
    check.close()
  })

  it('adds the wake column to a current-version file and keeps the flag across a reopen', async () => {
    const path = await tempPath()
    const first = openDb(path)
    first.addWaiting({ direction: 'on-them', title: 'Waking', source: 'manual', wake: true })
    first.close()
    const kept = openDb(path)
    expect(kept.listWaitings().map((w) => [w.title, w.wake])).toEqual([['Waking', true]])
    kept.close()
    const raw = new Database(path)
    raw.exec('ALTER TABLE waitings DROP COLUMN wake')
    raw.close()
    const reopened = openDb(path)
    expect(reopened.listWaitings().map((w) => [w.title, Boolean(w.wake)])).toEqual([
      ['Waking', false]
    ])
    reopened.close()
    const check = new Database(path)
    expect(check.pragma('table_info(waitings)')).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'wake' })])
    )
    check.close()
  })

  it('lifts a version 5 feed to posts, dropping its old «sent» rows for the collector to redo', async () => {
    const path = await tempPath()
    const first = openDb(path)
    const row = { body: null, url: null, project: null, person: null, at: 1 }
    first.upsertFeed([
      { ...row, id: 'orca:d1', source: 'orca', kind: 'sent', title: 'git push --force' },
      { ...row, id: 'slack:T1', source: 'slack', kind: 'conversation', title: 'Возвраты' }
    ])
    first.close()
    const raw = new Database(path)
    raw.exec('ALTER TABLE feed DROP COLUMN post')
    // Why: version 7 (hq-reply-source-link) came after.
    raw.exec('ALTER TABLE waitings DROP COLUMN reply_link')
    raw.exec('ALTER TABLE waitings DROP COLUMN reply_author_id')
    undoLedger(raw)
    raw.pragma('user_version = 5')
    raw.close()
    const lifted = new PulseDb(path)
    open.push(lifted)
    expect(lifted.listFeed().map((item) => [item.id, item.post])).toEqual([['slack:T1', null]])
  })

  it('lifts a version 2 file to waitings that know their chat and answer', async () => {
    const path = await tempPath()
    const first = openDb(path)
    first.addWaiting({ direction: 'on-them', title: 'Export', source: 'manual' })
    first.close()
    const raw = new Database(path)
    dropWaitingReplyColumns(raw)
    // Why: files from before the feed (v5) have no feed table.
    raw.exec('DROP TABLE feed')
    undoLedger(raw)
    raw.pragma('user_version = 2')
    raw.close()
    const lifted = new PulseDb(path)
    open.push(lifted)
    const [waiting] = lifted.listWaitings()
    expect(waiting).toMatchObject({ title: 'Export', agentSessionId: null, reply: null })
    expect(
      lifted.recordWaitingReply(waiting.id, { text: 'ok', author: 'Ann', ts: '1.0' })?.reply
    ).toBe('ok')
  })

  it('lifts a version 1 file with drafts to the gate payload column', async () => {
    const path = await tempPath()
    const first = openDb(path)
    first.addDraft({ kind: 'message', body: 'old draft', source: 'agent' })
    first.close()
    const raw = new Database(path)
    raw.exec('ALTER TABLE drafts DROP COLUMN payload')
    dropWaitingReplyColumns(raw)
    // Why: files from before the feed (v5) have no feed table.
    raw.exec('DROP TABLE feed')
    undoLedger(raw)
    raw.pragma('user_version = 1')
    raw.close()

    // Why: random ids — the test clock would reuse the first file's ids.
    const lifted = new PulseDb(path)
    open.push(lifted)
    expect(lifted.listDrafts().map((d) => [d.body, d.call])).toEqual([['old draft', null]])
    const call = {
      agent: 'claude',
      toolName: 'mcp__claude_ai_Slack__slack_send_message',
      toolInput: { channel_id: 'D1', message: 'hi' },
      toolUseId: 'toolu_1',
      sessionId: 's1',
      cwd: '/repo',
      paneKey: null,
      agentSessionId: 'chat-1',
      service: 'Slack',
      operation: 'send message',
      editField: 'message'
    }
    const { record } = lifted.addDraft({ kind: 'message', body: 'hi', source: 'gate', call })
    expect(lifted.getDraft(record.id)?.call).toEqual(call)
  })

  it('abandons a pending draft without recording an approval', () => {
    const db = openDb()
    const { record } = db.addDraft({ kind: 'other', body: 'git push', source: 'gate' })
    expect(db.abandonDraft(record.id).status).toBe('rejected')
    expect(db.listDecisions()).toEqual([])
    expect(() => db.abandonDraft(record.id)).toThrow(/cannot go from rejected/)
  })

  it('refuses a file written by a newer schema', async () => {
    const path = await tempPath()
    const raw = new Database(path)
    raw.pragma(`user_version = ${PULSE_SCHEMA_VERSION + 1}`)
    raw.close()
    expect(() => openDb(path)).toThrow(/newer than this build/)
  })

  it.skipIf(process.platform === 'win32')('restricts the file to the owner', async () => {
    const path = await tempPath()
    openDb(path)
    expect((await stat(path)).mode & 0o777).toBe(0o600)
  })
})

describe('PulseDb events', () => {
  it('appends one event per change, in order, with the record as payload', () => {
    const db = openDb()
    const waiting = db.addWaiting({ direction: 'on-me', title: 'Review', source: 'agent' })
    db.closeWaiting(waiting.id, 'resolved', 'done')
    const events = db.listEventsSince(0)
    expect(events.map((e) => [e.kind, e.entityId])).toEqual([
      ['waiting.added', waiting.id],
      ['waiting.resolved', waiting.id]
    ])
    expect(events[1]?.payload).toMatchObject({ status: 'resolved', resolution: 'done' })
    expect(events[1]!.seq).toBeGreaterThan(events[0]!.seq)
    expect(db.latestEventSeq()).toBe(events[1]!.seq)
  })

  it('pages from a seq, so a reader resumes where it stopped', () => {
    const db = openDb()
    for (const title of ['a', 'b', 'c']) {
      db.addWaiting({ direction: 'on-me', title, source: 'agent' })
    }
    const [first] = db.listEventsSince(0, 1)
    expect(db.listEventsSince(first!.seq).map((e) => e.payload)).toMatchObject([
      { title: 'b' },
      { title: 'c' }
    ])
  })

  it('writes no event for a change that failed', () => {
    const db = openDb()
    const waiting = db.addWaiting({ direction: 'on-me', title: 'Once', source: 'agent' })
    db.closeWaiting(waiting.id, 'cancelled')
    const before = db.latestEventSeq()
    expect(() => db.closeWaiting(waiting.id, 'resolved')).toThrow(/already cancelled/)
    expect(db.latestEventSeq()).toBe(before)
  })

  it('rolls back the record and its event together when a write throws midway', () => {
    const core = new PulseCore(':memory:')
    try {
      expect(() =>
        core.transaction(() => {
          core.db
            .prepare(
              "INSERT INTO waitings (id, direction, title, source, created_at) VALUES ('w', 'on-me', 't', 'agent', 1)"
            )
            .run()
          core.emit('waiting.added', 'waiting', 'w', {})
          throw new Error('boom')
        })
      ).toThrow('boom')
      expect(core.db.prepare('SELECT COUNT(*) AS n FROM waitings').get()?.n).toBe(0)
      expect(latestEventSeq(core)).toBe(0)
    } finally {
      core.close()
    }
  })

  it('tells followers about committed changes only', () => {
    const db = openDb()
    let heard = 0
    const stop = onPulseChanged(() => {
      heard += 1
    })
    try {
      const waiting = db.addWaiting({ direction: 'on-me', title: 'Once', source: 'agent' })
      expect(heard).toBe(1)
      db.closeWaiting(waiting.id, 'resolved')
      expect(() => db.closeWaiting(waiting.id, 'resolved')).toThrow()
      db.listWaitings()
      expect(heard).toBe(2)
    } finally {
      stop()
    }
  })

  it('prunes old events but keeps the records and the seq moving forward', () => {
    const db = openDb()
    db.addWaiting({ direction: 'on-me', title: 'old', source: 'agent' })
    const cut = db.listEventsSince(0)[0]!.at + 1
    expect(db.pruneEvents(cut)).toBe(1)
    const next = db.addWaiting({ direction: 'on-me', title: 'new', source: 'agent' })
    expect(db.listWaitings()).toHaveLength(2)
    expect(db.listEventsSince(0).map((e) => [e.seq, e.entityId])).toEqual([[2, next.id]])
  })

  it('adds the chat roles table to a file at this version without bumping it (hq-chat-roles)', async () => {
    const path = await tempPath()
    openDb(path).close()
    const raw = new Database(path)
    // Why: the build before roles wrote the same version without the table; a rollback reads it again.
    raw.exec('DROP TABLE chat_roles')
    raw.close()
    const reopened = new PulseDb(path)
    reopened.chats.setRole({ sessionId: 'w1', role: 'worker', at: 1 })
    expect(reopened.chats.roleOf('w1')).toBe('worker')
    reopened.close()
    const check = new Database(path)
    expect(check.pragma('user_version', { simple: true })).toBe(PULSE_SCHEMA_VERSION)
    check.close()
  })
})

describe('pulseDbPath in a dev build (C2 bug 8)', () => {
  const dev = { ORCA_DEV_USER_DATA_PATH: '/Users/me/Library/Application Support/orca-dev' }

  it('refuses the installed Orca+ profile when the build is a dev copy', () => {
    expect(() => pulseDbPath('/Users/me/Library/Application Support/orca-plus', dev)).toThrow(
      /must not open the installed Orca\+ pulse database/
    )
  })

  it('gives a dev profile its own file, and the installed app its own', () => {
    expect(pulseDbPath('/Users/me/Library/Application Support/orca-dev-custom', dev)).toBe(
      '/Users/me/Library/Application Support/orca-dev-custom/orca-plus-pulse.db'
    )
    expect(pulseDbPath('/Users/me/Library/Application Support/orca-plus', {})).toBe(
      '/Users/me/Library/Application Support/orca-plus/orca-plus-pulse.db'
    )
  })
})
