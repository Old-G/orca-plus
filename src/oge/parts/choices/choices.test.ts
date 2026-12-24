import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { openPulse, readSource } from '../../read-orca/pulse-source'
import { OgeStore } from '../../store/oge-store'
import type { OgeRow, OgeTx } from '../../store/oge-tx'
import { addressPart } from '../address/part'
import { talksPart } from '../talks/part'
import { WorksFixture } from '../works/works-fixture'
import { worksPart } from '../works/part'
import { firstChoice } from './ledger'
import { choicesPart } from './part'
import { verifyChoices } from './verify-choices'

const DM = 'D0ACME0001'
const CHAT = 'aaaaaaaa-1111-4111-8111-111111111111'
const OTHER = 'bbbbbbbb-2222-4222-8222-222222222222'

let dir: string
let pulse: WorksFixture
let store: OgeStore
let tx: OgeTx

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'oge-choices-'))
  pulse = new WorksFixture(join(dir, 'pulse.db'))
  pulse.db.exec(`
CREATE TABLE inbox (id TEXT PRIMARY KEY, kind TEXT, ref_id TEXT, dedupe_key TEXT, created_at INTEGER,
  done_at INTEGER, done_action TEXT);
CREATE TABLE events (seq INTEGER PRIMARY KEY, at INTEGER, kind TEXT, entity_id TEXT, payload TEXT);
ALTER TABLE chat_events ADD COLUMN ts TEXT;
ALTER TABLE waitings ADD COLUMN reply_ts TEXT; ALTER TABLE waitings ADD COLUMN reply_parts TEXT;
CREATE TABLE slack_ai_marks (channel TEXT, ts TEXT, chat TEXT, via TEXT, at INTEGER, PRIMARY KEY (channel, ts, chat));
CREATE TABLE router_log (key TEXT PRIMARY KEY, at INTEGER, how TEXT, target TEXT, chosen TEXT, outcome TEXT,
  outcome_at INTEGER);`)
  store = new OgeStore(':memory:', [worksPart, talksPart, addressPart, choicesPart])
  tx = store.as('test')
  tx.setState('shadow:since', at(0))
})
afterEach(() => {
  store.close()
  pulse.db.close()
  rmSync(dir, { recursive: true, force: true })
})

const ts = (minute: number): string => `${Math.floor(pulse.start / 1000) + minute * 60}.000100`
const at = (minute: number): number => Math.floor(Number(ts(minute)) * 1000)

