import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import {
  archiveMessages,
  archiveReplies,
  type Observation
} from '../../scripts/hq-router-dm-archive'
import { playDm } from '../../scripts/hq-router-dm-playback'
import { compareSnapshots, measuredDay, measureChoices } from '../../scripts/hq-router-measure'
import { replayWindow } from '../../scripts/hq-router-replay-window'
import { observeRouter } from '../../src/main/hq-today/hq-router-observe'
import { routeHqIntake } from '../../src/main/hq-today/hq-router'

const window = replayWindow('2026-01-05', 'Europe/Minsk', '2026-01-05T00:05:00+03:00')
const at = window.from + 10_000
const ts = (ms: number) => (ms / 1000).toFixed(6)
const event = `slack:DACME:${ts(at)}`
const incoming = (ms: number, text: string): Observation => ({
  seen: ms,
  knownThread: true,
  closure: null,
  draft: {
    channel: 'DACME',
    at: ms,
    ts: ts(ms),
    threadTs: null,
    text,
    author: 'Ann',
    authorSlackId: 'UANN',
    venue: 'dm',
    directRequest: true,
    via: 'mention',
    permalink: null,
    files: [],
    links: []
  }
})

it('uses first-seen time and isolates unidentified threads and timestamp-only replies', async () => {
  const row = (ms: number, clock: string, body: string) =>
    `2026-01-05 00:00:${clock}\t2026-01-05\tDACME\tdm\tAnn\tY\t${body}\thq-intake:DACME:${ts(ms)}`
  const { messages, duplicate } = archiveMessages(
    [
      'created\tday\tsrc\tvenue\tauthor\tthread\ttext80\tdedupe',
      row(at, '30', 'later edit'),
      row(at + 2000, '16', 'in the build'),
      row(at, '15', 'please check')
    ].join('\n'),
    window
  )
  expect(duplicate).toBe(1)
  expect(messages[0].draft.text).toBe('please check')
  const owners = archiveReplies(`DACME\t${ts(at + 9000)}\nDACME\t${ts(window.to)}`, window)
  expect(await playDm(messages, owners, window)).toMatchObject({
    incoming: 2,
    knownThread: 0,
    unverifiedOwnerReplies: 1,
    firstCards: 2,
    archivedSentVisible: null
  })
})

it('cannot retire a request before an observed, attributable reply or count a poll twice', async () => {
  const head = incoming(at, 'Check DEV-100')
  const more = incoming(at + 1_000, 'here is the attachment')
  const future = incoming(window.to, 'Check DEV-200')
  const reply = {
    channel: 'DACME',
    at: at + 5_000,
    seen: at + 35_000,
    root: ts(at),
    text: 'I checked DEV-100'
  }
  const input = [future, more, head, more]
  const before = await playDm(input, [reply], { ...window, to: reply.seen })
  expect(before).toMatchObject({
    incoming: 2,
    mergedMessages: 1,
    firstCards: 1,
    lastCards: 1,
    visibleMessages: 2
  })
  const after = await playDm(input, [reply], window, 10_000)
  expect(after).toMatchObject({
    incoming: 2,
    firstCards: 1,
    lastCards: 0,
    disappeared: 1,
    visibleMessages: 2
  })
  expect(await playDm(input, [{ ...reply, text: '' }], window)).toMatchObject({ lastCards: 1 })
})

it('keeps the five fragments together across polling and splits the next request', async () => {
  const lines = ['Can', 'you', 'check', 'the', 'release?', 'Another question: when is the review?']
  const input = lines.map((message, i) => incoming(at + i * 2000, message))
  const a = await playDm(input, [], window)
  const b = await playDm(input.toReversed(), [], window, 30_000)
  for (const result of [a, b]) {
    expect(result).toMatchObject({
      incoming: 6,
      firstCards: 2,
      visibleMessages: 6,
      simultaneouslyDuplicated: 0
    })
  }
})

