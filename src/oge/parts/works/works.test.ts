import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { runPass } from '../../run/oge-pass'
import { OgeStore } from '../../store/oge-store'
import type { OgeTx } from '../../store/oge-tx'
import { guessLeadByName, liveChatOfWork } from './live-chat'
import { worksPart } from './part'
import { replacedBy } from './work-decisions'
import { leadsOfWork } from './work-leads'
import { workOfThread } from './work-threads'
import { MINUTE, WorksFixture } from './works-fixture'

let dir: string
let live: WorksFixture
let store: OgeStore
let tx: OgeTx

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'oge-works-'))
  mkdirSync(join(dir, 'runs'))
  live = new WorksFixture(join(dir, 'pulse.db'))
  store = new OgeStore(':memory:', [worksPart])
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
    parts: [worksPart]
  })
  expect(result.errors).toEqual({})
}
const workOf = (table: 'chat' | 'wait' | 'message', id: string) => tx.get(table, id)?.work_id
const viaOf = (chat: string) => tx.all('SELECT via FROM works_chat WHERE chat = ?', chat)[0]?.via

test('a chat knows its work from the plan, the launch or the lock', async () => {
  live.plan('W1', 'one', 'lead1', ['listed'])
  live.plan('W2', 'two', null)
  live.chat('lead1', { role: 'lead' })
  live.chat('listed')
  live.chat('worker', { launchedBy: 'lead1' })
  live.chat('helper', { launchedBy: 'worker' })
  live.chat('too-deep', { launchedBy: 'helper' })
  live.chat('next', { continues: 'listed' })
  live.chat('locked', { launchedBy: 'lead1' })
  live.lock('two', 'A1', 'locked')
  live.chat('alone')
  live.chat('alone-next', { continues: 'alone' })
  await look()
  const found = ['lead1', 'listed', 'worker', 'helper', 'too-deep', 'next', 'locked', 'alone']
  expect(found.map((chat) => [chat, workOf('chat', chat), viaOf(chat)])).toEqual([
    ['lead1', 'W1', 'lead'],
    ['listed', 'W1', 'plan'],
    ['worker', 'W1', 'launch'],
    ['helper', 'W1', 'launch'],
    ['too-deep', 'chat:too-deep', 'own'],
    ['next', 'W1', 'handoff'],
    ['locked', 'W2', 'lock'],
    ['alone', 'chat:alone', 'own']
  ])
  expect(workOf('chat', 'alone-next')).toBe('chat:alone')
})

test('a renamed plan keeps its work and its chats', async () => {
  live.plan('W1', 'one', 'lead1')
  live.chat('lead1', { role: 'lead' })
  await look()
  live.db.exec("UPDATE works SET title = 'Renamed' WHERE key = 'one'")
  await look()
  expect(tx.get('work', 'W1')).toMatchObject({ title: 'Renamed' })
  expect(workOf('chat', 'lead1')).toBe('W1')
})

test('a work remembers its former leads', async () => {
  live.plan('W1', 'one', 'a')
  live.chat('a', { role: 'lead', closed: true })
  live.chat('b', { role: 'lead', at: live.start + MINUTE })
  await look()
  live.handover('a', 'b', Date.now())
  live.plan('W1', 'one', 'b')
  await look()
  expect(leadsOfWork(tx, 'W1').map(({ chat }) => chat)).toEqual(['b', 'a'])
  expect(leadsOfWork(tx, 'W1')[0]?.until).toBeNull()
  expect(leadsOfWork(tx, 'W1')[1]?.until).toEqual(expect.any(Number))
  expect(workOf('chat', 'a')).toBe('W1')
  expect(liveChatOfWork(tx, 'W1', { chat: 'a' })).toEqual({ chat: 'b', via: 'successor' })
})

test('a lead that got its work back is the current one', async () => {
  live.plan('W1', 'one', 'a')
  live.chat('a', { role: 'lead' })
  live.chat('b', { role: 'lead' })
  live.handover('a', 'b', live.start + MINUTE)
  await look()
  live.db.exec('DELETE FROM lead_handovers')
  live.handover('b', 'a', Date.now())
  await look()
  expect(leadsOfWork(tx, 'W1').map(({ chat }) => chat)).toEqual(['a', 'b'])
  expect(liveChatOfWork(tx, 'W1', { chat: 'b' })?.chat).toBe('a')
  expect(liveChatOfWork(tx, 'W1', { chat: 'a' })?.chat).toBe('a')
})

