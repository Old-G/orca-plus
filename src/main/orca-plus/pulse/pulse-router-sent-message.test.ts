import { afterEach, describe, expect, it } from 'vitest'
import { finishAiMark, recordAiTaken, releaseAiTaken } from './pulse-ai-marks'
import { appendChatEvent } from './pulse-chat-events'
import { PulseCore } from './pulse-core'
import { logRoute } from './pulse-router-graph'
import {
  cancelAutoOutcome,
  logChoice,
  logOutcome,
  rewriteAutoOutcome
} from './pulse-router-outcomes'
import {
  recordRouterRefusal,
  recordRouterSend,
  routerOwnerChoice,
  routerSentMessage
} from './pulse-router-sends'

// Owner 09.12: the chat the router itself sent a Slack message to, read before a person's answer is passed.
const NOW = Date.UTC(2026, 11, 9, 11, 51)
const KEY = 'slack:D0AAAAAAAAA:1796000000.000100'
const open: PulseCore[] = []
afterEach(() => {
  for (const c of open.splice(0)) {
    c.close()
  }
})
function core(): PulseCore {
  const c = new PulseCore(':memory:', { now: () => NOW, newId: () => 'x' })
  open.push(c)
  return c
}

describe('routerSentMessage', () => {
  it('allows continuation only for a confirmed chat that has not refused the message', () => {
    const c = core()
    logRoute(c, { key: KEY, at: NOW, how: 'model', target: 'a', top: ['a'], auto: false })
    expect(routerOwnerChoice(c, KEY)).toBeNull()
    logChoice(c, KEY, 'b', NOW + 1)
    expect(routerOwnerChoice(c, KEY)).toBe('b')
    recordRouterRefusal(c, KEY, 'b', NOW + 2, 'not mine')
    expect(routerOwnerChoice(c, KEY)).toBeNull()
  })

  it('follows the sole current owner assignment and never revives a released or refused choice', () => {
    const c = core()
    const message = { channel: 'D0ANN01', ts: '1800000000.000100' }
    const key = `slack:${message.channel}:${message.ts}`
    logRoute(c, { key, at: NOW, how: 'model', target: 'a', top: ['a'], auto: false })
    logChoice(c, key, 'a', NOW + 1)
    recordAiTaken(c, { ...message, chat: 'a', via: 'owner', at: NOW + 2 })
    expect(routerOwnerChoice(c, key)).toBe('a')
    releaseAiTaken(c, { ...message, chat: 'a', at: NOW + 3 })
    expect(routerOwnerChoice(c, key)).toBeNull()
    recordAiTaken(c, { ...message, chat: 'b', via: 'owner', at: NOW + 4 })
    expect(routerOwnerChoice(c, key)).toBe('b')
    recordAiTaken(c, { ...message, chat: 'c', via: 'owner', at: NOW + 5 })
    expect(routerOwnerChoice(c, key)).toBeNull()
    releaseAiTaken(c, { ...message, keep: 'b', at: NOW + 6 })
    expect(routerOwnerChoice(c, key)).toBe('b')
    recordRouterRefusal(c, key, 'b', NOW + 7, 'not mine')
    expect(routerOwnerChoice(c, key)).toBeNull()
  })

  it('keeps a finished owner assignment as history when a new chat takes over', () => {
    const c = core()
    const message = { channel: 'D0ANN01', ts: '1800000000.000100' }
    const key = `slack:${message.channel}:${message.ts}`
    recordAiTaken(c, { ...message, chat: 'first', via: 'owner', at: NOW })
    finishAiMark(c, { ...message, chat: 'first', at: NOW + 1 })
    expect(routerOwnerChoice(c, key)).toBeNull()
    recordAiTaken(c, { ...message, chat: 'current', via: 'owner', at: NOW + 2 })
    expect(routerOwnerChoice(c, key)).toBe('current')
    releaseAiTaken(c, { ...message, chat: 'current', at: NOW + 3 })
    expect(routerOwnerChoice(c, key)).toBeNull()
  })

  it('names the chat a live send went to, by channel and ts or by the ts alone', () => {
    const c = core()
    expect(routerSentMessage(c, 'D0AAAAAAAAA', '1796000000.000100')).toBeNull()
    recordRouterSend(c, KEY, 'chat-a', NOW)
    expect(routerSentMessage(c, 'D0AAAAAAAAA', '1796000000.000100')).toBe('chat-a')
    expect(routerSentMessage(c, null, '1796000000.000100')).toBe('chat-a')
    expect(routerSentMessage(c, 'C0BBBBBBBBB', '1796000000.000100')).toBeNull()
  })

  it('a send its chat refused does not count, and the event log does not bring it back', () => {
    const c = core()
    recordRouterSend(c, KEY, 'chat-a', NOW)
    recordRouterRefusal(c, KEY, 'chat-a', NOW + 1, 'not mine')
    expect(routerSentMessage(c, 'D0AAAAAAAAA', '1796000000.000100')).toBeNull()
    recordRouterSend(c, KEY, 'chat-b', NOW + 2)
    expect(routerSentMessage(c, 'D0AAAAAAAAA', '1796000000.000100')).toBe('chat-b')
  })

  it("an old build's full-auto send, kept only in the chat event log or as the router log's auto row, counts", () => {
    const c = core()
    appendChatEvent(c, {
      kind: 'router_send',
      at: NOW,
      sessionId: 'chat-a',
      ref: KEY,
      dedupe: `router_send:${KEY}:chat-a`
    })
    expect(routerSentMessage(c, 'D0AAAAAAAAA', '1796000000.000100')).toBe('chat-a')

    const other = 'slack:D0AAAAAAAAA:1796000500.000100'
    logRoute(c, {
      key: other,
      at: NOW,
      how: 'anchor',
      target: 'chat-c',
      top: ['chat-c'],
      auto: true
    })
    expect(routerSentMessage(c, 'D0AAAAAAAAA', '1796000500.000100')).toBeNull()
    logOutcome(c, other, { outcome: 'auto', at: NOW, chosen: 'chat-c' })
    expect(routerSentMessage(c, 'D0AAAAAAAAA', '1796000500.000100')).toBe('chat-c')
  })

  it("the owner's Cancel leaves no chat with it; his «Wrong chat» names the chat he picked", () => {
    const c = core()
    const log = (key: string) => {
      logRoute(c, { key, at: NOW, how: 'anchor', target: 'chat-a', top: ['chat-a'], auto: true })
      recordRouterSend(c, key, 'chat-a', NOW)
      logOutcome(c, key, { outcome: 'auto', at: NOW, chosen: 'chat-a' })
    }
    log(KEY)
    expect(routerOwnerChoice(c, KEY)).toBeNull()
    cancelAutoOutcome(c, KEY, NOW + 1)
    expect(routerOwnerChoice(c, KEY)).toBeNull()
    expect(routerSentMessage(c, 'D0AAAAAAAAA', '1796000000.000100')).toBeNull()

    const wrong = 'slack:D0AAAAAAAAA:1796000700.000100'
    log(wrong)
    rewriteAutoOutcome(c, wrong, {
      chosen: 'chat-b',
      at: NOW + 1,
      reason: 'wrong-chat',
      by: 'owner'
    })
    expect(routerOwnerChoice(c, wrong)).toBe('chat-b')
    expect(routerSentMessage(c, 'D0AAAAAAAAA', '1796000700.000100')).toBe('chat-b')
  })
})
