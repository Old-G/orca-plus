import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { SendReceipt } from '../parts/sending/fake-sender'
import { findAddress } from '../parts/address/find-address'
import { wouldDo } from '../parts/dispatch/would-do'
import { workContext } from '../parts/serve/work-context'
import { findWork } from '../parts/serve/work-room'
import { FakeWorld } from './fake-world'
import { Journey, TASK } from './journey'

/** Where one part leans on what another wrote. */
let world: FakeWorld
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true })
  world = new FakeWorld()
})
afterEach(() => {
  world.remove()
  vi.useRealTimers()
})

const sessionOf = (task: string): string =>
  String(world.rows('SELECT session_id FROM dispatch_attempt WHERE task = ?', task)[0]!.session_id)

/** Ann writes in this thread; Orca+ read it, and OGE after it. */
async function annAnswers(thread: string): Promise<string> {
  const ts = `${Number(thread) + 1}`.padEnd(thread.length, '0')
  world.orca.db.exec(
    `INSERT INTO conversations VALUES ('${thread}', 'slack:C1:${thread}', 'x', 1);
     INSERT INTO conversation_messages (conversation_id, ts, direction, author_id, text, at, reader)
     VALUES ('${thread}', '${ts}', 'in', 'U1', 'ok', ${Date.now()}, 'slack-api')`
  )
  expect((await world.look()).errors).toEqual({})
  return `slack:C1:${thread}#${ts}`
}

test.each<[string, Record<string, string>, SendReceipt | null, string]>([
  ['in a thread', { thread_ts: '5.5' }, null, '5.5'],
  ['that began a thread', {}, { externalId: '1700000000.000100', url: null }, '1700000000.000100']
])(
  'an answer to a letter OGE sent finds the chat that asked: one %s',
  async (_name, place, receipt, thread) => {
    const journey = new Journey(world)
    await journey.workStarts()
    world.sender.receipt = receipt
    const ask = journey.ask()
    const { thread_ts: _, ...toolInput } = ask.toolInput
    await world.door.ask({ ...ask, toolInput: { ...toolInput, ...place } })
    await world.look()
    // Not sent yet, so no trace of the chat anywhere.
    expect(world.rows("SELECT * FROM works_trace WHERE record LIKE 'oge:%'")).toEqual([])
    await journey.ownerSaysYes()
    expect(world.sender.letters).toHaveLength(1)
    await world.look()
    expect(findAddress(world.tx, await annAnswers(thread))).toMatchObject({
      chat: journey.session,
      trust: 'exact',
      trace: 'thread'
    })
  }
)

test('a letter the owner found sent has its place too, one he found unsent has none', async () => {
  const journey = new Journey(world)
  await journey.workStarts()
  for (const [outcome, thread] of [
    ['sent', '5.5'],
    ['failed', '6.5']
  ] as const) {
    world.sender.mood = 'breaks after'
    const ask = { ...journey.ask(`Text for ${thread}`), requestId: thread }
    await world.door.ask({ ...ask, toolInput: { ...ask.toolInput, thread_ts: thread } })
    const [card] = world.door.cards()
    await world.door.decide(card!.id, { outcome: 'approved', by: 'owner', shown: card!.hash })
    expect(world.door.settle(card!.id, outcome, 'owner')).toMatchObject({ state: outcome })
  }
  await world.look()
  expect(world.rows("SELECT thread FROM works_trace WHERE record LIKE 'oge:%'")).toEqual([
    { thread: 'slack:C1:5.5' }
  ])
  expect(findAddress(world.tx, await annAnswers('5.5')).chat).toBe(journey.session)
})

test('a chat Orca+ listed first keeps what Orca+ knows and gets its work', async () => {
  world.writePlan('in work')
  world.orca.plan('W1', 'demo', null)
  // The window tells the conversation's id only when the chat is already gone.
  world.window.tellsSession = false
  world.dispatcher.add({ id: TASK, work: 'W1', cwd: '/work/acme', brief: 'Lead the demo work' })
  await world.dispatcher.tick()
  world.orca.chat('late', { address: 'other/late', role: 'review' })
  world.orca.db.exec("UPDATE sessions SET workspace = 'other' WHERE session_id = 'late'")
  await world.look()
  Object.assign(world.window.named(`${TASK}#1`), { sessionId: 'late', status: 'exited' })
  await world.dispatcher.tick()
  await world.look()
  expect(
    world.rows(
      `SELECT c.role, c.address, c.work_id, o.room FROM chat c JOIN works_origin o ON o.chat = c.id
       WHERE c.id = 'late'`
    )
  ).toEqual([{ role: 'review', address: 'other/late', work_id: 'W1', room: 'other' }])
})

test.each([
  ['later', 1000],
  ['in the same millisecond', 0],
  ['after the clock went back a little', -300]
])(
  'an answer goes to the chat whose letter left last, not to the one that asked last: %s',
  async (_name, between) => {
    const journey = new Journey(world)
    await journey.workStarts()
    world.dispatcher.add({ id: 'helper', parent: TASK, cwd: '/work/acme', brief: 'Help' })
    await world.dispatcher.tick()
    await world.dispatcher.tick()
    const helper = sessionOf('helper')
    const ask = journey.ask()
    const toolInput = { ...ask.toolInput, thread_ts: '5.5' }
    await world.door.ask({ ...ask, toolInput })
    vi.setSystemTime(Date.now() + 1000)
    await world.door.ask({
      ...ask,
      asker: helper,
      toolInput: { ...toolInput, text: 'From the helper' }
    })
    const start = Date.now() + 1000
    for (const [i, asker] of [helper, journey.session].entries()) {
      vi.setSystemTime(start + i * between)
      const card = world.door.cards().find((one) => one.asker === asker)!
      await world.door.decide(card.id, { outcome: 'approved', by: 'owner', shown: card.hash })
    }
    await world.look()
    // Why the times too: equal ones would leave the answer to the random ids.
    const [first, last] = [helper, journey.session].map((chat) =>
      Number(
        world.rows(
          "SELECT at FROM works_trace WHERE thread = 'slack:C1:5.5' AND chat = ?",
          chat
        )[0]!.at
      )
    )
    expect(last).toBeGreaterThan(first!)
    vi.setSystemTime(Date.now() + 1000)
    expect(findAddress(world.tx, await annAnswers('5.5')).chat).toBe(journey.session)
  }
)