test('a thread remembers its work, not a closed chat', async () => {
  live.plan('W1', 'one', 'lead1')
  live.chat('lead1', { role: 'lead' })
  live.chat('worker', { launchedBy: 'lead1', closed: true })
  live.sent('1.1', '1.2', 'worker', live.start + MINUTE)
  live.sent('2.1', '2.2', null, live.start)
  await look()
  const work = workOfThread(tx, 'slack:C1:1.1')
  expect(work).toBe('W1')
  expect(workOf('message', 'slack:C1:1.1#1.2')).toBe('W1')
  expect(workOf('message', 'slack:C1:2.1#2.2')).toBe('thread:slack:C1:2.1')
  expect(liveChatOfWork(tx, work, { chat: 'worker' })).toEqual({ chat: 'lead1', via: 'lead' })
})

test('two open leads of one name offer neither', async () => {
  live.plan('W1', 'one', 'old')
  live.chat('old', { address: 'acme/lead-new-shop-page', role: 'lead', closed: true })
  live.chat('x', { address: 'acme/lead-new-shop-page', role: 'lead' })
  await look()
  expect(liveChatOfWork(tx, 'W1')?.chat).toBe('x')
  expect(guessLeadByName(tx, 'acme/lead-new-shop-page')).toBe('x')
  live.chat('y', { address: 'acme/lead-new-shop-page', role: 'lead', at: Date.now() })
  await look()
  expect(liveChatOfWork(tx, 'W1')).toBeNull()
  expect(guessLeadByName(tx, 'acme/lead-new-shop-page')).toBeNull()
})

test('a newer decision replaces the older one', async () => {
  const at = (n: number) => live.start + n * MINUTE
  live.decision('d1', 'Invoices leave on Monday morning', at(1))
  live.decision('d2', 'Invoices get a new logo', at(2))
  live.decision('d3', 'Invoices leave on Friday instead of Monday morning', at(3))
  live.decision('d4', 'Friday instead of Monday morning: invoices leave', at(4), 'other')
  live.chat('chat-one-id')
  live.chat('chat-two-id')
  live.choice('1.1', 'chat-one-id', at(1))
  live.choice('1.1', 'chat-two-id', at(2))
  live.choice('2.1', 'chat-one-id', at(3))
  await look()
  expect(['d1', 'd2', 'd3', 'd4'].map((id) => replacedBy(tx, id))).toEqual(['d3', null, null, null])
  const choice = (thread: string, n: number) => `choice:slack:C1:${thread}:${at(n)}`
  expect(replacedBy(tx, choice('1.1', 1))).toBe(choice('1.1', 2))
  expect(replacedBy(tx, choice('1.1', 2))).toBeNull()
  expect(replacedBy(tx, choice('2.1', 3))).toBeNull()
})

test('what a chat did for its former work stays with that work', async () => {
  live.plan('W1', 'one', null)
  live.plan('W2', 'two', null)
  live.chat('c')
  live.lock('one', 'A1', 'c')
  live.sent('1.1', '1.2', 'c', live.start + MINUTE)
  live.wait('w1', 'c')
  await look()
  live.lock('two', 'B1', 'c', Date.now())
  live.wait('w2', 'c', Date.now())
  await look()
  expect(workOf('chat', 'c')).toBe('W2')
  expect(workOf('message', 'slack:C1:1.1#1.2')).toBe('W1')
  expect(workOfThread(tx, 'slack:C1:1.1')).toBe('W1')
  expect([workOf('wait', 'w1'), workOf('wait', 'w2')]).toEqual(['W1', 'W2'])
})

test('both works of a chat seen for the first time keep their own records', async () => {
  live.plan('W1', 'one', null)
  live.plan('W2', 'two', null)
  live.chat('c')
  live.lock('one', 'A1', 'c', live.start)
  live.lock('two', 'B1', 'c', live.start + 10 * MINUTE)
  live.wait('w1', 'c', live.start + MINUTE)
  live.wait('w2', 'c', live.start + 11 * MINUTE)
  live.sent('1.1', '1.2', 'c', live.start + MINUTE)
  await look()
  expect([workOf('wait', 'w1'), workOf('wait', 'w2')]).toEqual(['W1', 'W2'])
  expect(workOf('message', 'slack:C1:1.1#1.2')).toBe('W1')
  expect(workOfThread(tx, 'slack:C1:1.1')).toBe('W1')
})

