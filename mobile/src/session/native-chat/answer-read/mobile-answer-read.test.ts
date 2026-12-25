import { expect, it } from 'vitest'
import type { HqOwnerAskSeen } from '../../../../../src/shared/hq-owner-asks'
import { createOfflineRpcClient } from '../../../test-support/offline-rpc-client'
import { createMobileAnswerRead, phoneHasOutcome } from './mobile-answer-read'

const answer: HqOwnerAskSeen = {
  askId: 'ask',
  sessionId: 'chat',
  askedAt: 1_000,
  state: 'answered',
  answeredAt: 2_000,
  itemId: 'question',
  answerItemId: 'answer',
  seenAt: null
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

function open(asks: HqOwnerAskSeen[]) {
  const phone = createOfflineRpcClient((method) =>
    method === 'hq.ownerAsks' ? { shown: true, asks } : { ok: true }
  )
  const chat = createMobileAnswerRead({ client: phone.client, sessionId: 'chat' })
  let second = 0
  const look = async (seconds: number, inSight: number | null | 'dark' = 3_000) => {
    for (let i = 0; i < seconds; i++) {
      chat.look(inSight === 'dark' ? null : () => inSight, (second += 1) * 1_000)
      await settle()
    }
  }
  const noted = () => phone.sent.filter((one) => one.method === 'hq.askSeen').map((o) => o.params)
  return { ...phone, look, noted }
}
const NOTE = { sessionId: 'chat', asks: [{ askId: 'ask', outcome: 'answered:answer' }] }

it('notes an answer once, and only of the open chat', async () => {
  const chat = open([answer, { ...answer, askId: 'other', sessionId: 'elsewhere' }])
  chat.reconnect()
  await chat.look(12)
  expect(chat.noted()).toEqual([NOTE])
})

it('keeps an answer unread while its end is out of sight or the screen is dark', async () => {
  const chat = open([answer])
  chat.reconnect()
  await chat.look(8, null)
  await chat.look(8, 'dark')
  expect(chat.noted()).toEqual([])
})

it('sends what was read as the link dropped once it is back', async () => {
  const chat = open([answer])
  chat.reconnect()
  await chat.look(2)
  chat.drop()
  await chat.look(6)
  expect(chat.noted()).toEqual([])
  chat.reconnect()
  await settle()
  await settle()
  expect(chat.noted()).toEqual([NOTE])
})

it('asks an older Mac without the method once and stays quiet', async () => {
  const calls: string[] = []
  const chat = createMobileAnswerRead({
    sessionId: 'chat',
    client: {
      getState: () => 'connected',
      sendRequest: async (method) => {
        calls.push(method)
        return {
          id: 'reply',
          ok: false,
          error: { code: 'method_not_found', message: 'Unknown method' },
          _meta: { runtimeId: 'older' }
        }
      }
    }
  })
  for (let second = 1; second <= 20; second++) {
    chat.look(() => 3_000, second * 1_000)
    await settle()
  }
  expect(calls).toEqual(['hq.ownerAsks'])
})

it('counts an answer only once the phone holds it, or shows what came after it', () => {
  const has = (id: string, timestamp: number) =>
    phoneHasOutcome(answer, [{ id, timestamp }], () => false)
  expect(has('question', 1_000)).toBe(false)
  expect(has('answer', 2_000)).toBe(true)
  expect(has('later', 3_000)).toBe(true)
})

it('keeps an answer cut short unread until it is shown in full', () => {
  const held = [{ id: 'answer', timestamp: 2_000 }]
  expect(phoneHasOutcome(answer, held, (id) => id === 'answer')).toBe(false)
  expect(phoneHasOutcome(answer, held, () => false)).toBe(true)
})

it('says he wrote on only after his own later message', async () => {
  const wroteOn = async (asks: HqOwnerAskSeen[]) => {
    const phone = createOfflineRpcClient(() => ({ shown: true, asks }))
    phone.reconnect()
    const chat = createMobileAnswerRead({ client: phone.client, sessionId: 'chat' })
    const said: [string, boolean][] = []
    for (const second of [1, 2]) {
      chat.look((ask, later) => (said.push([ask.askId, later]), null), second * 1_000)
      await settle()
    }
    return said
  }
  const next = { ...answer, askId: 'next', askedAt: 3_000, answeredAt: 4_000, answerItemId: 'b' }
  expect(await wroteOn([answer])).toEqual([['ask', false]])
  expect(await wroteOn([answer, next])).toEqual([
    ['ask', true],
    ['next', false]
  ])
})
