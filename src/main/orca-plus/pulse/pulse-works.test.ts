import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import { PulseCore } from './pulse-core'
import { PulseDb } from './pulse-db'
import { forgetLedgerMail } from './pulse-ledger-forget'
import { syncWorks, type HqWorkPlanFile } from './pulse-works'
import { readHqWorkPlans, retireGoneWorks } from './pulse-works-files'
import { hqChatRefs, parseHqWorkPlan } from '../../../shared/hq-work-plan'
import { GOAL_FIND_FULL_MS, findOwnerQuote } from './pulse-works-goal-find'

const NOW = 1_800_000_000_000
const DAY = 24 * 60 * 60 * 1000
const LEAD = 'aaaaaaaa-1111-2222-3333-444444444444'
const WORKER = 'bbbbbbbb-1111-2222-3333-444444444444'

const open: PulseCore[] = []
const dirs: string[] = []
function core(): PulseCore {
  const c = new PulseCore(':memory:', { now: () => NOW, newId: () => 'x' })
  open.push(c)
  return c
}
afterEach(() => {
  for (const c of open.splice(0)) {
    c.close()
  }
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function session(
  c: PulseCore,
  id: string,
  address: string | null,
  lastAt = NOW,
  parent: string | null = null
) {
  c.db
    .prepare(
      `INSERT INTO sessions (session_id, address, workspace, state, opened_at, last_activity_at, parent_session_id)
       VALUES (?, ?, 'w', 'working', ?, ?, ?)`
    )
    .run(id, address, lastAt, lastAt, parent)
}
function person(c: PulseCore, id: string, name: string) {
  c.db
    .prepare('INSERT INTO people (id, name, created_at, updated_at) VALUES (?, ?, 1, 1)')
    .run(id, name)
}
function waiting(
  c: PulseCore,
  id: string,
  fields: {
    session?: string | null
    person?: string
    status?: string
    sent?: string
    decision?: string
  }
) {
  c.db
    .prepare(
      `INSERT INTO waitings (id, direction, person_id, title, source, status, created_at, agent_session_id,
       sent_text, sent_at, decision_id) VALUES (?, 'on-them', ?, ?, 'agent', ?, ?, ?, ?, ?, ?)`
    )
    .run(
      id,
      fields.person ?? null,
      `Waiting ${id}`,
      fields.status ?? 'open',
      NOW - 10,
      fields.session ?? null,
      fields.sent ?? null,
      fields.sent ? NOW - 5 : null,
      fields.decision ?? null
    )
}
function outMessage(
  c: PulseCore,
  conversation: string,
  sessionId: string | null,
  textValue: string,
  author = 'Ann Owner'
) {
  c.db
    .prepare(
      `INSERT OR IGNORE INTO conversations (id, key, title, created_at, last_at, session_id)
       VALUES (?, ?, ?, 1, 1, ?)`
    )
    .run(conversation, `k-${conversation}`, `Thread ${conversation}`, sessionId)
  c.db
    .prepare(
      `INSERT INTO conversation_messages (conversation_id, ts, direction, author, text, link, reader, at)
       VALUES (?, ?, 'out', ?, ?, ?, 'sent', ?)`
    )
    .run(
      conversation,
      `${NOW}-${textValue.length}`,
      author,
      textValue,
      `https://x/${conversation}`,
      NOW - 3
    )
}

function plan(lines: { go?: string; lead?: string; rows?: string[]; extra?: string } = {}): string {
  return [
    '# LEAD · Acme rollout',
    `Lead chat: ${lines.lead ?? `chat/lead-acme (${LEAD.slice(0, 8)})`} · started 2026-12-10 · Ann's go: «${lines.go ?? 'ship the acme rollout this week'}» (note)`,
    '',
    '| # | Task | Project | Chat | Status / waiting for | Budget $ | Check |',
    '|---|---|---|---|---|---|---|',
    ...(lines.rows ?? [
      `| T1 | Scout | acme | chat/w-t1 (${WORKER.slice(0, 8)}) | DONE | 5 | x |`,
      '| T2 | Build | acme | ? | идёт | 5 | x |'
    ]),
    '',
    '## Decisions',
    '- 10.12 Ann «a»: keep the old tables',
    '- 10.12 Lead: base branch custom',
    '',
    lines.extra ?? ''
  ].join('\n')
}
const file = (text: string, key = '2026-12-10-acme', mtime = NOW): HqWorkPlanFile => ({
  key,
  path: `/runs/${key}.md`,
  text,
  mtime
})

describe('parseHqWorkPlan', () => {
  it('reads the title, the Lead line, the go quote, the rows and the Decisions', () => {
    const parsed = parseHqWorkPlan('k', plan())
    expect(parsed).toMatchObject({
      title: 'Acme rollout',
      leadAddress: 'chat/lead-acme',
      leadSessionRef: 'aaaaaaaa',
      leadPaused: false,
      goQuote: 'ship the acme rollout this week',
      closed: false,
      decisions: ['10.12 Ann «a»: keep the old tables', '10.12 Lead: base branch custom']
    })
    expect(parsed?.rows.map((row) => row.id)).toEqual(['T1', 'T2'])
  })

  it('is null for a file without a Lead line, and sees a paused Lead and a closed plan', () => {
    expect(parseHqWorkPlan('k', '# Notes\nno lead here')).toBeNull()
    const paused = parseHqWorkPlan('k', plan({ lead: 'нет', extra: 'Статус: ЗАКРЫТ 01.12' }))
    expect(paused).toMatchObject({ leadPaused: true, leadAddress: null, closed: true })
  })

  it('reads bullets under a Russian Decisions heading and ignores a future «close the plan»', () => {
    const text =
      'Lead chat: chat/lead-acme\n\n## \u0420\u0435\u0448\u0435\u043d\u0438\u044f\n- Ann: ok\n\n\u041f\u043b\u0430\u043d \u0437\u0430\u043a\u0440\u044b\u0442\u044c \u043f\u043e\u0441\u043b\u0435 T2\n'
    const parsed = parseHqWorkPlan('k', text)
    expect(parsed?.decisions).toEqual(['Ann: ok'])
    expect(parsed?.closed).toBe(false)
  })

  it('takes session ids and addresses from a Chat cell', () => {
    expect(hqChatRefs(`orca-custom/w-t2 (${WORKER})`)).toEqual({
      sessionRefs: [WORKER],
      addresses: ['orca-custom/w-t2']
    })
    expect(hqChatRefs('? (eb74bfbc)')).toEqual({ sessionRefs: ['eb74bfbc'], addresses: [] })
  })
})

describe('syncWorks · Gmail', () => {
  it('keeps letter text, subject and links of Gmail threads out of the stored card', () => {
    const c = core()
    session(c, LEAD, 'chat/lead-acme')
    session(c, WORKER, 'chat/w-t1')
    outMessage(c, 'conv-mail', WORKER, 'Secret letter body')
    c.db
      .prepare(
        "UPDATE conversations SET key = 'gmail:t1', title = 'Secret subject' WHERE id = 'conv-mail'"
      )
      .run()
    waiting(c, 'w-mail', { session: WORKER, sent: 'Secret reply text' })
    c.db
      .prepare(
        "UPDATE waitings SET source_ref = 'slack:gmail:m1', title = 'Secret subject' WHERE id = 'w-mail'"
      )
      .run()

    syncWorks(c, [file(plan())])

    const stored = String(c.db.prepare('SELECT card FROM works').get()?.card)
    expect(stored).not.toMatch(/Secret|x\/conv-mail/)
    expect(JSON.parse(stored).waitingOn[0]).toMatchObject({
      waitingId: 'w-mail',
      title: 'Mail thread'
    })
  })
})

describe('syncWorks · Gmail purge', () => {
  it('keeps the text of a forgotten Gmail thread and its link out of the card', () => {
    const c = core()
    session(c, LEAD, 'chat/lead-acme')
    session(c, WORKER, 'chat/w-t1')
    outMessage(c, 'conv-mail', WORKER, 'Quoted letter wording here')
    c.db
      .prepare(
        "UPDATE conversations SET key = 'gmail:t1', title = 'Secret subject' WHERE id = 'conv-mail'"
      )
      .run()
    waiting(c, 'w-mail', { session: WORKER, sent: 'Secret reply text' })
    c.db.prepare("UPDATE waitings SET conversation_id = 'conv-mail' WHERE id = 'w-mail'").run()

    forgetLedgerMail(c)
    syncWorks(c, [file(plan({ go: 'Quoted letter wording here' }))])

    const stored = String(c.db.prepare('SELECT card FROM works').get()?.card)
    expect(stored).not.toMatch(/Secret/)
    expect(JSON.parse(stored).goal.source).toBe('lead')
  })
})

describe('syncWorks', () => {
  it('builds the card from the plan, the waitings and the ledger, and writes only works', () => {
    const c = core()
    session(c, LEAD, 'chat/lead-acme')
    session(c, WORKER, 'chat/w-t1')
    c.db
      .prepare(
        "INSERT INTO chat_links (session_id, parent_session_id, via, at) VALUES ('helper', ?, 'launch', 1)"
      )
      .run(WORKER)
    person(c, 'p-bob', 'Bob')
    c.db
      .prepare(
        "INSERT INTO decisions (id, kind, title, outcome, source, decided_at) VALUES ('d1', 'approval', 'Ask Bob', 'approved', 'hq', 7)"
      )
      .run()
    waiting(c, 'w-open', {
      session: WORKER,
      person: 'p-bob',
      sent: 'Bob, can you merge?',
      decision: 'd1'
    })
    waiting(c, 'w-stray', { session: 'other-chat' })
    waiting(c, 'w-none', {})
    outMessage(c, 'conv-1', 'helper', 'Status for the team')
    outMessage(c, 'conv-2', null, 'I said: ship the acme rollout this week, please')
    const before = c.db.prepare('SELECT COUNT(*) AS n FROM waitings').get()

    const result = syncWorks(c, [file(plan())], {
      ownerAuthors: ['Ann Owner'],
      ownerWords: ['Ann']
    })

    expect(result.written).toBe(1)
    expect(result.withoutWork.map((item) => item.waitingId)).toEqual(['w-stray', 'w-none'])
    const row = c.db.prepare('SELECT * FROM works').get()
    expect(row).toMatchObject({ key: '2026-12-10-acme', goal_source: 'owner', state: 'waiting' })
    const card = JSON.parse(String(row?.card))
    expect(card.chats).toEqual([LEAD, WORKER, 'helper'].sort())
    expect(card.goal).toEqual({
      text: 'ship the acme rollout this week',
      source: 'owner',
      link: 'https://x/conv-2'
    })
    expect(card.stateWhy).toBe('ждём: Bob')
    expect(card.waitingOn).toEqual([
      { waitingId: 'w-open', person: 'Bob', title: 'Waiting w-open', since: NOW - 10 }
    ])
    expect(card.saidTo.map((said: { to: string }) => said.to)).toEqual(['Bob', 'Thread conv-1'])
    expect(card.ownerDid).toEqual([
      { what: '10.12 Ann «a»: keep the old tables', at: null },
      { what: 'approved: Ask Bob', at: 7 }
    ])
    expect(card.rows).toEqual([
      { id: 'T1', status: 'DONE', done: true },
      { id: 'T2', status: 'идёт', done: false }
    ])
    expect(c.db.prepare('SELECT COUNT(*) AS n FROM waitings').get()).toEqual(before)
  })

  it('marks a go quote not found in the owner messages as the Lead retelling', () => {
    const c = core()
    outMessage(c, 'conv-1', null, 'ship the acme rollout this week', 'Someone Else')
    syncWorks(c, [file(plan())], { ownerAuthors: ['Ann Owner'] })
    expect(c.db.prepare('SELECT goal_text, goal_source FROM works').get()).toEqual({
      goal_text: 'ship the acme rollout this week',
      goal_source: 'lead'
    })
    // A short quote proves nothing even when some message contains it.
    outMessage(c, 'conv-2', null, 'ok 1 а', 'Ann Owner')
    syncWorks(c, [file(plan({ go: '1 а' }))], { ownerAuthors: ['Ann Owner'] })
    expect(c.db.prepare('SELECT goal_source FROM works').get()).toEqual({ goal_source: 'lead' })
  })

  it('finds a go quote the owner says after a sync that missed it, and keeps the found link', () => {
    const c = core()
    outMessage(c, 'conv-1', null, 'something else entirely here', 'Ann Owner')
    syncWorks(c, [file(plan())], { ownerAuthors: ['Ann Owner'] })
    expect(c.db.prepare('SELECT goal_source FROM works').get()).toEqual({ goal_source: 'lead' })
    outMessage(c, 'conv-2', null, 'ok, ship the acme rollout this week', 'Ann Owner')
    syncWorks(c, [file(plan())], { ownerAuthors: ['Ann Owner'] })
    expect(c.db.prepare('SELECT goal_source FROM works').get()).toEqual({ goal_source: 'owner' })
    expect(findOwnerQuote(c, 'ship the acme rollout this week', ['Ann Owner'], 'gmail%')).toEqual({
      link: 'https://x/conv-2'
    })
    // A found link is kept for the window; the whole re-read after it sees the message is gone.
    c.db.prepare('DELETE FROM conversation_messages').run()
    expect(findOwnerQuote(c, 'ship the acme rollout this week', ['Ann Owner'], 'gmail%')).toEqual({
      link: 'https://x/conv-2'
    })
    expect(
      findOwnerQuote(
        c,
        'ship the acme rollout this week',
        ['Ann Owner'],
        'gmail%',
        Date.now() + GOAL_FIND_FULL_MS
      )
    ).toBeNull()
  })

  it('follows a Lead handover and a handoff into the chats', () => {
    const c = core()
    session(c, LEAD, 'chat/lead-acme')
    session(c, 'lead-2', 'chat/lead-acme-2')
    session(c, 'lead-2b', 'chat/lead-acme-2', NOW, 'lead-2')
    c.db
      .prepare(
        "INSERT INTO lead_handovers (from_lead, to_lead, to_session_id, at) VALUES ('chat/lead-acme', 'chat/lead-acme-2', 'lead-2', 1)"
      )
      .run()
    waiting(c, 'w-late', { session: 'lead-2b' })
    syncWorks(c, [file(plan({ rows: ['| T1 | Build | acme | — | идёт | 5 | x |'] }))])
    const card = JSON.parse(String(c.db.prepare('SELECT card FROM works').get()?.card))
    expect(card.chats).toEqual([LEAD, 'lead-2', 'lead-2b'].sort())
    expect(card.waitingOn.map((item: { waitingId: string }) => item.waitingId)).toEqual(['w-late'])
  })

  it('is done when every row is done, the plan is closed or nothing moved for a week', () => {
    const c = core()
    const allDone = plan({ rows: ['| T1 | Build | acme | — | DONE | 5 | x |'] })
    const closed = plan({ extra: 'Статус: ЗАКРЫТ 01.12' })
    syncWorks(c, [
      file(allDone, 'a'),
      file(closed, 'b'),
      file(plan(), 'c', NOW - 8 * DAY),
      file(plan(), 'd'),
      file(plan({ lead: 'нет' }), 'e')
    ])
    const states = c.db.prepare('SELECT key, state, state_why FROM works ORDER BY key').all()
    expect(states).toEqual([
      { key: 'a', state: 'done', state_why: 'все строки DONE' },
      { key: 'b', state: 'done', state_why: 'план закрыт' },
      { key: 'c', state: 'done', state_why: '7 дней без движения' },
      { key: 'd', state: 'going', state_why: 'строки в работе' },
      { key: 'e', state: 'waiting', state_why: 'у плана нет лида' }
    ])
  })

  it('rewrites a card only when it changed and keeps its created_at', () => {
    let now = NOW
    const c = new PulseCore(':memory:', { now: () => now, newId: () => 'x' })
    open.push(c)
    expect(syncWorks(c, [file(plan())]).written).toBe(1)
    now += 1000
    expect(syncWorks(c, [file(plan())])).toMatchObject({ written: 0, unchanged: 1 })
    expect(syncWorks(c, [file(plan({ go: 'a different goal for acme' }))]).written).toBe(1)
    expect(c.db.prepare('SELECT created_at, updated_at FROM works').get()).toEqual({
      created_at: NOW,
      updated_at: NOW + 1000
    })
  })

  it('reads only the top-level Lead plans of a runs folder', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'works-'))
    dirs.push(dir)
    writeFileSync(join(dir, '2026-12-10-acme.md'), plan())
    writeFileSync(join(dir, 'notes.md'), '# Notes\n')
    writeFileSync(join(dir, 'notes.txt'), 'x')
    const c = core()
    const files = await readHqWorkPlans(dir)
    expect(files.map((f) => f.key).sort()).toEqual(['2026-12-10-acme', 'notes'])
    expect(syncWorks(c, files).written).toBe(1)
  })
})

