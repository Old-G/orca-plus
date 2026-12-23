import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PulseWaiting } from '../../shared/pulse-types'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import { bindHqRouterMode } from './hq-router-mode'
import { hqForwardingRecordReply } from './register-hq-reply-forward'

const SAID = 1_792_184_260_000
const FIRST = '1792184260.000000'
const SECOND = '1792184320.000000'
const delivery = vi.hoisted(() => ({ asked: 0, sent: [] as string[] }))

vi.mock('../orca-plus/waiting-replies/deliver-waiting-reply', () => {
  const deliver = async (waiting: PulseWaiting, _prompt: string, valid: () => boolean) => {
    delivery.asked += 1
    if (!valid()) {
      return null
    }
    delivery.sent.push(waiting.reply ?? '')
    return false
  }
  return {
    deliverWaitingReply: deliver,
    waitingReplyDelivery: { deliver, receipt: async () => false }
  }
})

let db: PulseDb
beforeEach(() => {
  db = new PulseDb(':memory:')
  delivery.asked = 0
  delivery.sent = []
})
afterEach(() => bindHqRouterMode(null))

function reader() {
  const waiting = db.addWaiting({
    direction: 'on-them',
    title: 'Phone hours?',
    source: 'slack',
    sourceRef: 'slack:DANN001:1792184199.000100',
    agentSessionId: 'chat-1'
  })
  const runtime = {
    pulseListWaitings: () => db.listWaitings({ status: 'open' }),
    pulseRecordWaitingReply: db.recordWaitingReply.bind(db),
    pulseGetSession: () => null,
    pulseRecordJournal: () => 0,
    pulseRouter: () => ({
      answerTarget: () => ({ sessionId: 'chat-1' }),
      liveChat: (id: string) => id,
      leadOf: () => null,
      sentMessage: () => null
    })
  }
  const record = hqForwardingRecordReply(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the one setting it reads
    { getSettings: () => ({ hqFeedMode: 'mechanical' }) } as unknown as Store,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the calls it makes
    runtime as unknown as OrcaRuntimeService
  )
  return {
    say: (text: string, ts: string) => record(waiting.id, { text, author: 'Ann', ts }),
    stored: () => db.listWaitings({}).find((entry) => entry.id === waiting.id)!,
    pass: (ts: string) => db.markWaitingReplyDelivered(waiting.id, ts)
  }
}

const settled = () => new Promise<void>((resolve) => setTimeout(resolve, 20))

it('answers said in Manual go nowhere and none takes the place of another', async () => {
  bindHqRouterMode(() => ({ hqRouterMode: 'manual', hqRouterModeAt: SAID - 1 }))
  const { say, stored, pass } = reader()
  say('Sun–Thu', FIRST)
  say('and Friday', SECOND)
  await settled()
  expect(delivery.asked).toBe(0)
  expect(stored()).toMatchObject({ reply: 'Sun–Thu', replyDeliveredAt: null })
  pass(FIRST)
  expect(stored()).toMatchObject({ reply: 'and Friday', replyDeliveredAt: null })
})

it('Auto and no mode send the answer by themselves', async () => {
  const { say } = reader()
  say('Sun–Thu', FIRST)
  await vi.waitFor(() => expect(delivery.sent).toEqual(['Sun–Thu']))
})
