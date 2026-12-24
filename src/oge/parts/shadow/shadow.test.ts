import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { WorksFixture } from '../works/works-fixture'
import { parseLabelled } from './labelled'
import { cardStates } from './orca-flow'

const DM = 'D0ACME0001'
const HEAD =
  'key\ttime\tauthor\tplace\thow\trouter_said\tfinal\twork\ttopic\tright_chat\tlabel\tconfidence\tevidence\tsource\tday\tseen\trepeat_of'

let dir: string
let live: WorksFixture

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'oge-shadow-'))
  live = new WorksFixture(join(dir, 'pulse.db'))
  live.db.exec(`
CREATE TABLE IF NOT EXISTS inbox (id TEXT PRIMARY KEY, kind TEXT, ref_id TEXT, dedupe_key TEXT, created_at INTEGER,
  done_at INTEGER);
ALTER TABLE inbox ADD COLUMN done_action TEXT;
ALTER TABLE chat_events ADD COLUMN detail TEXT;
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
