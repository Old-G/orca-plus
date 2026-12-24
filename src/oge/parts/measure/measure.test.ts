import {
  appendFileSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { OgeVerifyContext } from '../../kernel/part'
import { OgeStore } from '../../store/oge-store'
import { talksPart } from '../talks/part'
import { worksPart } from '../works/part'
import { MINUTE, WorksFixture } from '../works/works-fixture'
import { verifyDays } from './verify-days'
import { verifyExternal } from './verify-external'

const DM = 'D0ACME0001'
const HEAD = 'key\ttime\twork\ttopic\tright_chat\tlabel\trepeat_of\ttheme'
const RUNS = '2026-12-24-og-backend'

let dir: string
let day: WorksFixture
let store: OgeStore

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'oge-measure-'))
  day = new WorksFixture(join(dir, 'day.db'))
  day.db
    .exec(`CREATE TABLE IF NOT EXISTS inbox (id TEXT PRIMARY KEY, kind TEXT, ref_id TEXT, dedupe_key TEXT,
  created_at INTEGER, done_at INTEGER);
ALTER TABLE inbox ADD COLUMN done_action TEXT;
ALTER TABLE chat_events ADD COLUMN detail TEXT; ALTER TABLE chat_events ADD COLUMN ref TEXT;
ALTER TABLE waitings ADD COLUMN sent_ts TEXT; ALTER TABLE waitings ADD COLUMN reply_ts TEXT;
ALTER TABLE waitings ADD COLUMN reply_author_id TEXT; ALTER TABLE waitings ADD COLUMN replied_at INTEGER;
CREATE TABLE events (at INTEGER, kind TEXT, entity TEXT, entity_id TEXT);
CREATE TABLE slack_ai_marks (channel TEXT, ts TEXT, chat TEXT, via TEXT, at INTEGER, off_at INTEGER, done_at INTEGER);
CREATE TABLE router_log (key TEXT PRIMARY KEY, at INTEGER, target TEXT, auto INTEGER, chosen TEXT, outcome TEXT,
  reason TEXT);`)
  store = new OgeStore(join(dir, 'oge.db'), [worksPart, talksPart])
  mkdirSync(join(dir, RUNS))
  for (const name of ['2026-12-24', '2026-12-24-day']) {
    mkdirSync(join(dir, name))
  }
})
afterEach(() => {
  store.close()
  day.db.close()
  rmSync(dir, { recursive: true, force: true })
})

const ts = (minute: number): string => `${Math.floor(day.start / 1000) + minute * 60}.000100`