function fixture() {
  const db = new DatabaseSync(':memory:')
  db.exec(`CREATE TABLE router_log (key TEXT, at INTEGER, how TEXT, target TEXT, top TEXT,
    auto INTEGER, chosen TEXT, chosen_at INTEGER, outcome TEXT, outcome_at INTEGER,
    reason TEXT, target_task TEXT, chosen_task TEXT);
    CREATE TABLE chat_events(id INTEGER PRIMARY KEY, session_id TEXT, kind TEXT, at INTEGER, ref TEXT, detail TEXT);
    CREATE TABLE slack_ai_marks(channel TEXT, ts TEXT, chat TEXT, via TEXT, at INTEGER, off_at INTEGER);`)
  db.prepare(`INSERT INTO router_log VALUES (?,?, 'model', 'chat-b','["chat-b"]',
    0,'chat-b',?,'sent',?,NULL,'work','work')`).run(event, at, at + 2000, at + 2000)
  const offer = db.prepare("INSERT INTO chat_events(kind,at,ref,detail) VALUES ('route',?,?,?)")
  for (const [time, target] of [
    [at, 'chat-a'],
    [window.to, 'chat-b']
  ]) {
    offer.run(time, event, JSON.stringify({ how: 'model', target, top: [target], auto: false }))
  }
  const mark = db.prepare("INSERT INTO slack_ai_marks VALUES ('DACME',?,?,'owner',?,?)")
  mark.run(ts(at), 'chat-b', at + 2000, at + 3000)
  mark.run(ts(at), 'chat-a', at + 3000, null)
  return db
}

it('scores the proposal, first assignment and final owner reassignment separately', () => {
  const db = fixture()
  try {
    const before = measureChoices(measuredDay(db, { ...window, to: at + 2000 }).rows)
    expect(before).toMatchObject({
      ownerChoices: 0,
      proposed: { exactFirst: null },
      actual: { recorded: 0 }
    })
    const { rows } = measuredDay(db, window)
    expect(measureChoices(rows)).toMatchObject({
      partialTop: { ok: 0, total: 1 },
      proposed: {
        exactFirst: { ok: 0, total: 1 },
        exactFinal: { ok: 1, total: 1 },
        workFirst: null
      },
      actual: { exactFirst: { ok: 1, total: 1 }, ownerReassigned: 1 }
    })
    db.prepare('UPDATE router_log SET chosen_at=?').run(at - 1)
    expect(measureChoices(measuredDay(db, window).rows)).toMatchObject({
      ownerChoices: 0,
      stale: 1
    })
  } finally {
    db.close()
  }
})

it('does not reward missing model output, auto-acceptance or an absent history', () => {
  const db = fixture()
  try {
    db.exec(
      "DELETE FROM chat_events; DELETE FROM slack_ai_marks; UPDATE router_log SET how='fallback', target='new',auto=1,outcome='auto'"
    )
    const result = measureChoices(measuredDay(db, window).rows)
    expect(result).toMatchObject({
      unassigned: 1,
      ownerChoices: 0,
      proposed: { exactFirst: null },
      actual: { exactFirst: null }
    })
    expect(measureChoices([])).toMatchObject({ partialTop: null, proposed: { exactFinal: null } })
  } finally {
    db.close()
  }
})