describe('works · gone plans (HX T2f)', () => {
  function setup() {
    const dir = mkdtempSync(join(tmpdir(), 'works-gone-'))
    dirs.push(dir)
    let now = NOW
    const db = new PulseDb(':memory:', { now: () => now, newId: () => 'x' })
    return {
      dir,
      db,
      tick: () => (now += 1000),
      keys: () =>
        db.works
          .list()
          .map((card) => card.key)
          .sort(),
      rows: () =>
        // Why the cast: the raw rows sit behind PulseDb's private core.
        (db as unknown as { core: PulseCore }).core.db
          .prepare('SELECT key, gone_at FROM works ORDER BY key')
          .all()
    }
  }

  it('marks a removed or renamed plan gone, keeps its row, and leaves it out of list and get', async () => {
    const { dir, db, tick, keys, rows } = setup()
    writeFileSync(join(dir, 'a.md'), plan())
    writeFileSync(join(dir, 'b.md'), plan())
    await db.works.syncFromRuns(dir)
    expect(keys()).toEqual(['a', 'b'])
    tick()
    rmSync(join(dir, 'b.md'))
    renameSync(join(dir, 'a.md'), join(dir, 'c.md'))
    const result = await db.works.syncFromRuns(dir)
    expect(result.gone).toBe(2)
    expect(keys()).toEqual(['c'])
    expect(db.works.get('a')).toBeNull()
    expect(db.works.get('c')?.key).toBe('c')
    expect(rows()).toEqual([
      { key: 'a', gone_at: NOW + 1000 },
      { key: 'b', gone_at: NOW + 1000 },
      { key: 'c', gone_at: null }
    ])
    expect(db.works.listGone().map((work) => work.card.key)).toEqual(['a', 'b'])
    expect((await db.works.syncFromRuns(dir)).gone).toBe(0)
    db.close()
  })

  it('marks a file that is no Lead plan any more, and brings the card back with its plan', async () => {
    const { dir, db, keys } = setup()
    writeFileSync(join(dir, 'a.md'), plan())
    await db.works.syncFromRuns(dir)
    writeFileSync(join(dir, 'a.md'), '# Notes\nno lead here')
    expect((await db.works.syncFromRuns(dir)).gone).toBe(1)
    expect(keys()).toEqual([])
    writeFileSync(join(dir, 'a.md'), plan())
    await db.works.syncFromRuns(dir)
    expect(keys()).toEqual(['a'])
    expect(db.works.listGone()).toEqual([])
    db.close()
  })

  it('keeps the row of a plan that exists but was not read in this pass', async () => {
    const c = core()
    const dir = mkdtempSync(join(tmpdir(), 'works-unread-'))
    dirs.push(dir)
    const path = join(dir, 'a.md')
    writeFileSync(path, plan())
    const files = await readHqWorkPlans(dir)
    syncWorks(c, files)
    // An unreadable plan is simply missing from `files`; the file itself is still there.
    expect(await retireGoneWorks(c, dir, [], [])).toBe(0)
    rmSync(path)
    expect(await retireGoneWorks(c, dir, [], [])).toBe(1)
  })

  it('adds gone_at to a works table made before it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'works-old-'))
    dirs.push(dir)
    const path = join(dir, 'pulse.db')
    const old = new Database(path)
    old.exec(
      'CREATE TABLE works (key TEXT PRIMARY KEY, title TEXT NOT NULL, plan_path TEXT NOT NULL, ' +
        'goal_text TEXT NOT NULL, goal_source TEXT NOT NULL, state TEXT NOT NULL, ' +
        'state_why TEXT NOT NULL, card TEXT NOT NULL, created_at INTEGER NOT NULL, ' +
        'updated_at INTEGER NOT NULL)'
    )
    old.close()
    const c = new PulseCore(path, { now: () => NOW })
    open.push(c)
    const columns = c.db
      .prepare('PRAGMA table_info(works)')
      .all()
      .map((row) => row.name)
    expect(columns).toContain('gone_at')
  })
})
