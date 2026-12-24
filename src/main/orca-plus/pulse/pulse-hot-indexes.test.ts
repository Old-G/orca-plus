// Custom build (pulse-hot-indexes): the lookups HQ runs after every pulse write read by index, never
// by a whole-table scan, and an older file picks the indexes up without a version bump.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HqJournalInput } from '../../../shared/hq-journal'
import Database from '../../sqlite/sync-database'
import { liveSessionOf } from './pulse-chat-chain'
import { headquarters } from './pulse-headquarters'
import { reportParentOf } from './pulse-chat-supervision'
import { PulseCore } from './pulse-core'
import { addInboxItem, listInbox, markInboxDone, syncInboxKind } from './pulse-inbox'
import { hqPlusFeedInbox, hqPlusFeedKeep } from '../../../shared/hq-plus-feed-inbox'
import { listDecisions } from './pulse-decisions'
import { forgetLedgerMail } from './pulse-ledger-forget'
import { listJournal, recordJournal } from './pulse-journal'
import { PULSE_SCHEMA_VERSION } from './pulse-schema'
import { chainBack } from './pulse-router-graph'
import { listSessionsByAddress } from './pulse-sessions'

const cores: PulseCore[] = []
const directories: string[] = []

function openCore(path = ':memory:'): PulseCore {
  let tick = 1_000
  let id = 0
  const core = new PulseCore(path, { now: () => (tick += 1_000), newId: () => `id-${++id}` })
  cores.push(core)
  return core
}

