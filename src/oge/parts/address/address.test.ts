import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { runPass } from '../../run/oge-pass'
import { OgeStore } from '../../store/oge-store'
import type { OgeTx } from '../../store/oge-tx'
import { INBOX_CARDS } from '../talks/inbox-cards'
import { talksPart } from '../talks/part'
import { worksPart } from '../works/part'
import { MINUTE, WorksFixture } from '../works/works-fixture'
import { firstAddress } from './address-store'
import { findAddress, type Address } from './find-address'
import { addressPart } from './part'

let dir: string
let live: WorksFixture
let store: OgeStore
let tx: OgeTx

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'oge-address-'))
  mkdirSync(join(dir, 'runs'))
  live = new WorksFixture(join(dir, 'pulse.db'))
  store = new OgeStore(':memory:', [worksPart, talksPart, addressPart])
  tx = store.as('test')
})
afterEach(() => {
  live.db.close()
  store.close()
  rmSync(dir, { recursive: true, force: true })
})

async function look(): Promise<void> {
  const result = await runPass({
    store,
    pulseDb: join(dir, 'pulse.db'),
    runsDir: join(dir, 'runs'),
    parts: [worksPart, addressPart]
  })
  expect(result.errors).toEqual({})
}

/** Ann writes in the thread `<channel>:<thread>`. */
function asks(thread: string, body = 'any news?', at = Date.now(), id = 'ask'): string {
  tx.put('message', id, {
    direction: 'in',
    channel: 'slack',
    conversation_key: `slack:${thread}`,
    body,
    at
  })
  return id
}
const asked = (thread: string, body?: string): Address => {
  tx.db.exec("DELETE FROM message WHERE id = 'ask'")
  return findAddress(tx, asks(thread, body))
}
const NOBODY = { trust: 'sort', chat: null }

/** The fixture sends to the channel C1; this one went elsewhere, with these words. */
function moveThread(thread: string, channel: string, text = 'done'): void {
  live.db
    .prepare('UPDATE conversations SET key = ? WHERE id = ?')
    .run(`slack:${channel}:${thread}`, thread)
  live.db
    .prepare('UPDATE conversation_messages SET text = ? WHERE conversation_id = ?')
    .run(text, thread)
}
const inRoom = (chat: string, room: string): void => {
  live.db.prepare('UPDATE sessions SET workspace = ? WHERE session_id = ?').run(room, chat)
}

test("a closed worker's thread offers its lead's live successor", async () => {
  live.plan('W1', 'one', 'lead2')
  live.chat('lead1', { role: 'lead', closed: true })
  live.chat('lead2', { role: 'lead', at: live.start + MINUTE })
  live.chat('worker', { launchedBy: 'lead1', closed: true })
  live.handover('lead1', 'lead2', live.start + 2 * MINUTE)
  live.sent('1.1', '1.2', 'worker', live.start)
  await look()
  expect(asked('C1:1.1')).toMatchObject({ trust: 'exact', chat: 'lead2', work: 'W1', via: 'lead' })
})

test('a later send outranks an older choice whose chat is closed', async () => {
  live.chat('chosen-chat', { closed: true })
  live.chat('writer')
  live.choice('1.1', 'chosen-chat', live.start)
  live.sent('1.1', '1.2', 'writer', live.start + MINUTE)
  // The other way round the owner took the thread away from the writer, and nobody has it now.
  live.sent('2.1', '2.2', 'writer', live.start)
  live.choice('2.1', 'chosen-chat', live.start + MINUTE)
  // Also when both did the same work.
  live.plan('W1', 'one', null, ['old-worker', 'chosen-worker'])
  live.chat('old-worker')
  live.chat('chosen-worker', { closed: true })
  live.sent('3.1', '3.2', 'old-worker', live.start)
  live.choice('3.1', 'chosen-worker', live.start + MINUTE)
  await look()
  expect(asked('C1:1.1')).toMatchObject({ trust: 'exact', chat: 'writer' })
  expect(asked('C1:2.1')).toMatchObject(NOBODY)
  expect(asked('C1:3.1')).toMatchObject(NOBODY)
})