test('the work the owner chose for a send outranks the work of the chat that sent it', async () => {
  live.plan('W1', 'one', 'lead-one-id')
  live.plan('W2', 'two', 'lead-two-id')
  live.chat('lead-one-id', { role: 'lead' })
  live.chat('lead-two-id', { role: 'lead' })
  live.approved('d1', '1.1', '1.2', 'lead-one-id', 'lead-two-id', live.start + MINUTE)
  live.wait('w1', 'lead-one-id', live.start + MINUTE, 'yes-d1')
  await look()
  expect(workOf('wait', 'w1')).toBe('W2')
  expect(workOf('message', 'slack:C1:1.1#1.2')).toBe('W2')
  expect(tx.get('approval', 'd1')?.work_id).toBe('W2')
  expect(workOfThread(tx, 'slack:C1:1.1')).toBe('W2')
  expect(workOf('chat', 'lead-one-id')).toBe('W1')
})

test('a chat given to another lead works for that lead from then on', async () => {
  live.plan('W1', 'one', 'lead1', ['worker'])
  live.plan('W2', 'two', 'lead2')
  live.plan('W3', 'three', 'lead3')
  live.chat('lead1', { role: 'lead' })
  live.chat('lead2', { role: 'lead' })
  live.chat('lead3', { role: 'lead' })
  live.chat('worker', { launchedBy: 'lead1' })
  live.move('worker', 'lead2', live.start + 10 * MINUTE)
  live.move('worker', 'lead3', live.start + 20 * MINUTE)
  live.move('worker', null, live.start + 30 * MINUTE)
  for (const n of [1, 11, 21, 31]) {
    live.wait(`w${n}`, 'worker', live.start + n * MINUTE)
  }
  await look()
  expect([1, 11, 21, 31].map((n) => workOf('wait', `w${n}`))).toEqual([
    'W1',
    'W2',
    'W3',
    'chat:worker'
  ])
  expect(workOf('chat', 'worker')).toBe('chat:worker')
})

test('a chat taken off a plan keeps there what it did for it', async () => {
  live.plan('W1', 'one', 'lead1')
  live.plan('W2', 'two', null, ['helper'])
  live.chat('lead1', { role: 'lead' })
  live.chat('helper', { launchedBy: 'lead1' })
  live.wait('w1', 'helper')
  await look()
  expect(workOf('wait', 'w1')).toBe('W2')
  live.plan('W2', 'two', null)
  live.wait('w2', 'helper', Date.now())
  await look()
  expect(workOf('chat', 'helper')).toBe('W1')
  expect([workOf('wait', 'w1'), workOf('wait', 'w2')]).toEqual(['W2', 'W1'])
})

test('a choice outlives its event', async () => {
  live.chat('chat-one-id')
  live.choice('1.1', 'chat-one-id', live.start, 'binding')
  await look()
  expect(workOfThread(tx, 'slack:C1:1.1')).toBe('chat:chat-one-id')
})

test('the stored link of a thread follows its newest trace', async () => {
  live.plan('W1', 'one', 'a')
  live.plan('W2', 'two', 'b')
  live.chat('a', { role: 'lead' })
  live.chat('b', { role: 'lead' })
  const linked = () =>
    tx.all("SELECT to_id FROM link WHERE from_type = 'thread' AND rel = 'belongs_to'")
  live.sent('1.1', '1.2', 'a', live.start + MINUTE)
  live.sent('1.1', '1.3', 'b', live.start + 2 * MINUTE)
  await look()
  expect(linked()).toEqual([{ to_id: 'W2' }])
  live.sent('1.1', '1.4', 'a', Date.now())
  await look()
  expect(linked()).toEqual([{ to_id: 'W1' }])
})

test('an exact record corrects a guess, also in what was already written', async () => {
  live.plan('W1', 'one', 'lead1')
  live.plan('W2', 'two', null)
  live.chat('lead1', { role: 'lead' })
  live.chat('worker', { launchedBy: 'lead1' })
  live.chat('alone')
  live.wait('w1', 'worker')
  live.wait('w2', 'alone')
  await look()
  expect([workOf('wait', 'w1'), workOf('wait', 'w2')]).toEqual(['W1', 'chat:alone'])
  live.lock('two', 'B1', 'worker', Date.now())
  live.lock('two', 'B2', 'alone', Date.now())
  await look()
  expect([workOf('wait', 'w1'), workOf('wait', 'w2')]).toEqual(['W2', 'W2'])
})

test('a pass over an unchanged base writes nothing', async () => {
  live.plan('W1', 'one', 'lead1', ['worker'])
  live.chat('lead1', { role: 'lead' })
  live.chat('worker', { launchedBy: 'lead1' })
  live.sent('1.1', '1.2', 'worker', live.start)
  live.decision('d1', 'Invoices leave on Monday', live.start)
  await look()
  const events = () => tx.all('SELECT MAX(seq) AS n FROM event')[0]?.n
  const settled = events()
  await look()
  await look()
  expect(events()).toBe(settled)
})
