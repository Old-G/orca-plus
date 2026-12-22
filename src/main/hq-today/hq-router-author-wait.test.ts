import { expect, it, onTestFinished, vi } from 'vitest'
import { hqIntakeBellItem, hqIntakeKey, type HqIntake } from '../../shared/hq-slack-intake'
import { applyNoChat, provideHqRouterNoChat } from './hq-router-fallback'
import { hqRouterLogKey } from './hq-intake-close-route'
import type { HqSlackIntakeDeps } from './hq-slack-intake'
import { desk, said } from './hq-router-test-desk'
import { card, registerRouterWorld, poll, world } from './hq-router-test-world'

registerRouterWorld()

/** Two messages in a row of one author; `round` is a poll that reads and saves the open cards. */
function twoInARow() {
  const w = world()
  const d = desk(w)
  const deps = w.deps()
  const first = card({ ts: '1.001' })
  const second = card({ ts: '1.002', text: 'And the totals too' })
  const log: string[] = []
  const round = async (...news: HqIntake[]) => {
    const cards = new Map([...d.cards(), ...news].map((one) => [hqIntakeKey(one), one]))
    const raised = d.cards().map(hqIntakeKey)
    await poll(deps, cards, raised, log)
    for (const one of cards.values()) {
      const row = d.row(one.ts)
      if (!row) {
        d.add(one)
        continue
      }
      w.runtime.pulseSetInboxCard(row.id, {
        title: row.title,
        body: row.body,
        refId: hqIntakeBellItem(one).refId ?? null
      })
    }
  }
  const at = (ts: string) => d.cards().find((one) => one.ts === ts)
  return { w, d, first, second, round, at, log }
}

it('a message written while the first is still in delivery joins its HQ chat once it is known', async () => {
  const { w, d, first, second, round, at, log } = twoInARow()
  w.state.answer = 'pending'
  await round(first)
  await round(second)
  await round()
  // The chat was only just opened: nothing starts and nothing is asked of the owner.
  expect(w.launched).toEqual(['chat-0'])
  expect(w.submitted).toEqual(['chat-0'])
  expect(at('1.002')?.noChat).toMatchObject({ pick: 'hq', wait: true })
  expect(at('1.002')?.noChat?.stop).toBeUndefined()
  expect(log.filter((line) => line.includes('an earlier message'))).toHaveLength(1)

  // Its session shows up while the first message is still queued.
  w.openHq('chat-0')
  await round()
  await round()
  expect(w.launched).toEqual(['chat-0'])
  expect(w.submitted).toEqual(['chat-0', 'chat-0'])
  expect(at('1.002')).toMatchObject({ deliveryPending: true })
  expect(at('1.002')?.noChat?.wait).toBeUndefined()

  await d.settle('accepted')
  await round()
  expect([at('1.001')?.sent?.chat, at('1.002')?.sent?.chat]).toEqual(['chat-0', 'chat-0'])
  expect(w.submitted).toEqual(['chat-0', 'chat-0'])
})

it('a first message taken at once holds the second only until its chat shows up', async () => {
  const { w, first, second, round, at } = twoInARow()
  await round(first)
  await round(second)
  expect(w.launched).toEqual(['chat-0'])
  expect(at('1.002')?.noChat?.wait).toBe(true)
  w.openHq('chat-0')
  await round()
  expect(at('1.002')?.sent?.chat).toBe('chat-0')
  expect(w.launched).toEqual(['chat-0'])
  expect(w.submitted).toEqual(['chat-0', 'chat-0'])
})

it.each([
  ['gives it back', false],
  ['closes', false],
  ['closes', true],
  ['never shows up', false],
  ['never shows up', true]
])(
  'the second message is not lost when the first chat %s (direct request: %s)',
  async (what, directRequest) => {
    const { w, d, round, at, ...two } = twoInARow()
    const [first, second] = [two.first, two.second].map((one) => ({
      ...one,
      ...(directRequest ? { directRequest, via: 'mention' as const } : {})
    }))
    w.state.answer = 'pending'
    await round(first)
    await round(second)
    expect(w.launched).toEqual(['chat-0'])
    w.state.answer = 'accepted'
    if (what === 'gives it back') {
      await d.settle('rejected')
    } else if (what === 'closes') {
      w.openHq('chat-0', 'closed')
    } else {
      vi.setSystemTime(Date.now() + 16 * 60_000)
    }
    await round()
    await round()
    expect(w.submitted).toEqual(['chat-0', 'chat-1'])
    expect(at('1.002')).toMatchObject({ sent: { chat: 'chat-1' } })
    expect(at('1.002')?.noChat?.wait).toBeUndefined()
  }
)

it("another author and another room's message do not wait", async () => {
  const { w, first, second, round } = twoInARow()
  w.state.answer = 'pending'
  await round(first)
  await round({ ...second, authorSlackId: 'U200' })
  expect(w.submitted).toEqual(['chat-0', 'chat-1'])
})

it('a comment read only once does not wait: nothing would call again', async () => {
  const { w, first, second } = twoInARow()
  w.state.answer = 'pending'
  const cards = new Map([first, second].map((one) => [hqIntakeKey(one), one]))
  await applyNoChat(
    cards,
    new Map(),
    new Set(),
    w.deps(),
    undefined,
    undefined,
    undefined,
    () => true
  )
  expect(w.submitted).toEqual(['chat-0', 'chat-1'])
})

it('a line after a direct message its HQ chat already took joins it with no press', async () => {
  const w = world()
  const d = desk(w)
  const noChat = w.deps()
  provideHqRouterNoChat(noChat)
  onTestFinished(() => provideHqRouterNoChat(undefined))
  const first = said('1.001', { route: card().route })
  const cards = new Map([[hqIntakeKey(first), first]])
  await poll(noChat, cards)
  d.add(cards.get(hqIntakeKey(first))!)
  w.openHq('chat-0')
  const router = w.runtime.pulseRouter()
  const second = said('1.002', { text: 'And check the totals too' })
  const read = {
    said: [first, second],
    deps: {
      localRequests: () => true,
      route: async () => card().route!,
      routeAllowed: async () => true,
      ownerChoice: () => null,
      cardRoute: () => undefined,
      saveCardRoute: () => {},
      pendingTurn: () => false,
      sendFirst: {
        candidate: async () => false,
        finishedTurns: () => [],
        sends: (key: string) => router.sends(key),
        now: Date.now
      } as unknown as HqSlackIntakeDeps['sendFirst']
    }
  }
  for (let round = 0; round < 3; round++) {
    vi.setSystemTime(Date.now() + 5 * 60_000)
    await d.poll(read)
  }
  const line = d.cards().find((one) => one.ts === '1.002')
  expect(w.launched).toEqual(['chat-0'])
  expect(line?.sent?.chat).toBe('chat-0')
  expect(w.submitted).toEqual(['chat-0', 'chat-0'])
  expect(router.sends(hqRouterLogKey(second))).toHaveLength(1)
})