test("an HQ lead of another room's work is never offered", async () => {
  live.plan('W1', 'one', 'hq')
  live.chat('hq', { role: 'lead' })
  live.chat('worker', { launchedBy: 'hq', closed: true })
  live.chat('here')
  live.sent('1.1', '1.2', 'here', live.start)
  live.sent('5.1', '5.2', 'worker', live.start)
  moveThread('5.1', 'C5', 'DEV-10001 is done')
  inRoom('hq', '_all')
  inRoom('worker', 'beta')
  await look()
  expect(asked('C1:9.9', 'and DEV-10001?')).toMatchObject(NOBODY)

  inRoom('worker', 'acme')
  live.db.exec(`UPDATE sessions SET last_activity_at = ${Date.now()}`)
  await look()
  expect(asked('C1:9.9', 'and DEV-10001?')).toMatchObject({ trust: 'exact', chat: 'hq' })
})

test('an exact trace outranks a guess', async () => {
  live.chat('old', { address: 'acme/lead-billing-new-flow', closed: true })
  live.chat('alike', { address: 'acme/lead-billing-new-flow-tests', role: 'lead' })
  live.chat('other')
  live.sent('1.1', '1.2', 'old', live.start)
  live.sent('1700000000.000001', '2.2', 'other', live.start)
  await look()
  expect(asked('C1:1.1')).toMatchObject({ trust: 'hint', chat: 'alike', trace: 'name' })
  const link = 'see https://acme.slack.com/archives/C1/p1700000000000001'
  expect(asked('C1:1.1', link)).toMatchObject({ trust: 'exact', chat: 'other', trace: 'link' })
})

test('an unclear address is marked to sort out', async () => {
  live.chat('gone', { closed: true })
  live.sent('1.1', '1.2', 'gone', live.start)
  live.chat('robot', { address: 'acme/lead-orca-the-user-sent-you-a-message', closed: true })
  live.chat('robot2', { address: 'acme/lead-orca-the-user-sent-you-a-file', role: 'lead' })
  live.sent('2.1', '2.2', 'robot', live.start)
  await look()
  expect(asked('C1:7.7')).toMatchObject({ ...NOBODY, trace: null, record: null })
  expect(asked('C1:1.1')).toMatchObject({ ...NOBODY, trace: 'thread', work: 'chat:gone' })
  expect(asked('C1:2.1')).toMatchObject(NOBODY)
})

test('two records that lead to two chats are no exact address', async () => {
  live.chat('a')
  live.chat('b')
  live.sent('1.1', '1.2', 'a', live.start)
  live.sent('1700000000.000001', '2.2', 'b', live.start + MINUTE)
  live.sent('3.1', '3.2', 'a', live.start)
  live.sent('4.1', '4.2', 'b', live.start + MINUTE)
  moveThread('3.1', 'D1')
  moveThread('4.1', 'D1')
  live.sent('1700000000.000003', '5.2', 'a', live.start)
  live.sent('6.1', '6.2', 'a', live.start)
  live.sent('7.1', '7.2', 'b', live.start)
  moveThread('6.1', 'D6', 'DEV-10001 is done')
  moveThread('7.1', 'D7', 'DEV-10002 is done')
  await look()
  const link = 'https://acme.slack.com/archives/C1/p1700000000000001'
  const both = `${link} https://acme.slack.com/archives/C1/p1700000000000003`
  expect(asked('C1:9.9', both)).toMatchObject({ trust: 'hint', trace: 'link' })
  expect(asked('C1:9.9', 'DEV-10001 and DEV-10002')).toMatchObject({ trust: 'hint', trace: 'task' })
  expect(asked('C1:1.1', link)).toMatchObject({ trust: 'hint', chat: 'a' })
  expect(asked('D1:9.9')).toMatchObject({ trust: 'hint', chat: 'b', trace: 'sent' })
})

test('a send approved for another work names that work only as a hint', async () => {
  live.plan('W2', 'two', 'lead2')
  live.chat('lead2', { role: 'lead' })
  live.chat('writer', { closed: true })
  live.approved('d1', '1.1', '1.2', 'writer', 'lead2', live.start)
  live.chat('open-writer')
  live.approved('d2', '2.1', '2.2', 'open-writer', 'lead2', live.start)
  await look()
  expect(asked('C1:1.1')).toMatchObject({ trust: 'hint', chat: 'lead2' })
  expect(asked('C1:2.1')).toMatchObject({ trust: 'hint', chat: 'open-writer', work: 'W2' })
})