it('records eligible candidates without content, answer injection or a second route', async () => {
  const dir = mkdtempSync(join(process.cwd(), '.router-test-'))
  const secret = 'a'.repeat(32)
  const env = { ORCA_HQ_ROUTER_SHADOW_DIR: dir, ORCA_HQ_ROUTER_SHADOW_KEY: secret }
  const db = fixture()
  try {
    expect(observeRouter({})).toBeUndefined()
    const observer = observeRouter(env)!
    const message = incoming(at, 'private Acme details').draft
    const suggestion = await routeHqIntake(message, {
      observe: observer,
      chats: () => [
        {
          sessionId: 'chat-a',
          title: 'Acme',
          role: 'lead',
          lastReport: 'private',
          lastActivityAt: at,
          taskRef: null,
          repoId: null,
          leadId: null,
          project: null,
          waitsOnAuthor: []
        }
      ],
      boundChat: () => null,
      crumb: () => null,
      history: () => [],
      waitsOn: () => new Map(),
      jev: null,
      fallback: async () => ({ ok: true, text: '{"target":1}' }),
      now: () => at
    })
    expect(suggestion.target).toBe('chat-a')
    await observer.record(event, at - 9 * 86_400_000, suggestion, suggestion)
    await observer.record(event, at, suggestion, suggestion)
    const folder = join(dir, 'router-observations')
    expect(readdirSync(folder)).toHaveLength(1)
    const raw = readFileSync(join(folder, readdirSync(folder)[0]), 'utf8')
    expect(raw).not.toMatch(/Acme|private|chat-a|chat-b|DACME|Ann|UANN/)
    const { rows } = measuredDay(db, window)
    expect(compareSnapshots(rows, raw + raw, secret, window)).toMatchObject({
      matched: 1,
      coverage: { ok: 0, total: 1 },
      shortlist: { ok: 0, total: 1 },
      proposedFirst: { ok: 0, total: 1 },
      proposedFinal: { ok: 1, total: 1 }
    })
    expect(compareSnapshots(rows, '', secret, window)).toMatchObject({
      coverage: null,
      proposedFirst: null
    })
    const stale = { ...JSON.parse(raw), at: at - 1 }
    expect(compareSnapshots(rows, JSON.stringify(stale), secret, window)).toMatchObject({
      matched: 0,
      invalid: 1
    })
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

it('recovers the first owner choice before and after a later rewrite of the log', () => {
  const db = fixture()
  try {
    db.exec('DELETE FROM slack_ai_marks')
    const choose = db.prepare(
      "INSERT INTO chat_events(kind,at,ref,session_id) VALUES ('owner_choice',?,?,?)"
    )
    choose.run(at - 5, event, 'stale')
    choose.run(at + 1000, event, 'chat-a')
    choose.run(at + 2000, event, 'chat-b')
    choose.run(window.to, event, 'future')
    const before = measuredDay(db, { ...window, to: at + 1000 })
    expect(before.rows[0].first).toBeNull()
    const middle = measuredDay(db, { ...window, to: at + 2000 })
    expect(middle.rows[0]).toMatchObject({
      first: 'chat-a',
      latest: 'chat-a',
      chosen: 'chat-a',
      chosenTask: null,
      reassigned: false
    })
    expect(middle.counters.agreed).toBe(1)
    expect(measuredDay(db, window).rows[0]).toMatchObject({
      first: 'chat-a',
      latest: 'chat-b',
      chosen: 'chat-b',
      chosenTask: null,
      reassigned: true
    })
  } finally {
    db.close()
  }
})

it('counts an accepted runner-up as agreement even after a later change of destination', () => {
  const db = fixture()
  try {
    db.exec(`DELETE FROM slack_ai_marks;
      CREATE TABLE router_sends(key TEXT, chat TEXT, at INTEGER, refused_at INTEGER)`)
    db.prepare('INSERT INTO router_sends VALUES (?,?,?,NULL)').run(event, 'runner-up', at + 500)
    db.prepare(
      "INSERT INTO chat_events(kind,at,ref,session_id,detail) VALUES ('owner_choice',?,?,?,?)"
    ).run(at + 1000, event, 'runner-up', JSON.stringify({ reason: 'ok' }))
    const atDecision = measuredDay(db, { ...window, to: at + 1500 })
    expect(atDecision.rows[0]).toMatchObject({
      chosen: 'runner-up',
      reason: 'ok',
      lastSend: 'runner-up'
    })
    expect(atDecision.counters).toMatchObject({ agreed: 1, changed: 0 })
  } finally {
    db.close()
  }
})
