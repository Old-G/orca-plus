import { afterEach, beforeEach, expect, test } from 'vitest'
import { FakeWindow } from '../../host/fake-window'
import { OgeStore } from '../../store/oge-store'
import { Dispatcher } from './dispatcher'
import { dispatchPart } from './part'

const MINUTE = 60_000
let now: number
let store: OgeStore
let window: FakeWindow
let plan: string
let dispatcher: Dispatcher

const start = (): Dispatcher =>
  new Dispatcher(store, window, {
    diffOf: async (cwd) => `diff of ${cwd}`,
    planMark: () => plan
  })

beforeEach(() => {
  now = 1_000_000_000
  plan = 'v1'
  store = new OgeStore(':memory:', [dispatchPart])
  Object.assign(store.as('dispatch'), { now: () => now })
  window = new FakeWindow('A', () => now)
  dispatcher = start()
})
afterEach(() => store.close())

async function tick(minutes = 0): Promise<void> {
  now += minutes * MINUTE
  await dispatcher.tick()
}
const add = (id: string, parent?: string): void =>
  dispatcher.add({ id, parent, cwd: `/work/${id}`, brief: `Do ${id}`, planPath: '/runs/plan.md' })
const count = (command: string): number =>
  window.calls.filter((call) => call.startsWith(`${command} `)).length
const working = (): number =>
  [...window.chats.values()].filter((chat) => chat.status === 'working').length
const asked = (): string[] => dispatcher.questions().map(({ id }) => id.split(':')[0]!)
const attempt = (task: string, n = 1) => ({ task, attempt: n })
const red = (task: string, n: number, run: string, why = run) =>
  dispatcher.check(attempt(task, n), { run, name: 'tests', green: false, why })

test('no more than eight chats work at once', async () => {
  Array.from({ length: 10 }, (_, i) => add(`t${i}`))
  await tick()
  expect(working()).toBe(8)
  window.turn('t0#1', 'idle')
  await tick(1)
  expect(working()).toBe(8)
  expect(() => window.named('t8#1')).not.toThrow()
  // A letter to an idle chat makes it work too, so it waits for a place like everyone else.
  expect(dispatcher.tell('t0', 'l1', 'go on')).toBe(true)
  await tick(1)
  expect(window.named('t0#1').said).toHaveLength(1)
  window.turn('t1#1', 'idle')
  await tick(1)
  expect(window.named('t0#1').said.at(-1)).toBe('go on')
  expect(working()).toBe(8)
})

test('a start with an unknown end does not give two chats', async () => {
  add('a')
  window.failing.set('launch', { times: 1, late: true })
  await tick()
  dispatcher = start()
  await tick(1)
  await tick(5)
  expect(count('launch')).toBe(1)
  expect(dispatcher.report(attempt('a'), 'done', 'ok')).toBe('accepted')
})

test('a silent chat is not a dead chat', async () => {
  add('lead')
  add('a', 'lead')
  await tick()
  for (let i = 0; i < 8; i++) {
    await tick(15)
  }
  expect(count('launch')).toBe(2)
  expect(count('stop') + count('resume')).toBe(0)
  expect(asked()).toEqual(['silent'])
  // The window goes away and comes back empty-handed: still no proof.
  window.failing.set('list', { times: 2 })
  await tick(15)
  await tick(15)
  expect(count('launch')).toBe(2)
  window.turn('lead#1', 'working')
  window.named('a#1').screen = 'one more line'
  await tick(1)
  await tick(15)
  expect(asked()).toEqual([])
})

test('silence is checked before a replacement starts', async () => {
  window.tellsSession = false
  add('lead')
  add('a', 'lead')
  await tick()
  await tick(21)
  expect(count('read')).toBe(2)
  expect(count('launch')).toBe(2)
  window.named('a#1').status = 'exited'
  await tick(1)
  expect(window.calls.filter((call) => call.startsWith('launch a'))).toEqual([
    'launch a#1',
    'launch a#2'
  ])
})

test('three failed starts stop the row', async () => {
  add('a')
  window.failing.set('launch', { times: 9 })
  for (let i = 0; i < 9; i++) {
    await tick(2)
  }
  expect(count('launch')).toBe(3)
  expect(asked()).toEqual(['start'])
  window.failing.clear()
  dispatcher.reply(dispatcher.questions()[0]!.id, 'the folder is back')
  await tick()
  expect(window.named('a#4').said[0]).toContain('the folder is back')
  expect(asked()).toEqual([])
})