test('in one plan the chat chosen for a send is no other worker, and its own lead is no choice', async () => {
  live.plan('W1', 'one', 'lead1')
  live.chat('lead1', { role: 'lead' })
  live.chat('worker', { launchedBy: 'lead1' })
  live.chat('neighbour', { launchedBy: 'lead1' })
  live.approved('d1', '1.1', '1.2', 'worker', 'neighbour', live.start)
  live.approved('d2', '2.1', '2.2', 'worker', 'lead1', live.start)
  await look()
  expect(asked('C1:1.1')).toMatchObject({ trust: 'hint', chat: 'worker' })
  expect(asked('C1:2.1')).toMatchObject({ trust: 'exact', chat: 'worker' })
})

test('a chat that took another work since is only a hint, and the thread keeps its work', async () => {
  live.plan('W1', 'one', null)
  live.plan('W2', 'two', null)
  live.chat('a')
  live.lock('one', 'A1', 'a', live.start)
  live.sent('1.1', '1.2', 'a', live.start + MINUTE)
  await look()
  expect(asked('C1:1.1')).toMatchObject({ trust: 'exact', chat: 'a', work: 'W1' })
  live.lock('two', 'B1', 'a', Date.now())
  await look()
  expect(asked('C1:1.1')).toMatchObject({ trust: 'hint', chat: 'a', work: 'W1' })
})

test('one MR number in two repositories is two MRs', async () => {
  const mr = (repo: string): string => `https://gitlab.acme.dev/${repo}/-/merge_requests/77`
  live.chat('a')
  live.chat('b')
  live.sent('1.1', '1.2', 'a', live.start)
  live.sent('6.1', '6.2', 'a', live.start)
  live.sent('7.1', '7.2', 'b', live.start + MINUTE)
  moveThread('6.1', 'D6', mr('x/one'))
  moveThread('7.1', 'D7', mr('x/two'))
  await look()
  expect(asked('C1:9.9', mr('x/one'))).toMatchObject({ trust: 'exact', chat: 'a' })
  expect(asked('C1:9.9', `${mr('x/one')} ${mr('x/two')}`)).toMatchObject({ trust: 'hint' })
  expect(asked('C1:9.9', 'what about !77')).toMatchObject({ trust: 'hint' })
})

test('a DM is explained by one chat and by what it sent before the message', async () => {
  live.plan('W1', 'one', null, ['a', 'b'])
  live.chat('a')
  live.chat('b')
  live.sent('3.1', '3.2', 'a', live.start)
  live.sent('4.1', '4.2', 'b', live.start + 2 * MINUTE)
  moveThread('3.1', 'D1')
  moveThread('4.1', 'D1')
  await look()
  const early = findAddress(tx, asks('D1:9.9', 'ok?', live.start + 2 * MINUTE, 'early'))
  expect(early).toMatchObject({ trust: 'exact', chat: 'a' })
  expect(asked('D1:9.9')).toMatchObject({ trust: 'hint', chat: 'b', work: 'W1' })
})

test('a fresh question of a chat closed since is answered to that chat, and only as a hint', async () => {
  const fresh = Date.now() - 5 * MINUTE
  live.chat('asker', { at: fresh - MINUTE, closed: true })
  live.sent('1.1', '1.2', 'asker', fresh)
  live.sent('2.1', '2.2', 'asker', fresh)
  live.sent('3.1', '3.2', 'asker', live.start)
  moveThread('1.1', 'D1')
  moveThread('2.1', 'D2')
  moveThread('3.1', 'D3')
  live.wait('w1', 'asker', fresh)
  live.wait('w3', 'asker', live.start)
  await look()
  tx.db.exec(`INSERT OR REPLACE INTO works_trace (record, via, thread, chat, at) VALUES
    ('w1', 'wait', 'slack:D1:1.1', 'asker', ${fresh}), ('w3', 'wait', 'slack:D3:3.1', 'asker', ${live.start})`)
  expect(asked('D1:1.1')).toMatchObject({ trust: 'hint', chat: 'asker', record: 'w1' })
  expect(asked('D2:2.1')).toMatchObject(NOBODY) // it asked nothing
  expect(asked('D3:3.1')).toMatchObject(NOBODY) // an hour ago
  tx.put('wait', 'w1', { resolved_at: Date.now() })
  expect(asked('D1:1.1')).toMatchObject(NOBODY)
})

