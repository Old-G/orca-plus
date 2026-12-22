import { expect, it } from 'vitest'
import { hqIntakeKey } from '../../shared/hq-slack-intake'
import { checkOwnerDelivery } from './hq-intake-delivery'
import { hqRouterSendFirstDeps } from './hq-router-send-first-deps'
import { projectReceiptPass } from './hq-project-receipts'
import { hqRouterLogKey } from './hq-intake-close-route'
import { desk } from './hq-router-test-desk'
import { card, hqPath, poll, world, registerRouterWorld } from './hq-router-test-world'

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