test('a chat that dies in every first turn stops the row too', async () => {
  add('a')
  await tick()
  for (let i = 0; i < 6; i++) {
    const chat = [...window.chats.values()].find(({ status }) => status === 'working')
    if (chat) {
      chat.status = 'exited'
    }
    await tick(1)
  }
  expect(count('launch') + count('resume')).toBe(3)
  expect(asked()).toEqual(['start'])
})

test('the third failure leaves a note', async () => {
  add('lead')
  add('a', 'lead')
  await tick()
  red('a', 1, 'r1', 'port is taken')
  expect(red('a', 1, 'r1')).toBe('repeat')
  red('a', 1, 'r2', 'port is taken again')
  dispatcher.check(attempt('a'), { run: 'g', name: 'tests', green: true, why: '' })
  red('a', 1, 'r3', 'wrong date')
  red('a', 1, 'r4', 'wrong zone')
  await tick()
  expect(window.named('a#1').said).toHaveLength(1)
  red('a', 1, 'r5', 'wrong year')
  await tick()
  expect(window.named('a#1').said.at(-1)).toContain('leave a note')
  const note = store.as('t').all("SELECT note FROM dispatch_task WHERE id = 'a'")[0]!.note
  expect(note).toContain('wrong date')
  expect(note).toContain('wrong year')
  expect(note).not.toContain('port')
})

test('the fifth failure starts a fresh chat with the note', async () => {
  add('lead')
  add('a', 'lead')
  await tick()
  for (let i = 1; i <= 5; i++) {
    red('a', 1, `r${i}`, `reason ${i}`)
    if (i === 3) {
      dispatcher.note(attempt('a'), 'tried the cache, it was not the cache')
    }
  }
  window.failing.set('stop', { times: 1 })
  await tick()
  // The old chat did not stop, so the new one must not start beside it.
  expect(count('launch')).toBe(2)
  await tick()
  expect(() => window.named('a#1')).toThrow()
  const [prompt] = window.named('a#2').said
  for (const part of ['Do a', 'reason 1', 'reason 5', 'not the cache', 'diff of /work/a']) {
    expect(prompt).toContain(part)
  }
  for (let i = 6; i <= 10; i++) {
    red('a', 2, `r${i}`)
  }
  await tick()
  expect(count('launch')).toBe(3)
  expect(asked()).toEqual(['check'])
})

test('only one final report per attempt', async () => {
  add('lead')
  add('a', 'lead')
  await tick()
  expect(dispatcher.report(attempt('a'), 'done', 'first')).toBe('accepted')
  expect(dispatcher.report(attempt('a'), 'failed', 'second')).toBe('repeat')
  await tick()
  await tick()
  const heard = window.named('lead#1').said.filter((text) => text.includes('a is done'))
  expect(heard).toEqual(['a is done: first'])
})

test('a chat is not done while a letter to it is unread', async () => {
  add('a')
  await tick()
  dispatcher.tell('a', 'l1', 'also the second file')
  expect(dispatcher.report(attempt('a'), 'done', 'ok')).toBe('unread')
  await tick()
  expect(dispatcher.report(attempt('a'), 'done', 'ok')).toBe('accepted')
  expect(dispatcher.tell('a', 'l2', 'too late')).toBe(false)
})

test('a late report of an old attempt does not close the new one', async () => {
  add('lead')
  add('a', 'lead')
  await tick()
  for (let i = 1; i <= 5; i++) {
    red('a', 1, `r${i}`)
  }
  expect(dispatcher.report(attempt('a', 1), 'done', 'old')).toBe('late')
  await tick()
  expect(dispatcher.report(attempt('a', 1), 'done', 'old')).toBe('late')
  expect(red('a', 1, 'r9')).toBe('late')
  expect(dispatcher.report(attempt('a', 2), 'done', 'new')).toBe('accepted')
})

test('a chat tree is two levels deep at most', () => {
  add('lead')
  add('worker', 'lead')
  expect(() => add('helper', 'worker')).toThrow('ask its lead lead')
  expect(() => add('orphan', 'nobody')).toThrow('no lead')
})

