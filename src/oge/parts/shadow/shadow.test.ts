import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { feedPart } from '../../run/oge-pass'
import { OgeStore } from '../../store/oge-store'
import { OgeTx } from '../../store/oge-tx'
import { addressPart } from '../address/part'
import { talksPart } from '../talks/part'
import { worksPart } from '../works/part'
import { MINUTE, WorksFixture } from '../works/works-fixture'
import { compareAll, countsOf } from './compare'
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
  expect(compared.map(({ orca }) => orca.owner)).toEqual([
    { did: 'chat', chat: LIVE_CHAT },
    { did: 'orca', chat: null },
    { did: 'chat', chat: LIVE_CHAT }
  ])
  expect(compared.map((one) => one.orcaLanded)).toEqual(['new', 'right', 'right'])
  expect(countsOf(compared)).toMatchObject({ requests: 3, folded: 1, mixed: 0, lost: [], cut: [] })
  const hidden = compared.map((one, i) => ({ ...one, raised: i !== 2 }))
  expect(countsOf(hidden).lost.map(({ row }) => row.topic)).toEqual(['invoice'])
  store.close()
})

test('a live message keeps the answer it got when it came', async () => {
  const store = new OgeStore(':memory:', [worksPart, talksPart, addressPart])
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

test('a chat the owner picked himself is his choice in every record of it', () => {
  const choice = live.db.prepare(
    'INSERT INTO chat_events (at, kind, session_id, channel, thread_ts, ref) VALUES (?, ?, ?, ?, ?, ?)'
  )
  const sent = (id: string, minute: number, direct: boolean): void => {
    card(id, [[minute, 'please look']])
    live.db
      .prepare(
        "UPDATE inbox SET done_action = 'sent', done_at = ?, ref_id = json_set(ref_id, '$.directRequest', json(?)) WHERE id = ?"
      )
      .run(at(minute + 1), String(direct), id)
    choice.run(at(minute + 1) - 10, 'bind_choice', LIVE_CHAT, DM, ts(minute), null)
  }
  // Orca+ gave up on its own send, then he picked the chat.
  decided(0, 'new', { auto: 1, chosen: LIVE_CHAT, outcome: 'other', reason: 'not-mine-twice' })
  const key = `hq-intake:${DM}:${ts(0)}`
  expect(orcaRecord(live.db, DM, ts(0)).owner.did).toBe('orca')
  choice.run(at(1), 'owner_choice', LIVE_CHAT, null, null, key)
  expect(orcaRecord(live.db, DM, ts(0)).owner).toEqual({ did: 'chat', chat: LIVE_CHAT })
  sent('a', 10, true)
  sent('b', 20, false)
  expect(orcaRecord(live.db, DM, ts(10)).owner).toEqual({ did: 'chat', chat: LIVE_CHAT })
  expect(orcaRecord(live.db, DM, ts(20))).toMatchObject({
    went: LIVE_CHAT,
    owner: { did: 'sent', chat: null }
  })
})