test('a channel of one work is answered by its lead, one of two works by nobody', async () => {
  live.plan('W1', 'one', 'lead1')
  live.chat('lead1', { role: 'lead' })
  live.chat('worker', { launchedBy: 'lead1' })
  live.sent('1.1', '1.2', 'worker', live.start)
  await look()
  expect(asked('C1:9.9')).toMatchObject({ trust: 'hint', chat: 'lead1', trace: 'channel' })
  expect(asked('C2:9.9')).toMatchObject(NOBODY)

  live.chat('other')
  live.sent('2.1', '2.2', 'other', Date.now() - MINUTE)
  await look()
  expect(asked('C1:9.9')).toMatchObject(NOBODY)
})

test('an MR nobody wrote to people about is of the chat that reported it first, by repository', async () => {
  const mr = (repo: string): string => `https://gitlab.acme.dev/${repo}/-/merge_requests/77`
  live.chat('maker')
  live.chat('reviewer')
  live.chat('stranger')
  live.sent('1.1', '1.2', 'maker', live.start)
  live.report('reviewer', `reviewed ${mr('x/one')}`, live.start + 2 * MINUTE)
  live.report('maker', `opened ${mr('x/one')}`, live.start + MINUTE)
  live.report('stranger', 'see !78 and !77', live.start)
  await look()
  expect(asked('C1:9.9', mr('x/one'))).toMatchObject({ trust: 'hint', chat: 'maker' })
  inRoom('maker', '_all')
  live.db.exec(`UPDATE sessions SET last_activity_at = ${Date.now()}`)
  await look()
  expect(asked('C1:9.9', mr('x/one'))).toMatchObject({ trust: 'hint', chat: 'maker' })
  inRoom('maker', 'beta')
  live.db.exec(`UPDATE sessions SET last_activity_at = ${Date.now() + 1}`)
  await look()
  expect(asked('C2:9.9', mr('x/one'))).toMatchObject(NOBODY)
  expect(asked('C1:9.9', mr('x/two'))).not.toMatchObject({ trace: 'mr' })
  expect(asked('C1:9.9', 'and !78?')).not.toMatchObject({ trace: 'mr' })
})

/** A comment of a service comes in on a card of its own. */
function comes(channel: string, ts: string, permalink: string, source = 'Prices'): string {
  const card = { channel, ts, author: 'Ann', at: Date.now(), text: 'any news?', permalink, source }
  const row = { id: ts, kind: 'hq-intake', created_at: Date.now(), done_at: null }
  INBOX_CARDS.apply({ ...row, ref_id: JSON.stringify(card) }, tx)
  return String(tx.all('SELECT message_id FROM talks_line WHERE ts = ?', ts)[0]!.message_id)
}

test('a clickup comment is addressed by the chat that wrote in its task', async () => {
  live.chat('inner')
  live.chat('named')
  live.sent('1.1', '1.2', 'inner', live.start)
  live.sent('2.1', '2.2', 'named', live.start + MINUTE)
  // Orca+ files one task under either of its ids.
  live.db.exec(`UPDATE conversations SET key = 'clickup:86abc1' WHERE id = '1.1'`)
  live.db.exec(`UPDATE conversations SET key = 'clickup:DEV-7' WHERE id = '2.1'`)
  live.chat('mixed')
  live.sent('3.1', '3.2', 'mixed', live.start + MINUTE)
  live.db.exec(`UPDATE conversations SET key = 'clickup:DEV-9' WHERE id = '3.1'`)
  const task = (id: string) => `https://app.clickup.com/t/${id}`
  live.approvedInTask('DEV-7', task('86abc1'), live.start)
  live.approvedInTask('DEV-9', task('86abc3'), live.start)
  live.approvedInTask('DEV-9', task('86abc4'), live.start)
  await look()
  const at = (ts: string, id: string, source?: string) =>
    findAddress(tx, comes('clickup', ts, `${task(id)}?comment=5`, source))
  // `DEV-7` may be of another workspace too: what is filed under it is a guess about 86abc1.
  expect(at('comment:1', '86abc1')).toMatchObject({ trust: 'hint', chat: 'named', trace: 'thread' })
  expect(at('comment:2', 'DEV-7')).toMatchObject({ trust: 'exact', chat: 'named' })
  // A title may begin with the id of another task, and one short id may be of two tasks.
  expect(at('comment:3', '86abc2', 'DEV-7: Follow-up')).toMatchObject(NOBODY)
  expect(at('comment:4', '86abc3')).toMatchObject(NOBODY)
})