afterEach(async () => {
  vi.restoreAllMocks()
  for (const core of cores.splice(0)) {
    try {
      core.close()
    } catch {
      // closed by the test
    }
  }
  await Promise.all(directories.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

/** Every SELECT `run` prepares, with SQLite's plan for it. */
function plansOf(core: PulseCore, run: () => void): { sql: string; plan: string }[] {
  const statements = new Set<string>()
  const prepare = core.db.prepare.bind(core.db)
  const spy = vi.spyOn(core.db, 'prepare').mockImplementation((sql: string) => {
    statements.add(sql)
    return prepare(sql)
  })
  run()
  spy.mockRestore()
  return [...statements]
    .filter((sql) => /^\s*SELECT/i.test(sql))
    .map((sql) => ({
      sql,
      plan: core.db
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all()
        .map((row) => String(row.detail))
        .join(' | ')
    }))
}

function scans(plans: { sql: string; plan: string }[], table: string): string[] {
  return plans
    .filter(({ plan }) => new RegExp(`\\bSCAN ${table}\\b`).test(plan))
    .map(({ sql, plan }) => `${sql} -> ${plan}`)
}

function entry(overrides: Partial<HqJournalInput> = {}): HqJournalInput {
  return {
    workspace: 'acme',
    kind: 'chat.report',
    project: 'acme-api',
    address: 'acme-api/billing',
    sessionId: 'session-1',
    personId: null,
    title: 'Done: invoices paginate',
    needs: 'owner:decide',
    replyTo: null,
    refKind: null,
    refId: null,
    source: 'chat-report',
    dedupeKey: 'report-1',
    ...overrides
  }
}

describe('pulse hot-path indexes', () => {
  it('syncs a bell kind without scanning the inbox for answered keys', () => {
    const core = openCore()
    const bell = (key: string) => ({ kind: 'hq-remind', title: key, dedupeKey: key })
    syncInboxKind(core, 'hq-remind', [bell('ann'), bell('bob')])
    const plans = plansOf(core, () => {
      syncInboxKind(core, 'hq-remind', [bell('ann'), bell('carol')])
    })
    expect(plans.length).toBeGreaterThan(0)
    expect(scans(plans, 'inbox')).toEqual([])
  })

  it("reads the Board's questions by the open cards' index and never scans chats for a room", () => {
    const core = openCore()
    const plans = plansOf(core, () => headquarters(core, 'work')).filter(({ sql }) =>
      sql.includes('hq_questions')
    )
    expect(plans).toHaveLength(1)
    expect(plans[0].plan).toContain('USING INDEX inbox_open')
    expect(scans(plans, 'sessions')).toEqual([])
    expect(scans(plans, 'inbox')).toEqual([])
  })

  it('reads one chat, open rows, a kind since a moment, a source and a key by index', () => {
    const core = openCore()
    recordJournal(core, [entry(), entry({ dedupeKey: 'report-2', status: 'done' })])
    const plans = plansOf(core, () => {
      listJournal(core, { kind: 'chat.report', sessionId: 'session-1', oldestFirst: true })
      listJournal(core, { kind: 'chat.report', sessionId: 'session-1', limit: 1 })
      listJournal(core, { kind: 'chat.report', needs: 'owner', status: 'open', limit: 500 })
      listJournal(core, { kind: 'chat.report', since: 0, limit: 300 })
      listJournal(core, { source: 'hq-sessions', limit: 500 })
      listJournal(core, { source: 'hq-sessions', dedupeKey: 'report-1', limit: 1 })
    })
    expect(plans).toHaveLength(6)
    expect(scans(plans, 'journal')).toEqual([])
  })

  it("reads HQ+'s feed and one chat's rows by index", () => {
    const core = openCore()
    recordJournal(core, [entry(), entry({ dedupeKey: 'report-2', status: 'done' })])
    addInboxItem(core, { kind: 'agent-finished', title: 'Done' })
    const keep = hqPlusFeedKeep(listJournal(core, { since: 0 }), 0)
    const plans = plansOf(core, () => {
      listJournal(core, { since: 0, limit: 500 })
      listJournal(core, { needs: 'owner', status: 'open', limit: 500 })
      listJournal(core, { needs: 'owner', since: 0, limit: 500 })
      listJournal(core, { sessionId: 'session-1', limit: 100 })
      listInbox(core, { includeDone: true, since: 0, kinds: ['agent-finished'], keep })
    })
    expect(plans).toHaveLength(5)
    expect(scans(plans, 'journal')).toEqual([])
    expect(scans(plans, 'inbox')).toEqual([])
  })

  it("reads the owner's rows since a moment by party and time, not by time alone", () => {
    const core = openCore()
    recordJournal(core, [
      entry({ needs: 'owner:approve' }),
      entry({ dedupeKey: 'report-2', needs: 'nobody' }),
      entry({ dedupeKey: 'report-3', needs: 'agent:acme-api/billing' })
    ])
    const plans = plansOf(core, () => {
      listJournal(core, { needs: 'owner', since: 0, limit: 500 })
    })
    expect(plans.map(({ plan }) => plan)).toEqual([
      expect.stringContaining('USING INDEX journal_by_needs_at')
    ])
    expect(listJournal(core, { needs: 'owner', since: 0 }).map((row) => row.needs)).toEqual([
      'owner:approve'
    ])
    expect(listJournal(core, { needs: 'agent', since: 0 }).map((row) => row.needs)).toEqual([
      'agent:acme-api/billing'
    ])
  })

  it("reads one decision kind's unmirrored rows by kind", () => {
    const core = openCore()
    const plans = plansOf(core, () => {
      listDecisions(core, { unmirrored: true, kind: 'decision', limit: 100 })
    })
    expect(plans.map(({ plan }) => plan)).toEqual([
      expect.stringContaining('USING INDEX decisions_by_kind')
    ])
  })

  it("returns the settled bell items HQ+'s feed keeps, and only those", () => {
    const core = openCore()
    const add = (
      kind: string,
      title: string,
      refKind: string | null = null,
      refId: string | null = null
    ) => addInboxItem(core, { kind, title, refKind, refId, dedupeKey: title }).record
    const settle = (id: string) => markInboxDone(core, id, 'done')
    const oldDone = add('agent-finished', 'old done')
    const oldReport = add('hq-report', 'old report')
    const pointed = add('agent-finished', 'pointed at')
    const approval = add('outgoing-approval', 'approval', 'outgoing', 'send-1')
    const otherApproval = add('outgoing-approval', 'other approval', 'outgoing', 'send-2')
    const bareApproval = add('outgoing-approval', 'bare approval')
    for (const item of [oldDone, oldReport, pointed, approval, otherApproval, bareApproval]) {
      settle(item.id)
    }
    const dayStart = settle(add('agent-finished', 'probe').id).doneAt! + 1
    add('agent-finished', 'still open')
    settle(add('agent-finished', 'settled today').id)
    recordJournal(core, [
      entry({ refKind: 'inbox', refId: pointed.id }),
      entry({ dedupeKey: 'report-2', refKind: 'outgoing', refId: 'send-1' })
    ])
    const entries = listJournal(core, { since: 0 })
    const every = listInbox(core, {
      includeDone: true,
      since: 0,
      kinds: ['agent-finished', 'hq-report', 'outgoing-approval']
    })
    const kept = listInbox(core, {
      includeDone: true,
      since: 0,
      keep: hqPlusFeedKeep(entries, dayStart)
    })
    expect(kept.map((item) => item.title)).toEqual(
      hqPlusFeedInbox(every, entries, dayStart).map((item) => item.title)
    )
    expect(kept.map((item) => item.title).sort()).toEqual(
      ['approval', 'old report', 'pointed at', 'settled today', 'still open'].sort()
    )
    expect(
      listInbox(core, { includeDone: true, kinds: ['hq-report'] }).map((item) => item.title)
    ).toEqual(['old report'])
  })

  // Custom build (c6-input-lag): the bell and earlier-requests read one kind, done rows included.
  it('reads one bell kind, done rows included, by index', () => {
    const core = openCore()
    addInboxItem(core, { kind: 'slack-request', title: 'a', dedupeKey: 'a' })
    addInboxItem(core, { kind: 'agent-finished', title: 'b', dedupeKey: 'b' })
    const plans = plansOf(core, () => {
      listInbox(core, { includeDone: true, kind: 'slack-request' })
    })
    expect(plans).toHaveLength(1)
    expect(plans[0].plan).toContain('inbox_by_kind')
    expect(
      listInbox(core, { includeDone: true, kind: 'slack-request' }).map((i) => i.title)
    ).toEqual(['a'])
  })

  it("forgets a mail thread's answers in the waiting events by index, not by a scan of every event", () => {
    const core = openCore()
    const updates: string[] = []
    const prepare = core.db.prepare.bind(core.db)
    vi.spyOn(core.db, 'prepare').mockImplementation((sql: string) => {
      if (/^\s*UPDATE events SET payload/i.test(sql)) {
        updates.push(sql)
      }
      return prepare(sql)
    })
    core.db
      .prepare(
        "INSERT INTO conversations (id, key, title, created_at, last_at) VALUES ('c1', 'gmail:t', 'x', 1, 1)"
      )
      .run()
    forgetLedgerMail(core)
    forgetLedgerMail(core, 1_000_000)
    vi.restoreAllMocks()
    expect(updates.length).toBeGreaterThan(0)
    for (const sql of updates) {
      const plan = core.db
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all(...(sql.includes('?') ? Array(sql.split('?').length - 1).fill('x') : []))
        .map((row) => String(row.detail))
        .join(' | ')
      expect(plan).toContain('USING INDEX events_by_entity_id')
      expect(plan).not.toMatch(/\bSCAN events\b/)
    }
  })

  it('follows a handoff chain by index', () => {
    const core = openCore()
    const plans = plansOf(core, () => {
      liveSessionOf(core, 'session-1')
    })
    expect(plans.length).toBeGreaterThan(0)
    expect(scans(plans, 'sessions')).toEqual([])
    expect(scans(plans, 'journal')).toEqual([])
  })

  it("T49 feed read stays cheap: a thread's chats look up their own handoff, not every handoff", () => {
    const core = openCore()
    const plans = plansOf(core, () => {
      listSessionsByAddress(core, 'acme-api/billing')
    })
    expect(plans).toHaveLength(1)
    expect(plans[0].plan).toContain('journal_by_ref (kind=? AND ref_id=?)')
    expect(plans[0].plan).not.toContain('journal_by_kind_session')
  })

  it('T49 the way back along a handoff chain reads one chat, not every handoff', () => {
    const core = openCore()
    recordJournal(core, [
      entry({ kind: 'session.handoff', sessionId: 'session-2', refId: 'session-1' })
    ])
    const plans = plansOf(core, () => {
      expect(chainBack(core, 'session-2')).toEqual(['session-2', 'session-1'])
      reportParentOf(core, 'session-2')
    }).filter(({ sql }) => sql.includes('ref_id AS prev'))
    expect(plans).toHaveLength(2)
    for (const { sql, plan } of plans) {
      // Why the text too: Node's SQLite picks this index itself, the app's newer one does not.
      expect(sql).toContain('INDEXED BY journal_by_kind_session')
      expect(plan).toContain('journal_by_kind_session (kind=? AND session_id=?)')
    }
  })

  it('finds a row by its key, and only that row', () => {
    const core = openCore()
    recordJournal(core, [entry(), entry({ dedupeKey: 'report-2', title: 'Done: exports' })])
    const found = listJournal(core, { dedupeKey: 'report-1', limit: 1 })
    expect(found.map((row) => row.title)).toEqual(['Done: invoices paginate'])
    expect(listJournal(core, { source: 'other', dedupeKey: 'report-1' })).toEqual([])
  })

  it('adds the indexes to a file already at the current version, keeping its version', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'pulse-hot-indexes-'))
    directories.push(directory)
    const path = join(directory, 'orca-plus-pulse.db')
    openCore(path).close()
    const raw = new Database(path)
    try {
      for (const index of [
        'inbox_by_dedupe',
        'journal_by_kind_session',
        'journal_by_kind_status',
        'journal_by_kind_at',
        'journal_by_source',
        'sessions_by_parent',
        'journal_by_at',
        'journal_by_session',
        'journal_by_status',
        'inbox_by_created',
        'inbox_by_kind',
        'journal_by_needs_at',
        'decisions_by_kind',
        'events_by_entity_id'
      ]) {
        raw.exec(`DROP INDEX ${index}`)
      }
    } finally {
      raw.close()
    }
    openCore(path).close()
    const check = new Database(path)
    try {
      expect(check.pragma('user_version', { simple: true })).toBe(PULSE_SCHEMA_VERSION)
      const names = check
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' ORDER BY name")
        .all()
        .map((row) => String(row.name))
      expect(names).toEqual(
        expect.arrayContaining([
          'inbox_by_dedupe',
          'journal_by_kind_session',
          'journal_by_kind_status',
          'journal_by_kind_at',
          'journal_by_source',
          'sessions_by_parent',
          'journal_by_at',
          'journal_by_session',
          'journal_by_status',
          'inbox_by_created',
          'inbox_by_kind',
          'journal_by_needs_at',
          'decisions_by_kind',
          'events_by_entity_id'
        ])
      )
    } finally {
      check.close()
    }
  })
})
