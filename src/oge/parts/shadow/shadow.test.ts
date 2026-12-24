import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { feedPart } from '../../run/oge-pass'
import { OgeStore } from '../../store/oge-store'
import { OgeTx } from '../../store/oge-tx'
import { addressPart } from '../address/part'
import { keepAct, keepMessage } from '../choices/ledger'
import { choicesPart } from '../choices/part'
import { talksPart } from '../talks/part'
import { worksPart } from '../works/part'
import { MINUTE, WorksFixture } from '../works/works-fixture'
import { compareAll, countsOf, reportSet } from './compare'
import { parseLabelled } from './labelled'
import { liveFlow, noteReady } from './live-flow'
import { cardStates, replayFlow } from './orca-flow'
import { orcaRecord } from './orca-record'

const DM = 'D0ACME0001'
const HEAD =
  'key\ttime\tauthor\tplace\thow\trouter_said\tfinal\twork\ttopic\tright_chat\tlabel\tconfidence\tevidence\tsource\tday\tseen\trepeat_of'
const LIVE_CHAT = 'aaaaaaaa-1111-4111-8111-111111111111'

let dir: string
let live: WorksFixture

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'oge-shadow-'))
  live = new WorksFixture(join(dir, 'pulse.db'))
  live.db.exec(`
CREATE TABLE IF NOT EXISTS inbox (id TEXT PRIMARY KEY, kind TEXT, ref_id TEXT, dedupe_key TEXT, created_at INTEGER,
  done_at INTEGER);
ALTER TABLE inbox ADD COLUMN done_action TEXT;
ALTER TABLE chat_events ADD COLUMN detail TEXT; ALTER TABLE chat_events ADD COLUMN ref TEXT;
ALTER TABLE waitings ADD COLUMN sent_ts TEXT; ALTER TABLE waitings ADD COLUMN reply_ts TEXT;
ALTER TABLE waitings ADD COLUMN reply_author_id TEXT; ALTER TABLE waitings ADD COLUMN replied_at INTEGER;
CREATE TABLE slack_ai_marks (channel TEXT, ts TEXT, chat TEXT, via TEXT, at INTEGER, off_at INTEGER, done_at INTEGER);
CREATE TABLE router_log (key TEXT PRIMARY KEY, at INTEGER, target TEXT, auto INTEGER, chosen TEXT, outcome TEXT,
  reason TEXT);`)
})
afterEach(() => {
  live.db.close()
  rmSync(dir, { recursive: true, force: true })
})

const ts = (minute: number): string => `${Math.floor(live.start / 1000) + minute * 60}.000100`
const at = (minute: number): number => Math.floor(Number(ts(minute)) * 1000)