test('a comment on an MR is of the chat that reported the MR, and of its work when that is closed', async () => {
  const mr = (iid: number): string => `https://gitlab.com/acme/shop/-/merge_requests/${iid}`
  live.chat('maker')
  live.chat('gone', { closed: true })
  inRoom('maker', 'beta')
  live.report('maker', `opened ${mr(7)}`, live.start)
  live.report('gone', `opened ${mr(8)}`, live.start + 1)
  await look()
  const at = (note: number, iid: number) =>
    findAddress(tx, comes('gitlab', `note:${note}`, `${mr(iid)}#note_${note}`))
  expect(at(1, 7)).toMatchObject({ trust: 'hint', chat: 'maker', trace: 'mr' })
  expect(at(2, 8)).toMatchObject({ ...NOBODY, work: 'chat:gone', trace: 'mr' })
  expect(at(3, 9)).toMatchObject({ ...NOBODY, work: null })
})

test('a dead thread is answered by a send made in the DM after it, not before it', async () => {
  live.chat('gone', { closed: true })
  live.chat('writer')
  live.sent('1.1', '1.2', 'gone', live.start + MINUTE)
  live.sent('2.1', '2.2', 'writer', live.start + 2 * MINUTE)
  live.sent('3.1', '3.2', 'gone', live.start + MINUTE)
  live.sent('4.1', '4.2', 'writer', live.start)
  moveThread('1.1', 'D1')
  moveThread('2.1', 'D1')
  moveThread('3.1', 'D3')
  moveThread('4.1', 'D3')
  await look()
  expect(asked('D1:1.1')).toMatchObject({ trust: 'hint', chat: 'writer', trace: 'sent' })
  expect(asked('D3:3.1')).toMatchObject(NOBODY)
})

test("the owner's choice in a thread stands over a later send of a stranger, not of its own worker", async () => {
  live.chat('chosen-chat', { role: 'lead' })
  live.chat('worker', { launchedBy: 'chosen-chat' })
  live.chat('stranger')
  for (const [thread, writer] of [
    ['1.1', 'stranger'],
    ['2.1', 'worker']
  ] as const) {
    live.choice(thread, 'chosen-chat', live.start)
    live.sent(thread, `${thread}2`, writer, live.start + MINUTE)
  }
  await look()
  expect(asked('C1:1.1')).toMatchObject({ trust: 'hint', chat: 'chosen-chat' })
  expect(asked('C1:2.1')).toMatchObject({ chat: 'worker' })
})

test('an answer names the trace it was found by', async () => {
  live.chat('a')
  live.sent('1.1', '1.2', 'a', live.start)
  live.sent('5.1', '5.2', 'a', live.start)
  moveThread('5.1', 'D5', 'DEV-10001, https://gitlab.acme.dev/x/-/merge_requests/77')
  await look()
  const record = String(tx.all("SELECT id FROM message WHERE body LIKE 'DEV-10001%'")[0]!.id)
  const byRecord = { trust: 'exact', chat: 'a', record, askFirst: true }
  expect(asked('C1:1.1')).toMatchObject({ trace: 'thread', chat: 'a' })
  expect(asked('C1:8.8', 'what about DEV-10001')).toMatchObject({ ...byRecord, trace: 'task' })
  expect(asked('C1:8.8', 'please look at !77')).toMatchObject({ ...byRecord, trace: 'mr' })
  expect(asked('D5:8.8', 'thanks, and next?')).toMatchObject({ ...byRecord, trace: 'sent' })
  expect(asked('C9:8.8', 'DEV-1000 and !7')).toMatchObject(NOBODY)
})

test('a new message is answered once, an old one never', async () => {
  live.chat('a')
  live.sent('1.1', '1.2', 'a', live.start)
  asks('C1:1.1', 'long ago', live.start, 'old')
  await look()
  expect(firstAddress(tx, 'old')).toBeNull()

  asks('C1:1.1', 'just now', Date.now() + 1, 'new')
  await look()
  live.chat('a', { closed: true })
  live.db.exec(`UPDATE sessions SET last_activity_at = ${Date.now()}`)
  tx.put('message', 'new', { body: 'edited' })
  await look()
  expect(firstAddress(tx, 'new')).toMatchObject({ trust: 'exact', chat: 'a', trace: 'thread' })
  expect(findAddress(tx, 'new')).toMatchObject(NOBODY)
  expect(tx.all("SELECT 1 FROM event WHERE kind = 'address.found'")).toHaveLength(1)
})
