import { afterEach, beforeEach, expect, test } from 'vitest'
import type { SendReceipt } from '../parts/sending/fake-sender'
import { findAddress } from '../parts/address/find-address'
import { workContext } from '../parts/serve/work-context'
import { FakeWorld } from './fake-world'
import { Journey, TASK } from './journey'

/** Where one part leans on what another wrote. */
let world: FakeWorld
beforeEach(() => {
  world = new FakeWorld()
})
afterEach(() => world.remove())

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
  const helper = String(
    world.rows("SELECT session_id FROM dispatch_attempt WHERE task = 'helper'")[0]!.session_id
  )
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
