import { expect, it, vi } from 'vitest'
import type { HqIntake } from '../../shared/hq-slack-intake'
import { PulseCore } from '../orca-plus/pulse/pulse-core'
import { intake } from '../orca-plus/pulse/pulse-intake'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { checkOwnerDelivery, ownerDeliveries } from './hq-intake-delivery'
import { runIntakeTurn } from './hq-intake-turn'

const card: HqIntake = {
  channel: 'D100',
  ts: '1800000000.123456',
  threadTs: null,
  author: 'Ann',
  authorSlackId: 'U100',
  venue: 'dm',
  text: 'It is on the list',
  links: [],
  files: [],
  permalink: null,
  at: 1,
  project: null,
  repoId: null,
  summary: ''
}

it('a check only reads the recorded turn, even when the record goes in between', async () => {
  const c = new PulseCore(':memory:')
  const { turns } = intake(() => c)
  const runtime = { pulseIntake: () => ({ turns }) } as unknown as OrcaRuntimeService
  const submit = vi.fn()
  const accepted = { clientMessageId: 'op', submission: { dispatchState: 'accepted' } } as never
  const check = (recover: () => Promise<never>, lose = false) =>
    checkOwnerDelivery(runtime, card, async (_runtime, request) => {
      if (lose) {
        turns.forget('op')
      }
      return runIntakeTurn(turns, request, { recover, submit })
    })
  try {
    expect(await check(async () => accepted)).toBeNull()

    turns.claim(card, { operation: 'op', message: 'op', chat: 'lead', scope: 'room' })
    expect(await check(async () => undefined as never)).toMatchObject({ state: 'pending' })
    expect(await check(async () => accepted)).toMatchObject({
      state: 'accepted',
      sessionId: 'lead',
      scope: 'room'
    })

    turns.claim(card, { operation: 'op', message: 'op', chat: 'lead', scope: 'room' })
    expect(await check(async () => accepted, true)).toBeNull()
    expect(submit).not.toHaveBeenCalled()
  } finally {
    c.close()
  }
})

it('a card a chat took stays taken until it closes or its words change', () => {
  const deliveries = ownerDeliveries()
  deliveries.note('id', card, 'lead')
  expect(deliveries.takenBy('id', { ...card, deliveryPending: true })).toBe('lead')
  expect(deliveries.takenBy('id', { ...card, byHand: true })).toBe('lead')
  expect(deliveries.takenBy('id', { ...card, text: 'And one more thing' })).toBeNull()
  deliveries.forget('id')
  expect(deliveries.takenBy('id', card)).toBeNull()
})
