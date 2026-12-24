import { afterEach, beforeEach, expect, test } from 'vitest'
import { findAddress } from '../parts/address/find-address'
import { workContext } from '../parts/serve/work-context'
import { FakeWorld } from './fake-world'
import { Journey, TASK } from './journey'

/** What the parts do not do together yet. Each turns red the day it is mended: then drop the `.fails`. */
let world: FakeWorld
beforeEach(() => {
  world = new FakeWorld()
})
afterEach(() => world.remove())

test.fails('an answer to a letter OGE sent finds the chat that asked', async () => {
  const journey = new Journey(world)
  await journey.workStarts()
  const ask = journey.ask()
  const toolInput = { ...ask.toolInput, thread_ts: '5.5' }
  await world.door.ask({ ...ask, toolInput })
  await journey.ownerSaysYes()
  if (world.sender.letters.length !== 1) {
    return // not the gap this test is about: it passes, and `.fails` makes that red
  }
  await world.look()
  world.orca.db.exec(
    `INSERT INTO conversations VALUES ('5.5', 'slack:C1:5.5', 'x', 1);
     INSERT INTO conversation_messages (conversation_id, ts, direction, author_id, text, at, reader)
     VALUES ('5.5', '5.6', 'in', 'U1', 'ok', ${Date.now()}, 'slack-api')`
  )
  await world.look()
  expect(findAddress(world.tx, 'slack:C1:5.5#5.6').chat).toBe(journey.session)
})

test.fails('a chat OGE started is of its work before Orca+ knows it', async () => {
  world.writePlan('in work')
  world.orca.plan('W1', 'demo', null)
  await world.look()
  world.dispatcher.add({ id: TASK, work: 'W1', cwd: '/work/acme', brief: 'Lead the demo work' })
  await world.dispatcher.tick()
  await world.dispatcher.tick()
  const journey = new Journey(world)
  if (!journey.session || workContext(world.tx, 'W1', 'acme')?.state !== 'going') {
    return
  }
  await world.look()
  await world.door.ask(journey.ask())
  const [card] = world.door.cards()
  expect(card!.outside).toBe(false)
})
