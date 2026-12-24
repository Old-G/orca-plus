import { renameSync } from 'node:fs'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { FakeWindow } from '../host/fake-window'
import { firstAddress } from '../parts/address/address-store'
import { workContext } from '../parts/serve/work-context'
import { FakeWorld, type Service } from './fake-world'
import { failWrite, holdOrcaBase, writesOf, type Fault } from './faults'
import { ANSWER, Journey, QUESTION, TASK } from './journey'

let world: FakeWorld
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true })
  world = new FakeWorld()
})
afterEach(() => {
  world.remove()
  vi.useRealTimers()
})

const launches = (windows: FakeWindow[] = [world.window]): number =>
  windows.flatMap((window) => window.calls).filter((call) => call.startsWith('launch ')).length

/** One chat, one letter, a closed work, nobody left waiting; and nothing in Orca+ was passed over. */
async function expectClosed(journey: Journey, about = ''): Promise<void> {
  const said = world.window.sessions.get(journey.session) ?? []
  expect(
    {
      launches: launches(),
      letters: world.sender.letters.map((letter) => JSON.stringify(letter.toolInput)),
      told: said.some((text) => text.includes(QUESTION)),
      sends: world.rows("SELECT state FROM sending_request WHERE state <> 'failed'"),
      task: world.rows('SELECT state FROM dispatch_task WHERE id = ?', TASK),
      questions: world.dispatcher.questions(),
      work: workContext(world.tx, 'W1', 'acme')
    },
    about
  ).toMatchObject({
    launches: 1,
    letters: [expect.stringContaining(ANSWER)],
    told: true,
    sends: [{ state: 'sent' }],
    task: [{ state: 'done' }],
    questions: [],
    work: { state: 'done', step: { done: 1, total: 1 }, waits: [] }
  })
  const before = world.dump()
  await world.readAllAgain()
  expect(world.dump(), about).toEqual(before)
}

test.each(['slack', 'clickup'] as const)(
  'a repeated event changes nothing: %s',
  async (service: Service) => {
    const journey = new Journey(world, service)
    // Each step is done twice on the way, then the whole way once more.
    for (const step of journey.steps) {
      await step()
      await step()
    }
    await expectClosed(journey)
    const before = world.dump()
    await journey.run()
    world.orca.db.exec(
      "INSERT INTO inbox SELECT 'card-2', kind, ref_id, dedupe_key, created_at, done_at, done_action FROM inbox"
    )
    await world.readAllAgain()
    // The line only moves to the later card of the two, as a card raised again should have it.
    const after = JSON.parse(JSON.stringify(world.dump()).replaceAll('"card-2"', '"card-1"'))
    expect(after).toEqual(before)
    expect(world.sender.letters).toHaveLength(1)
  }
)

test('a busy base only delays: Orca+ holds its own', async () => {
  const journey = new Journey(world)
  await journey.workStarts()
  journey.message = world.annWrites('slack', QUESTION)
  const held = await holdOrcaBase(world, 2500)
  const look = await world.look()
  expect(look.complete).toBe(false)
  await held.freed
  expect((await world.look()).errors).toEqual({})
  expect(firstAddress(world.tx, journey.message)?.chat).toBe(journey.session)
  await journey.run(2)
  await expectClosed(journey)
}, 20_000)

test.each<[string, Fault]>([
  ['a busy base only delays: oge.db, at every write', 'busy'],
  ['a killed process goes on where it stopped: before each commit', 'killed before commit'],
  ['a killed process goes on where it stopped: after each commit', 'killed after commit']
])(
  '%s',
  async (_name, fault) => {
    const writes = await writesOf(world, () => new Journey(world).run())
    expect(writes.length).toBeGreaterThan(25)
    for (const at of writes) {
      world.remove()
      world = new FakeWorld()
      const journey = new Journey(world)
      const came = failWrite(world, at, fault)
      await journey.run().catch(() => {})
      expect(came(), `write ${at}`).toBe(true)
      if (fault === 'busy') {
        await journey.run()
        expect(world.sender.letters.length, `write ${at}`).toBeLessThanOrEqual(1)
      }
      // A send whose end was not written down is cleared up only at a start.
      world.restart()
      // A start written down and never made is known only by the window's silence, a minute later.
      await world.dispatcher.tick()
      vi.setSystemTime(Date.now() + 61_000)
      await journey.run()
      await expectClosed(journey, `write ${at}`)
    }
  },
  90_000
)

test.each(['does not answer', 'took its chats along'] as const)(
  'a closed Orca+ keeps the work: its window %s',
  async (how) => {
    const journey = new Journey(world)
    await journey.run(0, 4)
    const { session } = journey
    await world.dispatcher.tick()
    world.window.turn('demo#1', 'idle')
    await world.dispatcher.tick()
    const before = workContext(world.tx, 'W1', 'acme')

    renameSync(world.pulseDb, `${world.pulseDb}.gone`)
    if (how === 'does not answer') {
      world.window.failing.set('list', { times: Infinity })
    } else {
      world.window.named('demo#1').status = 'exited'
      world.window.failing.set('resume', { times: Infinity })
    }
    expect((await world.look()).complete).toBe(false)
    world.restart()
    expect(workContext(world.tx, 'W1', 'acme')).toEqual(before)
    expect(world.door.cards()).toHaveLength(1)
    await journey.ownerSaysYes()
    await journey.ownerSaysYes()
    expect(world.sender.letters).toHaveLength(1)
    world.dispatcher.tell(TASK, 'later', 'one more thing')
    await world.dispatcher.tick()
    expect(world.window.sessions.get(session)).not.toContain('one more thing')

    renameSync(`${world.pulseDb}.gone`, world.pulseDb)
    world.window.failing.clear()
    await world.dispatcher.tick()
    await world.dispatcher.tick()
    expect(world.window.sessions.get(session)!.join('\n')).toContain('one more thing')
    expect(journey.session).toBe(session)
    await journey.workCloses()
    await expectClosed(journey)
  }
)

test.each([1, 2, 3, 4, 5])('another window opens the same work: after step %i', async (after) => {
  const journey = new Journey(world)
  await journey.run(0, after)
  const { session } = journey
  const first = world.window
  const before = workContext(world.tx, 'W1', 'acme')

  world.openWindow(new FakeWindow('B', Date.now, first.sessions))
  world.dispatcher.tell(TASK, 'later', 'one more thing')
  await world.dispatcher.tick()
  expect(workContext(world.tx, 'W1', 'acme')).toEqual(before)
  expect(world.window.named('demo#1')).toMatchObject({
    sessionId: session,
    said: expect.arrayContaining(['one more thing'])
  })
  await journey.run(after)
  expect(journey.session).toBe(session)
  expect(launches([first, world.window])).toBe(1)
  expect(launches()).toBe(0)
  expect(world.sender.letters).toHaveLength(1)
  expect(workContext(world.tx, 'W1', 'acme')).toMatchObject({ state: 'done', waits: [] })
})
