import { expect, it, vi } from 'vitest'
import { hqIntakeKey } from '../../shared/hq-slack-intake'
import { checkOwnerDelivery } from './hq-intake-delivery'
import { hqRouterSendFirstDeps } from './hq-router-send-first-deps'
import { newMarkChatDeps } from './hq-new-mark-chat-deps'
import { projectReceiptPass } from './hq-project-receipts'
import { hqRouterLogKey } from './hq-intake-close-route'
import { desk } from './hq-router-test-desk'
import { c, card, hqPath, poll, world, registerRouterWorld } from './hq-router-test-world'

registerRouterWorld()

it.each(['an HQ review', 'an automatic send'])(
  "a status check leaves the router's own send with the router: %s",
  async (kind) => {
    const w = world()
    w.openLead('lead')
    const d = desk(w)
    w.state.answer = 'pending'
    const review = kind === 'an HQ review'
    const input = card(
      review ? {} : { route: { ...card().route!, target: 'lead', manual: undefined } }
    )
    const router = w.runtime.pulseRouter()
    const key = hqRouterLogKey(input)
    router.logRoute({ key, at: Date.now(), how: 'thread', target: 'lead', top: [], auto: false })
    if (review) {
      const cards = new Map([[hqIntakeKey(input), input]])
      await poll(w.deps(), cards)
      d.add(cards.get(hqIntakeKey(input))!)
    } else {
      d.add(input)
      expect(await hqRouterSendFirstDeps(w.runtime, () => hqPath).deliver('lead', input)).toBe(
        false
      )
    }
    const chat = w.submitted[0]
    const settle = projectReceiptPass(w.runtime, () => hqPath)
    const check = () => checkOwnerDelivery(w.runtime, d.cards()[0], undefined, settle)
    expect(await check()).toMatchObject({ state: 'pending', sessionId: chat })
    w.state.settled = 'accepted'
    expect(await check()).toMatchObject({ state: 'routed', sessionId: chat })
    expect(d.cards()).toMatchObject([{ sent: { chat } }])
    expect(d.cards()[0].deliveryPending).toBeUndefined()
    expect(router.sends(key)).toMatchObject([{ chat }])
    expect(router.ownerChoice(key)).toBeFalsy()
    expect(w.runtime.pulseIntake().turns.any()).toBe(false)
    expect(w.submitted).toEqual([chat])
  }
)

it('a status check frees a message its chat gave back to the router', async () => {
  const w = world()
  const d = desk(w)
  const input = card({ deliveryPending: true })
  d.add(input)
  d.claim(input)
  w.state.settled = 'rejected'
  const settle = projectReceiptPass(w.runtime, () => hqPath)
  expect(await checkOwnerDelivery(w.runtime, input, undefined, settle)).toMatchObject({
    state: 'rejected'
  })
  expect(d.cards()[0].noChat?.stop).toBe('rejected')
  expect(w.runtime.pulseIntake().turns.any()).toBe(false)
})

it.each([
  ['a full-auto send', { auto: true }, 'auto'],
  ['a send-first one', { auto: false }, 'sent-first']
] as const)('%s its chat queued is logged as one taken at once', async (_name, route, outcome) => {
  const w = world()
  w.openLead('lead')
  const d = desk(w)
  w.state.answer = 'pending'
  const input = card({ route: { ...card().route!, target: 'lead', ...route } })
  const key = hqRouterLogKey(input)
  const router = w.runtime.pulseRouter()
  router.logRoute({ key, at: Date.now(), how: 'thread', target: 'lead', top: [], auto: true })
  d.add(input)
  const at = Date.now()
  await hqRouterSendFirstDeps(w.runtime, () => hqPath).deliver('lead', input)
  vi.setSystemTime(at + 5 * 60_000)
  await d.settle('accepted')
  expect(c.db.prepare('SELECT outcome FROM router_log WHERE key = ?').get(key)).toEqual({ outcome })
  // The send's own time: a turn that ended before the receipt was read still comes after it.
  expect(router.sends(key)).toMatchObject([{ chat: 'lead', at }])
  expect(d.cards()[0].sent?.at).toBe(at)
})

it('a 🆕 its new chat only queued binds the thread to that chat, not as the owner’s choice', async () => {
  const w = world()
  w.openHq('chat-new')
  const d = desk(w)
  w.state.answer = 'pending'
  const input = card({ newMark: true, route: { ...card().route!, how: 'new-mark', auto: true } })
  const bound = vi.fn()
  const router = w.runtime.pulseRouter()
  Object.assign(w.runtime, { pulseRouter: () => ({ ...router, bindChoice: bound }) })
  d.add(input)
  await newMarkChatDeps(w.store, w.runtime, input).deliver('chat-new', 'New work', () => {})
  await d.settle('accepted')
  expect(bound).toHaveBeenCalledWith(
    expect.objectContaining({ channel: input.channel, threadTs: input.ts, chat: 'chat-new' })
  )
  expect(router.ownerChoice(hqRouterLogKey(input))).toBeFalsy()
})

it('a status check does not say delivered while the card cannot be settled', async () => {
  const w = world()
  const d = desk(w)
  w.state.answer = 'pending'
  const input = card()
  const cards = new Map([[hqIntakeKey(input), input]])
  await poll(w.deps(), cards)
  d.add(cards.get(hqIntakeKey(input))!)
  w.state.settled = 'accepted'
  w.state.scope = null
  const settle = projectReceiptPass(w.runtime, () => hqPath)
  expect(await checkOwnerDelivery(w.runtime, d.cards()[0], undefined, settle)).toMatchObject({
    state: 'pending'
  })
  expect(d.cards()[0].deliveryPending).toBe(true)
})