test('an idle chat sleeps and wakes without loss', async () => {
  add('lead')
  await tick()
  window.turn('lead#1', 'idle').background = true
  await tick(6)
  expect(count('stop')).toBe(0)
  window.named('lead#1').background = false
  await tick(6)
  expect(count('stop')).toBe(1)
  expect(() => window.named('lead#1')).toThrow()
  dispatcher.tell('lead', 'l1', 'one')
  dispatcher.tell('lead', 'l2', 'two')
  dispatcher.tell('lead', 'l1', 'one')
  window.failing.set('resume', { times: 1 })
  await tick(1)
  await tick(1)
  expect(window.named('lead#1').said.slice(1)).toEqual(['one', 'two'])
  expect(count('launch')).toBe(1)
})

test('a worker that ends its turn silently is reminded once, then its lead is asked', async () => {
  add('lead')
  add('a', 'lead')
  await tick()
  window.turn('a#1', 'idle')
  await tick(6)
  await tick()
  expect(window.named('a#1').said.at(-1)).toContain('without a final report')
  window.turn('a#1', 'idle')
  await tick(6)
  expect(asked()).toEqual(['quiet'])
  await tick()
  expect(window.named('lead#1').said.at(-1)).toContain('Question on a')
})

test('the answer to a blocked chat waits for a place', async () => {
  Array.from({ length: 9 }, (_, i) => add(`t${i}`))
  await tick()
  window.turn('t0#1', 'blocked')
  await tick(1)
  expect(working()).toBe(8)
  dispatcher.reply('blocked:t0#1', 'yes')
  await tick()
  expect(count('answer')).toBe(0)
  window.turn('t1#1', 'idle')
  await tick()
  expect(window.named('t0#1').said.at(-1)).toBe('answer: yes')
  expect(working()).toBe(8)
})

test('a lead keeps its chat', async () => {
  add('lead')
  await tick()
  const lead = window.turn('lead#1', 'working')
  lead.contextTokens = 240_000
  await tick(1)
  expect(lead.said.at(-1)).toContain('up to date')
  dispatcher.tell('lead', 'news', 'a worker is done')
  window.turn('lead#1', 'idle')
  await tick(1)
  // The plan is not written down yet: nothing is compacted.
  expect(lead.said).not.toContain('/compact')
  expect(asked()).toEqual(['step'])
  plan = 'v2'
  await tick(1)
  expect(lead.said.at(-1)).toBe('/compact')
  window.turn('lead#1', 'idle').contextTokens = 30_000
  await tick(1)
  expect(lead.said.at(-1)).toContain('Read the plan /runs/plan.md again')
  window.turn('lead#1', 'idle')
  await tick(1)
  expect(lead.said.at(-1)).toBe('a worker is done')
  for (let i = 1; i <= 5; i++) {
    red('lead', 1, `r${i}`)
  }
  lead.status = 'idle'
  dispatcher.reply(dispatcher.questions()[0]!.id, 'try the other way')
  await tick(1)
  expect(lead.said.at(-1)).toBe('try the other way')
  expect(count('launch')).toBe(1)
})

test('a lead whose process went in the middle of the steps still reads the plan again', async () => {
  add('lead')
  await tick()
  window.turn('lead#1', 'working').contextTokens = 240_000
  await tick(1)
  window.turn('lead#1', 'idle')
  await tick(1)
  dispatcher.tell('lead', 'news', 'a worker is done')
  window.named('lead#1').status = 'exited'
  await tick(1)
  expect(window.named('lead#1').said.at(-1)).toContain('Read the plan')
  window.turn('lead#1', 'idle')
  await tick(1)
  expect(window.named('lead#1').said.at(-1)).toBe('a worker is done')
})

test('another window goes on with the same conversations', async () => {
  add('lead')
  add('a', 'lead')
  await tick()
  window.turn('lead#1', 'idle')
  await tick(1)
  window = new FakeWindow('B', () => now, window.sessions)
  dispatcher = start()
  dispatcher.tell('lead', 'l1', 'hello')
  await tick(1)
  expect(window.named('lead#1').said).toEqual([expect.stringContaining('Do lead'), 'hello'])
  expect(window.named('a#1').said.at(-1)).toContain('go on')
  expect(count('launch')).toBe(0)
})

test('only a fake window is let in', () => {
  const real = { ...window, name: 'orca' } as unknown as FakeWindow
  expect(
    () => new Dispatcher(store, real, { diffOf: async () => '', planMark: () => null })
  ).toThrow('only in a fake window')
})