test.each([
  ['cancelled', 'unknown to Orca+'],
  ['reported', 'unknown to Orca+'],
  ['cancelled', 'open in Orca+ before that'],
  ['reported', 'open in Orca+ before that'],
  ['cancelled', 'open in Orca+ after that'],
  ['reported', 'open in Orca+ after that']
] as const)('an answer to a worker that is %s and %s goes to its lead', async (how, listed) => {
  const journey = new Journey(world)
  await journey.workStarts()
  world.dispatcher.add({ id: 'helper', parent: TASK, cwd: '/work/acme', brief: 'Help' })
  await world.dispatcher.tick()
  await world.dispatcher.tick()
  const ask = journey.ask()
  const toolInput = { ...ask.toolInput, thread_ts: '5.5' }
  const helper = sessionOf('helper')
  await world.door.ask({ ...ask, asker: helper, toolInput })
  await journey.ownerSaysYes()
  const orcaLists = async (when: typeof listed): Promise<void> => {
    if (listed === when) {
      world.orca.chat(helper, { launchedBy: journey.session, at: Date.now() })
      await world.look()
    }
  }
  await orcaLists('open in Orca+ before that')
  if (how === 'cancelled') {
    world.dispatcher.cancel('helper')
  } else {
    world.dispatcher.report({ task: 'helper', attempt: 1 }, 'done', 'ok')
  }
  await world.dispatcher.tick()
  await world.look()
  await orcaLists('open in Orca+ after that')
  if (listed !== 'unknown to Orca+') {
    // What Orca+ says of the chat stays as Orca+ said it.
    expect(world.tx.get('chat', helper)).toMatchObject({ state: 'idle', closed_at: null })
  }
  expect(findAddress(world.tx, await annAnswers('5.5'))).toMatchObject({
    chat: journey.session,
    via: 'lead'
  })
})

test('a finished chat Orca+ still shows working is open for nobody', async () => {
  const journey = new Journey(world)
  await journey.workStarts()
  world.dispatcher.add({ id: 'helper', parent: TASK, cwd: '/work/acme', brief: 'Help' })
  await world.dispatcher.tick()
  await world.dispatcher.tick()
  const helper = sessionOf('helper')
  world.orca.chat('twin', { address: 'acme/twin', at: Date.now() - 1000 })
  world.orca.chat(helper, { address: 'acme/twin', at: Date.now() })
  world.orca.db.exec("UPDATE sessions SET state = 'working' WHERE address = 'acme/twin'")
  await world.look()
  const seen = () => ({
    open: wouldDo(world.tx).working.some(({ id }) => id === helper),
    work: findWork(world.tx, 'acme/twin', 'acme')?.work
  })
  expect(seen()).toEqual({ open: true, work: 'W1' })
  world.dispatcher.cancel('helper')
  expect(seen()).toEqual({ open: false, work: 'chat:twin' })
  await world.readAllAgain()
  expect(seen()).toEqual({ open: false, work: 'chat:twin' })
})

test('a chat OGE started is of its work before Orca+ knows it', async () => {
  world.writePlan('in work')
  world.orca.plan('W1', 'demo', null)
  await world.look()
  world.dispatcher.add({ id: TASK, work: 'W1', cwd: '/work/acme', brief: 'Lead the demo work' })
  world.dispatcher.add({ id: 'helper', parent: TASK, cwd: '/work/acme', brief: 'Help' })
  await world.dispatcher.tick()
  await world.dispatcher.tick()
  const journey = new Journey(world)
  const { session } = journey
  const helper = sessionOf('helper')
  // No look in between: the very write that names the chat gives it its work.
  await world.door.ask(journey.ask())
  expect(world.door.cards()).toMatchObject([{ asker: session, outside: false }])
  expect(workContext(world.tx, session, 'acme')).toMatchObject({
    work: 'W1',
    waits: [{ side: 'owner' }]
  })
  expect(workContext(world.tx, helper, 'acme')?.work).toBe('W1')

  // Orca+ lists the same chats now, and knows nothing of who started them or why.
  world.orca.chat(session, { address: 'acme/lead-demo', role: 'lead', at: Date.now() })
  world.orca.chat(helper, { at: Date.now() })
  await world.look()
  await world.look()
  expect(
    world.rows('SELECT id, address, host, work_id FROM chat WHERE id <> ? ORDER BY id', 's1')
  ).toEqual([
    { id: session, address: 'acme/lead-demo', host: 'orca', work_id: 'W1' },
    { id: helper, address: `acme/${helper}`, host: 'orca', work_id: 'W1' }
  ])
  const before = world.dump()
  await world.readAllAgain()
  await world.dispatcher.tick()
  expect(world.dump()).toEqual(before)
})