function card(id: string, parts: [minute: number, text: string][]): void {
  const [first] = parts
  const body = {
    channel: DM,
    ts: ts(first![0]),
    threadTs: null,
    author: 'Ann',
    authorSlackId: 'UANN',
    at: at(first![0]),
    text: parts.map(([, text]) => text).join('\n'),
    dmParts: parts.map(([minute, text]) => ({
      ts: ts(minute),
      at: at(minute),
      length: text.length
    }))
  }
  live.db
    .prepare('INSERT INTO inbox (id, kind, ref_id, dedupe_key, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(id, 'hq-intake', JSON.stringify(body), `hq-intake:${DM}:${ts(first![0])}`, at(first![0]))
}
function decided(minute: number, target: string, more: Record<string, string | number> = {}): void {
  const row = { auto: 0, chosen: null, outcome: null, reason: null, ...more }
  live.db
    .prepare('INSERT INTO router_log VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(
      `hq-intake:${DM}:${ts(minute)}`,
      at(minute),
      target,
      row.auto,
      row.chosen,
      row.outcome,
      row.reason
    )
}
function mark(minute: number, chat: string, via: string, when: number): void {
  live.db
    .prepare('INSERT INTO slack_ai_marks (channel, ts, chat, via, at) VALUES (?, ?, ?, ?, ?)')
    .run(DM, ts(minute), chat, via, at(when))
}
const label = (minute: number, right: string, name: string, topic: string, repeat = '-'): string =>
  `hq-intake:${DM}:${ts(minute)}\t2026-12-19 10:00:00\tAnn\tdm\tnone\tnew\t-\t${name.startsWith('NOISE') ? 'no' : 'yes'}\t${topic}\t${right}\t${name}\thigh\t-\trouter\t2026-12-19\tno\t${repeat}`

test('a label says what was needed, and a repeat finds its series', () => {
  const rows = parseLabelled(
    'unseen',
    [
      HEAD,
      label(0, 'aaaaaaaa chat/ann', 'WRONG_CHAT', 'export'),
      label(1, 'none existed', 'NEW_RIGHT', 'prices'),
      label(2, 'aaaaaaaa chat/ann', 'BURST_DUP', 'export'),
      label(3, '-', 'BURST_DUP', 'something else'),
      label(4, 'none existed', 'NOISE', '-'),
      label(5, 'unclear', 'UNCLEAR', '-'),
      label(6, '-', 'BURST_DUP', 'something else', '1')
    ].join('\n')
  )
  expect(rows.map(({ need }) => need)).toEqual([
    'live-chat',
    'new-chat',
    'repeat',
    'repeat',
    'noise',
    'unclear',
    'repeat'
  ])
  expect(rows.map(({ head }) => rows.indexOf(head))).toEqual([0, 1, 0, 1, 4, 5, 0])
  expect(rows[0]).toMatchObject({ channel: DM, ts: ts(0), seen: false, right: 'aaaaaaaa' })
})

test('the key of a comment gives its service and its own id', () => {
  const keys = ['hq-intake:gitlab:note:5', 'gitlab:acme/shop!7#note:5', 'clickup:DEV-7:comment:5']
  const rows = parseLabelled('unseen', ['key', ...keys].join('\n'))
  expect(rows.map(({ channel, ts: id }) => `${channel} ${id}`)).toEqual([
    'gitlab note:5',
    'gitlab note:5',
    'clickup comment:5'
  ])
})

test('a card that grew is seen message by message', () => {
  card('a', [
    [0, 'Hi'],
    [2, 'send the export']
  ])
  const row = live.db.prepare('SELECT * FROM inbox').get()!
  const states = cardStates(row)
  expect(states.map((state) => state.at)).toEqual([at(0), at(2)])
  expect(states.map((state) => JSON.parse(String(state.row.ref_id)).text)).toEqual([
    'Hi',
    'Hi\nsend the export'
  ])
})

test('the comparison sees a lost request, a fold and who chose the chat', async () => {
  live.chat(LIVE_CHAT, {})
  card('a', [[0, 'please send the export for Acme']])
  card('b', [[2, 'and the prices too, please']])
  card('c', [[40, 'can you check the invoice?']])
  decided(0, 'new', { chosen: LIVE_CHAT, outcome: 'other' })
  decided(2, LIVE_CHAT, { auto: 1, chosen: LIVE_CHAT, outcome: 'auto' })
  decided(40, LIVE_CHAT, { auto: 1, chosen: LIVE_CHAT, outcome: 'auto', reason: 'ok' })
  mark(0, LIVE_CHAT, 'owner', 1)
  mark(2, LIVE_CHAT, 'router', 3)
  mark(40, LIVE_CHAT, 'owner', 41)
  const rows = parseLabelled(
    'unseen',
    [
      HEAD,
      label(0, 'aaaaaaaa chat/ann', 'MISSED_CHAT', 'export'),
      label(2, 'aaaaaaaa chat/ann', 'BURST_DUP', 'export', '1'),
      label(40, 'aaaaaaaa chat/ann', 'OK', 'invoice')
    ].join('\n')
  )
  const { replayed, store } = await replayFlow(join(dir, 'pulse.db'), rows, [])
  const tx = store.as('test')
  const compared = compareAll(tx, replayed)
  expect(compared.map(({ folded }) => folded)).toEqual([false, true, false])
  expect(compared.map(({ orca }) => orca.owner)).toEqual([LIVE_CHAT, null, LIVE_CHAT])
  expect(countsOf(compared).chosen).toHaveLength(2)
  expect(reportSet('SET', compared).join('\n')).toContain('choice: 1 of 3,')
  expect(compared.map((one) => one.orcaLanded)).toEqual(['new', 'right', 'right'])
  expect(countsOf(compared)).toMatchObject({ requests: 3, folded: 1, mixed: 0, lost: [], cut: [] })
  const hidden = compared.map((one, i) => ({ ...one, raised: i !== 2 }))
  expect(countsOf(hidden).lost.map(({ row }) => row.topic)).toEqual(['invoice'])
  store.close()
})

test('a live message keeps the answer it got when it came', async () => {
  const store = new OgeStore(':memory:', [worksPart, talksPart, addressPart, choicesPart])
  const tx = store.as('test')
  tx.setState('address:since', at(0))
  tx.put('chat', LIVE_CHAT, { state: 'open', opened_at: at(0) - 5 * MINUTE })
  tx.put('message', `slack:${DM}:${ts(5)}#${ts(5)}`, {
    direction: 'in',
    channel: 'slack',
    conversation_key: `slack:${DM}:${ts(5)}`,
    body: 'any news?',
    at: at(5)
  })
  await feedPart(store, addressPart)
  tx.all(
    `INSERT INTO talks_line VALUES (?, ?, ?, 't', 'UANN', 'Ann', NULL, ?, 'any news?', 0, NULL, 'ask', 'a', ?, NULL)`,
    `slack:${DM}:${ts(5)}#${ts(5)}`,
    DM,
    ts(5),
    at(5),
    at(5)
  )
  decided(5, 'new', { chosen: LIVE_CHAT, outcome: 'other' })
  const message = { channel: DM, ts: ts(5) }
  keepMessage(tx, message, 'hq-intake', { id: 'a', at: at(5) })
  keepAct(tx, message, { at: at(6), act: 'chat', chat: LIVE_CHAT, raw: 'sent' })
  tx.setState('pulse:works_origin', { since: 0, pass: { rowid: 7500 } })
  tx.setState('pulse:inbox_cards', { since: at(4) })
  noteReady([], tx)
  expect(liveFlow(tx, live.db)).toEqual([]) // half of what it stands on was never read
  tx.setState('pulse:works_origin', { since: at(4) })
  noteReady([], new OgeTx(tx.db, 'test', () => at(6)))
  expect(liveFlow(tx, live.db)).toEqual([]) // it came before
  tx.setState('shadow:since', at(4))
  expect(liveFlow(tx, live.db)).toMatchObject([
    {
      author: 'Ann',
      joined: false,
      address: { trust: 'sort', chat: null },
      ownerNew: false,
      orcaAgrees: 'no',
      ogeAgrees: 'no',
      asker: null
    }
  ])
  store.close()
})

test("the owner's choice is read from his marks alone, and no mark is no record", () => {
  const other = 'bbbbbbbb-2222-4222-8222-222222222222'
  // Six cards sent with no decision of Orca+: two plain, two after a waiting chat had the message, two moved later.
  for (const minute of [0, 10, 20, 30, 40, 50]) {
    card(`c${minute}`, [[minute, 'please look']])
  }
  mark(0, LIVE_CHAT, 'owner', 1)
  mark(10, LIVE_CHAT, 'owner', 11)
  mark(20, other, 'answer', 21)
  mark(20, LIVE_CHAT, 'owner', 22)
  mark(30, LIVE_CHAT, 'owner', 31)
  mark(30, other, 'answer', 32)
  mark(40, other, 'owner', 45)
  mark(40, LIVE_CHAT, 'owner', 41)
  mark(50, other, 'owner', 59)
  mark(50, LIVE_CHAT, 'owner', 51)
  for (const minute of [0, 10, 20, 30, 40, 50]) {
    expect(orcaRecord(live.db, DM, ts(minute))).toEqual({
      at: at(minute),
      said: null,
      owner: LIVE_CHAT
    })
  }
  // Every other table says he chose; without a mark that is no record.
  card('d', [[60, 'please look']])
  decided(60, 'new', { chosen: LIVE_CHAT, outcome: 'other', reason: 'ok' })
  live.db
    .prepare('INSERT INTO chat_events (at, kind, session_id, ref) VALUES (?, ?, ?, ?)')
    .run(at(61), 'owner_choice', LIVE_CHAT, `hq-intake:${DM}:${ts(60)}`)
  mark(60, LIVE_CHAT, 'answer', 61)
  expect(orcaRecord(live.db, DM, ts(60))).toEqual({ at: at(60), said: 'new', owner: null })
})
