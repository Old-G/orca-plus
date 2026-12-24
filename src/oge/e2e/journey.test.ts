import { afterEach, beforeEach, expect, test } from 'vitest'
import { firstAddress } from '../parts/address/address-store'
import { workContext } from '../parts/serve/work-context'
import { talkOfMessage } from '../parts/talks/talk-store'
import { FakeWorld } from './fake-world'
import { ANSWER, Journey, QUESTION, TASK } from './journey'

let world: FakeWorld
beforeEach(() => {
  world = new FakeWorld()
})
afterEach(() => world.remove())

test.each(['slack', 'clickup'] as const)(
  'a message becomes a closed work end to end: %s',
  async (service) => {
    const journey = new Journey(world, service)
    await journey.workStarts()
    const chat = journey.session
    expect(workContext(world.tx, 'W1', 'acme')).toMatchObject({
      state: 'going',
      step: { done: 0, total: 1 },
      lead: { chat }
    })

    await journey.messageComes()
    expect(firstAddress(world.tx, journey.message)).toMatchObject({
      trust: 'exact',
      chat,
      work: 'W1',
      trace: 'thread'
    })
    // Only Slack lines are folded into cards; a ClickUp comment is a message with an address.
    expect(talkOfMessage(world.tx, journey.message)?.unread).toBe(
      service === 'slack' ? true : undefined
    )

    await journey.ownerPassesItOn()
    expect(world.window.named('demo#1').said.at(-1)).toBe(QUESTION)
    expect(talkOfMessage(world.tx, journey.message)?.unread ?? false).toBe(false)

    const card = await journey.chatAnswers()
    expect(card.state).toBe('card')
    expect(world.sender.letters).toHaveLength(0)
    expect(workContext(world.tx, 'W1', 'acme')!.waits).toEqual([
      expect.objectContaining({ side: 'owner', what: expect.stringContaining(ANSWER) })
    ])

    await journey.ownerSaysYes()
    expect(world.sender.letters.map((letter) => JSON.stringify(letter.toolInput))).toEqual([
      expect.stringContaining(ANSWER)
    ])

    await journey.workCloses()
    expect(workContext(world.tx, 'W1', 'acme')).toMatchObject({
      state: 'done',
      step: { done: 1, total: 1, open: [] },
      waits: []
    })
    expect(world.rows('SELECT state FROM dispatch_task WHERE id = ?', TASK)).toEqual([
      { state: 'done' }
    ])
    expect(world.dispatcher.questions()).toEqual([])
    expect(world.window.calls.filter((call) => call.startsWith('launch '))).toHaveLength(1)
  }
)