function card(minute: number, text: string, more: object = {}): void {
  const at = day.start + minute * MINUTE
  const body = { channel: DM, ts: ts(minute), threadTs: null, author: 'Ann', authorSlackId: 'UANN' }
  day.db
    .prepare('INSERT INTO inbox (id, kind, ref_id, dedupe_key, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(`c${minute}`, 'hq-intake', JSON.stringify({ ...body, at, text, ...more }), ts(minute), at)
}

const freeze = (name: string): void => {
  for (const db of [day.db, store.db]) {
    db.exec('PRAGMA journal_mode = DELETE')
  }
  copyFileSync(join(dir, 'day.db'), join(dir, name, 'pulse.db'))
  copyFileSync(join(dir, 'oge.db'), join(dir, name, 'oge.db'))
}

type Label = [minute: number, work: string, label: string, repeats: string, theme: string]

function label(rows: readonly Label[]): void {
  const lines = rows.map(([minute, work, name, repeats, theme]) =>
    [`hq-intake:${DM}:${ts(minute)}`, '2026-12-24', work, 'x', 'none', name, repeats, theme].join(
      '\t'
    )
  )
  writeFileSync(join(dir, RUNS, 'live-2412.tsv'), [HEAD, ...lines].join('\n'))
}

const verify = (...args: string[]): Promise<string[]> => {
  const context: OgeVerifyContext = {
    tx: store.as('test'),
    pulseDb: join(dir, 'live.db'),
    runsDir: dir,
    args,
    frozenDir: join(dir, '2026-12-24')
  }
  return verifyDays(context)
}
/** Without the count of cards: these days stand near the present moment, and may be one or two. */
const measure = async (...args: string[]): Promise<string[]> =>
  (await verify(...args)).filter((line) => !line.startsWith('CARDS '))

test('a request under another heading counts as lost', async () => {
  card(0, 'please send the export for Acme')
  card(1, 'the file is in the folder')
  card(2, 'can you check the invoice?')
  card(3, 'it is the one from May')
  card(4, 'the shelf in the hall')
  freeze('2026-12-24-day')
  label([
    [0, 'yes', 'REQUEST', '-', 'export'],
    [1, 'no', 'BURST_DUP', '1', 'export'],
    [2, 'yes', 'REQUEST', '-', 'invoice'],
    [3, 'no', 'BURST_DUP', '3', 'invoice'],
    [4, 'yes', 'REQUEST', '-', 'export']
  ])
  const [line, rows] = await measure('live', 'json')
  // #3 lies under the export, #5 is of its theme but was not taken for a request; #4 is only misplaced.
  expect(line).toBe(
    'DAY set=live rows=5 lost=2 mixed=1 folded=1/2 quiet=0/0 found=0/0 false=0 chats=0/0'
  )
  expect(JSON.parse(rows!)).toEqual({
    set: 'live',
    lost: [
      { n: '2026-12-24#3', key: `${DM}:${ts(2)}`, why: 'heading' },
      { n: '2026-12-24#5', key: `${DM}:${ts(4)}`, why: 'unmarked' }
    ],
    mixed: [{ n: '2026-12-24#4', key: `${DM}:${ts(3)}` }],
    false: [],
    unread: []
  })
})

test('a label speaks for the unlabelled rest of its card, and a comment of GitLab too', async () => {
  const parts = [
    { ts: ts(0), at: day.start, length: 2 },
    { ts: ts(1), at: day.start + MINUTE, length: 30 }
  ]
  card(0, 'Hi\ncan you check the May invoice?', { dmParts: parts })
  label([[0, 'yes', 'REQUEST', '-', 'invoice']])
  const review = 'please fix the title'
  const mr = 'https://gitlab.com/acme/shop/-/merge_requests/7'
  const note = (id: number) => ({ channel: 'gitlab', ts: `note:${id}`, permalink: mr })
  card(2, review, note(1))
  card(3, review, note(2))
  day.db.exec(
    "UPDATE inbox SET dedupe_key = 'hq-intake:gitlab:' || (ref_id ->> '$.ts') WHERE id <> 'c0'"
  )
  freeze('2026-12-24-day')
  const row = (key: string, name: string, repeats: string): string =>
    `\nhq-intake:${key}\t2026-12-24\tyes\tx\tnone\t${name}\t${repeats}\treview`
  appendFileSync(
    join(dir, RUNS, 'live-2412.tsv'),
    row('gitlab:note:1', 'REQUEST', '-') +
      row('gitlab:note:2', 'BURST_DUP', '2') +
      row('gmail:msg-1', 'REQUEST', '-')
  )
  expect(await measure('live')).toEqual([
    'DAY set=live rows=4 lost=1 mixed=0 folded=1/1 quiet=0/0 found=0/0 false=0 chats=0/0',
    'OUTSIDE set=live rows=1 lost=1: OGE does not read there'
  ])
})

test('each label answers for its own words on a card of several', async () => {
  const said = [
    'thanks!',
    'Separately, can you check the invoice?',
    'Hi',
    'Separately, send the export'
  ]
  for (const [first, minute] of [
    [0, 0],
    [2, 30]
  ] as const) {
    const texts = said.slice(first, first + 2)
    const dmParts = texts.map((text, i) => ({
      ts: ts(minute + i),
      at: day.start + (minute + i) * MINUTE,
      length: text.length
    }))
    card(minute, texts.join('\n'), { dmParts })
  }
  freeze('2026-12-24-day')
  // The first card has a label for each part; on the second one label holds a greeting and an ask of another talk.
  label([
    [0, 'no', 'NOISE', '-', 'thanks'],
    [1, 'yes', 'REQUEST', '-', 'invoice'],
    [30, 'yes', 'REQUEST', '-', 'export']
  ])
  expect(await measure('live')).toEqual([
    'DAY set=live rows=3 lost=0 mixed=0 folded=0/0 quiet=1/1 found=0/0 false=0 chats=0/0'
  ])
})

test('a request is judged by the talk its ask went to, not by its greeting', async () => {
  const greeted = (minute: number, ask: string): void => {
    const dmParts = ['Hi', ask].map((text, i) => ({
      ts: ts(minute + i),
      at: day.start + (minute + i) * MINUTE,
      length: text.length
    }))
    card(minute, `Hi\n${ask}`, { dmParts })
  }
  card(0, 'please send the export, DEV-10001')
  greeted(1, 'Separately, can you check the invoice?')
  card(30, 'please send the export, DEV-10002')
  card(31, 'please check the invoice, DEV-10003')
  greeted(32, 'can you check DEV-10002 for the invoice?')
  freeze('2026-12-24-day')
  label([
    [0, 'yes', 'REQUEST', '-', 'export'],
    [1, 'yes', 'REQUEST', '-', 'invoice'],
    [30, 'yes', 'REQUEST', '-', 'export'],
    [31, 'yes', 'REQUEST', '-', 'invoice'],
    [32, 'yes', 'REQUEST', '-', 'invoice']
  ])
  const [, rows] = await measure('live', 'json')
  // #2 greets under the export and asks on a talk of its own; #5 greets under its theme and asks under another.
  expect(JSON.parse(rows!).lost).toEqual([
    { n: '2026-12-24#5', key: `${DM}:${ts(32)}`, why: 'heading' }
  ])
})

test('a labelled live day reads its own frozen copy', async () => {
  freeze('2026-12-24')
  card(0, 'please send the export for Acme')
  freeze('2026-12-24-day')
  label([[0, 'yes', 'REQUEST', '-', 'export']])
  expect(await measure('live')).toEqual([
    'DAY set=live rows=1 lost=0 mixed=0 folded=0/0 quiet=0/0 found=0/0 false=0 chats=0/0'
  ])
  rmSync(join(dir, '2026-12-24-day'), { recursive: true })
  await expect(measure('live')).rejects.toThrow('no frozen copy')
})

test('a day nobody has labelled yet is named and not counted', async () => {
  expect(await measure('fresh')).toEqual([
    `DAY set=fresh not labelled yet: no ${join(RUNS, 'fresh-1617.tsv')}`
  ])
})

test('the cards of the services are asked about as they came, with nothing later in sight', async () => {
  const start = Date.UTC(2026, 11, 20)
  day.chat('late', { at: start })
  const mr = (iid: number): string => `https://gitlab.com/acme/shop/-/merge_requests/${iid}`
  const comes = (id: string, minute: number, done: number, channel: string, link: string): void => {
    const at = start + minute * MINUTE
    const body = { channel, ts: `note:${id}`, author: 'Ann', at, text: 'ok', permalink: link }
    day.db
      .prepare('INSERT INTO inbox VALUES (?, ?, ?, ?, ?, ?, NULL)')
      .run(
        id,
        'hq-intake',
        JSON.stringify({ ...body, sent: { chat: 'late' } }),
        id,
        at,
        start + done * MINUTE
      )
  }
  comes('a', 1, 9, 'gitlab', `${mr(7)}#note_1`)
  comes('b', 2, 3, 'gitlab', `${mr(7)}#note_2`)
  comes('c', 10, 11, 'gitlab', mr(7))
  comes('d', 12, 13, 'gitlab', mr(8))
  comes('e', 12, 13, 'clickup', 'https://app.clickup.com/t/86abc1')
  day.report('late', `opened ${mr(7)}`, start + 5 * MINUTE)
  day.report('late', `opened ${mr(8)}`, start + 20 * MINUTE)
  freeze('2026-12-24-day')
  const context = { tx: store.as('test'), pulseDb: join(dir, 'live.db'), runsDir: dir, args: [] }
  expect(await verifyExternal({ ...context, frozenDir: join(dir, '2026-12-24') })).toEqual([
    'L7 cards=5 read=5 unread=0 mixed=0 hidden=0',
    'L7 joined gitlab=1/1 clickup=0/0',
    'L7 address clickup=0/1 gitlab=1/4 future=0 right=1/1'
  ])
})

test('the cards line counts every dm card of the day', async () => {
  const noon = new Date(2026, 11, 24, 12).getTime()
  const slackTs = (minute: number): string => `${noon / 1000 + minute * 60}.000100`
  /** Ann writes at `said`, the card comes up at `made`; `done` is the press, `column` what the row says. */
  const comes = (
    id: string,
    [said, made, done, column = done]: [number, number, number | null, (number | null)?],
    text: string,
    more: object = {}
  ): void => {
    const body = { channel: DM, ts: slackTs(said), threadTs: null, authorSlackId: 'UANN', text }
    const time = (minute: number | null) => (minute === null ? null : noon + minute * MINUTE)
    day.db
      .prepare('INSERT INTO inbox VALUES (?, ?, ?, ?, ?, ?, NULL)')
      .run(
        id,
        'hq-intake',
        JSON.stringify({ ...body, at: time(said), ...more }),
        `hq-intake:${DM}:${body.ts}`,
        time(made),
        time(column)
      )
    if (done !== null) {
      day.db.prepare("INSERT INTO events VALUES (?, 'inbox.done', 'inbox', ?)").run(time(done), id)
    }
  }
  // The one label is on a message of another week, marked again today.
  comes('labelled', [-9 * 24 * 60, 100, 101], 'please send the export')
  comes('first', [0, 0, 5, 5000], 'the plan for May')
  comes('same talk', [2, 2, 30], 'the file is in the folder')
  // It joins by the time it was written, not by the time it came up.
  comes('late', [4, 60, 61], 'it is the one from May')
  // The column says the card is still open when the next one comes; the event knows it is not.
  comes('greeting', [200, 200, 201, 5000], 'hello')
  comes('after done', [203, 203, 204], 'any news?')
  comes('a channel', [1, 1, null], 'the plan', { channel: 'C0ACME0001' })
  comes('next day', [24 * 60, 24 * 60, null], 'good day')
  freeze('2026-12-24-day')
  writeFileSync(
    join(dir, RUNS, 'live-2412.tsv'),
    `${HEAD}\nhq-intake:${DM}:${slackTs(-9 * 24 * 60)}\t2026-12-24\tyes\tx\tnone\tREQUEST\t-\texport`
  )
  expect(await verify('live')).toEqual([
    'DAY set=live rows=1 lost=0 mixed=0 folded=0/0 quiet=0/0 found=0/0 false=0 chats=0/0',
    'CARDS set=live dm=6 days=1 now=6.0 perDay=4.0 perDayByCard=5.0'
  ])
})