function card(id: string, minutes: number[], more: Record<string, unknown> = {}): void {
  const ref = {
    channel: DM,
    ts: ts(minutes[0]!),
    dmParts: minutes.map((m) => ({ ts: ts(m) })),
    ...more
  }
  pulse.db
    .prepare('INSERT INTO inbox (id, kind, ref_id, created_at) VALUES (?, ?, ?, ?)')
    .run(
      id,
      more.waitingId ? 'hq-waiting-reply' : 'hq-intake',
      JSON.stringify(ref),
      at(minutes[0]!)
    )
}
/** As Orca+ does it: the row and an event with the card as it was. */
function close(id: string, action: string, minute: number): void {
  pulse.db
    .prepare('UPDATE inbox SET done_at = ?, done_action = ? WHERE id = ?')
    .run(at(minute), action, id)
  const row = pulse.db.prepare('SELECT * FROM inbox WHERE id = ?').get(id)!
  const payload = {
    refId: row.ref_id,
    createdAt: row.created_at,
    doneAt: at(minute),
    doneAction: action
  }
  event('inbox.done', id, payload, minute)
}
function event(kind: string, id: string, payload: Record<string, unknown>, minute: number): void {
  pulse.db
    .prepare('INSERT INTO events (at, kind, entity_id, payload) VALUES (?, ?, ?, ?)')
    .run(at(minute), kind, id, JSON.stringify(payload))
}
function mark(minute: number, chat: string, via: string, when: number): void {
  pulse.db
    .prepare('INSERT INTO slack_ai_marks VALUES (?, ?, ?, ?, ?)')
    .run(DM, ts(minute), chat, via, at(when))
}
function decided(minute: number, target: string, outcome: string | null = null, when = 0): void {
  pulse.db
    .prepare('INSERT OR REPLACE INTO router_log VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(`slack:${DM}:${ts(minute)}`, at(minute) + 1, 'model', target, target, outcome, at(when))
}
/** The same look twice: the second one must change nothing. */
async function look(): Promise<void> {
  const once = async (): Promise<OgeRow[]> => {
    const db = openPulse(join(dir, 'pulse.db'))
    for (const source of choicesPart.sources!) {
      tx.setState(`pulse:${source.name}`, null) // the full read
      await readSource(db, store, source)
    }
    db.close()
    store.transaction('choices', choicesPart.onPass!)
    return tx.all('SELECT * FROM choices_act ORDER BY channel, ts, at, raw')
  }
  const first = await once()
  expect(await once()).toEqual(first)
}
const choice = (minute: number) => firstChoice(tx, { channel: DM, ts: ts(minute) })
const report = (): string =>
  verifyChoices({ tx, pulseDb: join(dir, 'pulse.db'), runsDir: '', args: [] }).join('\n')

function ogeAnswered(
  minute: number,
  chat: string | null,
  [channel, stamp] = [DM, ts(minute)]
): void {
  const id = `slack:${DM}:${ts(minute)}#${ts(minute)}`
  tx.all(
    `INSERT INTO talks_line VALUES (?, ?, ?, 't', 'UANN', 'Ann', NULL, ?, 'any news?', 0, NULL, 'ask', 'a', ?, NULL)`,
    id,
    channel!,
    stamp!,
    at(minute),
    at(minute)
  )
  tx.all(
    "INSERT INTO address_first VALUES (?, 'exact', ?, NULL, 'thread', 'r', NULL, ?)",
    id,
    chat,
    at(minute)
  )
}

test('every incoming message is kept with both decisions', async () => {
  card('a', [1, 2, 3])
  decided(1, OTHER)
  for (const minute of [1, 2, 3]) {
    ogeAnswered(minute, CHAT)
  }
  card('c', [4], { channel: 'clickup', ts: 'comment:7', dmParts: undefined })
  ogeAnswered(4, CHAT, ['clickup', 'comment:7'])
  decided(5, 'new') // Orca+ decided and made no card
  mark(6, OTHER, 'reply', 7) // may be a line of our own
  card('old', [-9])
  await look()
  expect(
    tx.all('SELECT ts, card, orca_target, oge_chat, oge_kind FROM choices_message ORDER BY ts')
  ).toEqual([
    ...[1, 2, 3].map((minute) => ({
      ts: ts(minute),
      card: 'a',
      orca_target: OTHER,
      oge_chat: CHAT,
      oge_kind: 'ask'
    })),
    { ts: ts(5), card: null, orca_target: 'new', oge_chat: null, oge_kind: null },
    { ts: 'comment:7', card: 'c', orca_target: null, oge_chat: CHAT, oge_kind: 'ask' }
  ])
  // Both sides may think better of it later; the ledger keeps what was said when the message came.
  pulse.db.exec(`UPDATE router_log SET target = '${CHAT}', at = at + 60000`)
  tx.all("UPDATE talks_line SET kind = 'quiet'")
  await look()
  expect(tx.all('SELECT orca_target, oge_kind FROM choices_message WHERE ts = ?', ts(1))).toEqual([
    { orca_target: OTHER, oge_kind: 'ask' }
  ])
  expect(report()).toContain('LEDGER messages=5 kept=5 closed=0 known=0 chat=0 ')
})

test('the words of a message stay after Orca+ pruned its card, and are not kept twice', async () => {
  card('a', [1], { text: 'any news?' })
  ogeAnswered(1, CHAT)
  const id = `slack:${DM}:${ts(1)}#${ts(1)}`
  tx.put('message', id, { direction: 'in', external_id: ts(1), body: 'any news?', at: at(1) })
  card('c', [4], {
    channel: 'clickup',
    ts: 'comment:7',
    dmParts: undefined,
    text: 'please check it'
  })
  await look()
  pulse.db.exec(`UPDATE inbox SET ref_id = json_set(ref_id, '$.text', 'edited') WHERE id = 'c'`)
  await look()
  pulse.db.exec('DELETE FROM inbox; DELETE FROM events')
  await look()
  expect(tx.all('SELECT card, words FROM choices_message ORDER BY card')).toEqual([
    { card: 'a', words: null },
    { card: 'c', words: 'please check it' }
  ])
  expect(tx.get('message', id)).toMatchObject({ body: 'any news?' })
  expect(report()).toContain('words: in message 1, here 1, nowhere 0')
})

test('a skipped card is a choice of the owner', async () => {
  card('a', [1, 2])
  close('a', 'skipped', 5)
  await look()
  expect([choice(1), choice(2)]).toMatchObject([{ act: 'skipped' }, { act: 'skipped' }])
  expect(report()).toContain('closed=2 known=2')
})

test('a new chat of the owner is a choice', async () => {
  card('a', [1])
  mark(1, CHAT, 'owner', 5)
  close('a', 'sent', 5)
  card('b', [2])
  close('b', 'sent', 6)
  pulse.db
    .prepare(
      "INSERT INTO chat_events (at, kind, session_id, channel, thread_ts) VALUES (?, 'bind_choice', ?, ?, ?)"
    )
    .run(at(6), OTHER, DM, ts(2))
  tx.put('chat', CHAT, { state: 'open', opened_at: at(4) })
  tx.put('chat', OTHER, { state: 'open', opened_at: at(-5) })
  await look()
  expect(choice(1)).toMatchObject({ act: 'chat', chat: CHAT, opened: true })
  expect(choice(2)).toMatchObject({ act: 'chat', chat: OTHER, opened: false })
})

test('the first choice is not overwritten', async () => {
  card('a', [1])
  card('dup', [1])
  close('dup', 'gone', 2)
  pulse.db
    .prepare(
      "INSERT INTO chat_events (at, kind, session_id, channel, ts) VALUES (?, 'owner_choice', ?, ?, ?)"
    )
    .run(at(3), CHAT, DM, ts(1))
  await look()
  close('a', 'skipped', 9)
  await look()
  expect(choice(1)).toMatchObject({ act: 'chat', chat: CHAT, at: at(3) })
  expect(tx.all('SELECT raw FROM choices_act ORDER BY at').map(({ raw }) => raw)).toEqual([
    'gone',
    'owner_choice',
    'skipped'
  ])
})

test('a card raised again under another message keeps what was on it', async () => {
  card('a', [1])
  close('a', 'skipped', 2)
  const ref = JSON.stringify({ channel: DM, ts: ts(4) })
  pulse.db
    .prepare('UPDATE inbox SET ref_id = ?, created_at = ?, done_at = NULL, done_action = NULL')
    .run(ref, at(4))
  await look()
  expect([choice(1)?.act, choice(4)]).toEqual(['skipped', null])
  // A repair closes it again with no press and no event.
  pulse.db.prepare("UPDATE inbox SET done_at = ?, done_action = 'skipped'").run(at(6))
  await look()
  expect(choice(4)).toBeNull()
})

test('a card Orca+ pruned stays in the ledger', async () => {
  card('a', [1])
  close('a', 'skipped', 5)
  await look()
  pulse.db.exec('DELETE FROM inbox; DELETE FROM events')
  await look()
  expect(choice(1)).toMatchObject({ act: 'skipped' })
  expect(report()).toContain('LEDGER messages=1 kept=1 closed=1 known=1')
})

test('a message the ledger missed is counted', async () => {
  card('a', [1])
  await look()
  tx.all('DELETE FROM choices_message')
  expect(report()).toContain('LEDGER messages=1 kept=0')
})

test('what the router did by itself is not the choice of the owner, and gone is not known', async () => {
  card('a', [1])
  decided(1, CHAT, 'auto', 2)
  card('b', [3])
  close('b', 'gone', 4)
  await look()
  expect(choice(1)).toMatchObject({ act: 'router', chat: CHAT })
  expect(choice(3)).toMatchObject({ act: 'unknown' })
  expect(report()).toContain(
    'closed=2 known=1 chat=0 new=0 skipped=0 answered=0 router=1 left=0 unknown=1 '
  )
})

test('an answer to a question says who passed it on, or that it was skipped', async () => {
  const link = (minute: number): string =>
    `https://acme.slack.com/archives/${DM}/p${ts(minute).replace('.', '')}`
  const replies = [
    { id: 'w1', byHand: true, skipped: false, act: 'chat', chat: CHAT },
    { id: 'w2', byHand: undefined, skipped: false, act: 'router', chat: CHAT },
    { id: 'w3', byHand: true, skipped: true, act: 'skipped', chat: null }
  ]
  replies.forEach(({ id, byHand, skipped }, i) => {
    const minute = i + 1
    pulse.wait(id, CHAT)
    const replyTs = ts(minute)
    card(`c-${id}`, [minute], {
      waitingId: id,
      sessionId: CHAT,
      replyTs,
      replyLink: link(minute),
      byHand
    })
    const passed = { replyTs, replyDeliveredAt: at(8), replySkipped: skipped, agentSessionId: CHAT }
    event('waiting.replyDelivered', id, passed, 8)
    close(`c-${id}`, 'gone', 8)
  })
  await look()
  replies.forEach(({ act, chat }, i) => expect(choice(i + 1)).toMatchObject({ act, chat }))
})

test('a letter is never copied', async () => {
  card('m', [1], { channel: 'gmail', ts: 'letter-1', dmParts: undefined, text: 'a private letter' })
  card('w', [2], {
    waitingId: 'w1',
    replyTs: 'letter-2',
    reply: 'a private answer',
    replyLink: 'https://mail.google.com/mail/u/0/#inbox/github'
  })
  await look()
  expect(tx.all('SELECT ts, words FROM choices_message ORDER BY ts')).toEqual([
    { ts: 'letter-1', words: null },
    { ts: 'letter-2', words: null }
  ])
})

test('every message of an answer is kept, also after the next answer took its place', async () => {
  const link = `https://acme.slack.com/archives/${DM}/p${ts(3).replace('.', '')}`
  pulse.wait('w1', CHAT)
  const setAnswer = 'UPDATE waitings SET reply_ts = ?, reply_parts = ?'
  pulse.db.prepare(setAnswer).run(ts(3), [ts(2), ts(3)].join(','))
  card('a', [3], { waitingId: 'w1', replyTs: ts(3), replyLink: link })
  const passed = { replyTs: ts(3), replyParts: [ts(2), ts(3)], replyDeliveredAt: at(5) }
  event('waiting.replyDelivered', 'w1', { ...passed, replySkipped: true }, 5)
  close('a', 'skipped', 5)
  pulse.db.prepare(setAnswer).run(ts(9), [ts(8), ts(9)].join(','))
  card('b', [9], { waitingId: 'w1', replyTs: ts(9), replyLink: link })
  // Its event is pruned already: only the card itself still names both.
  const own = { waitingId: 'w1', replyTs: ts(6), replyLink: link, replyParts: [ts(5), ts(6)] }
  card('c', [6], own)
  await look()
  expect([2, 3].map((minute) => choice(minute)?.act)).toEqual(['skipped', 'skipped'])
  expect(tx.all('SELECT ts FROM choices_message').map((row) => row.ts)).toEqual(
    [2, 3, 5, 6, 8, 9].map(ts)
  )
})

test('an answer he approved on the board is his choice', async () => {
  pulse.wait('w1', OTHER)
  card('a', [1], {
    waitingId: 'w1',
    replyTs: ts(1),
    replyLink: `https://acme.slack.com/archives/${DM}/p${ts(1).replace('.', '')}`
  })
  const passed = { replyTs: ts(1), replyDeliveredAt: at(2), replyDeliveredTo: CHAT }
  event('waiting.replyDelivered', 'w1', { ...passed, agentSessionId: OTHER }, 2)
  close('a', 'sent', 2)
  await look()
  expect(choice(1)).toMatchObject({ act: 'chat', chat: CHAT })
})

test('a card of the scout is incoming too', async () => {
  const scout = (id: string, name: string): void => {
    card(id, [1])
    const ref = JSON.stringify({ id: name, kind: 'fyi', link: 'https://app.clickup.com/t/7' })
    pulse.db
      .prepare("UPDATE inbox SET kind = 'slack-request', ref_id = ? WHERE id = ?")
      .run(ref, id)
  }
  scout('s', 'clickup-change:7')
  scout('q', 'clickup:task7:55') // the same comment as on the next card
  card('c', [1], { channel: 'clickup', ts: 'comment:55', dmParts: undefined })
  close('s', 'skipped', 2)
  await look()
  expect(firstChoice(tx, { channel: 'scout', ts: 'clickup-change:7' })?.act).toBe('skipped')
  expect(tx.all('SELECT ts FROM choices_message ORDER BY ts').map((row) => row.ts)).toEqual([
    'clickup-change:7',
    'comment:55'
  ])
})

test('skipping a second card of a message and sending the first is the choice of the chat', async () => {
  for (const minute of [1, 2]) {
    card(`copy${minute}`, [minute])
    card(`card${minute}`, [minute])
    close(`copy${minute}`, 'skipped', 5)
  }
  mark(1, CHAT, 'owner', 5.1)
  close('card1', 'sent', 5.1)
  mark(2, CHAT, 'owner', 9) // he came back to it later: the skip was his first word
  close('card2', 'sent', 9)
  await look()
  expect(choice(1)).toMatchObject({ act: 'chat', chat: CHAT })
  expect(choice(2)).toMatchObject({ act: 'skipped' })
})

test('a message Orca+ put into a chat by itself is known to have reached it, whatever became of the card', async () => {
  const sent = (minute: number, chat = CHAT) => ({ chat, title: 'Pump', at: at(minute) })
  const outside = { channel: 'gitlab', ts: 'note:7', dmParts: undefined, aiVia: 'forward' }
  card('open', [1], { ...outside, sent: sent(2) })
  card('gone', [3], { sent: sent(4), aiVia: 'reply' })
  close('gone', 'gone', 5)
  card('skipped', [6], { sent: sent(7), aiVia: 'agent' })
  close('skipped', 'skipped', 8)
  card('series', [10, 14], { sent: sent(11) }) // the second message followed the first into its chat
  card('waits', [15])
  // Raised again without the chat: only the closing still names it.
  card('again', [20], { sent: sent(21, OTHER) })
  close('again', 'gone', 22)
  pulse.db.exec(
    `UPDATE inbox SET ref_id = json_remove(ref_id, '$.sent'), done_at = NULL, done_action = NULL WHERE id = 'again'`
  )
  await look()
  expect(firstChoice(tx, { channel: 'gitlab', ts: 'note:7' })).toMatchObject({
    act: 'router',
    chat: CHAT,
    at: at(2)
  })
  expect(choice(3)).toMatchObject({ act: 'router', chat: CHAT, at: at(4) })
  expect(choice(6)).toMatchObject({ act: 'skipped' })
  expect(tx.all('SELECT act, chat FROM choices_act WHERE ts = ? ORDER BY at', ts(6))).toEqual([
    { act: 'router', chat: CHAT },
    { act: 'skipped', chat: null }
  ])
  expect(choice(10)).toMatchObject({ act: 'router', chat: CHAT, at: at(11) })
  expect(choice(14)).toMatchObject({ act: 'router', chat: CHAT, at: at(14) })
  expect(choice(15)).toBeNull()
  expect(choice(20)).toMatchObject({ act: 'router', chat: OTHER, at: at(21) })
})
