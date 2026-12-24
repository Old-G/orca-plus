import { describe, expect, it, vi } from 'vitest'
import type { HqIntake } from '../../shared/hq-slack-intake'
import { PulseCore } from '../orca-plus/pulse/pulse-core'
import { bindChosenThread, logRoute } from '../orca-plus/pulse/pulse-router-graph'
import { logChoice } from '../orca-plus/pulse/pulse-router-outcomes'
import {
  sameIntakeUpdate,
  hqIntakeCloseAction,
  hqIntakeCloseRoute,
  hqIntakeFollowUpsLeft,
  hqIntakeSentClose,
  hqRouterLogKey
} from './hq-intake-close-route'

const intake = (extra: Partial<HqIntake> = {}): HqIntake => ({
  channel: 'D1',
  ts: '100.000002',
  threadTs: '100.000001',
  author: 'Ann',
  authorSlackId: 'U1',
  venue: 'dm',
  text: 'the export is green',
  links: [],
  files: [],
  permalink: null,
  at: 1,
  repoId: null,
  project: null,
  summary: '',
  ...extra
})

function recorder() {
  const calls: string[] = []
  return {
    calls,
    deps: {
      setConversationChat: (key: string, chat: string) => calls.push(`conv ${key} ${chat}`),
      bindChoice: (input: { channel: string; threadTs: string; chat: string }) =>
        calls.push(`bind ${input.channel}:${input.threadTs} ${input.chat}`),
      logChoice: (key: string, chat: string) => calls.push(`log ${key} ${chat}`),
      now: 5
    }
  }
}

describe('hqIntakeCloseRoute', () => {
  it('binds the thread to the chosen chat and logs the choice', () => {
    const { calls, deps } = recorder()
    hqIntakeCloseRoute(intake(), 'S1', deps)
    expect(calls).toEqual([
      'conv slack:D1:100.000001 S1',
      'bind D1:100.000001 S1',
      'log slack:D1:100.000002 S1'
    ])
  })

  it('only logs pasted text: it has no Slack thread', () => {
    const { calls, deps } = recorder()
    hqIntakeCloseRoute(intake({ channel: 'text', threadTs: null, pasted: true }), 'S2', deps)
    expect(calls).toEqual(['log slack:text:100.000002 S2'])
  })

  it('only logs a Notes line: it has no Slack thread', () => {
    const { calls, deps } = recorder()
    hqIntakeCloseRoute(
      intake({ channel: 'note', ts: 'w1', threadTs: null, pasted: true }),
      'S2',
      deps
    )
    expect(calls).toEqual(['log slack:note:w1 S2'])
  })

  it('fills router_log.chosen and chosen_at and binds the thread in the pulse db', () => {
    const c = new PulseCore(':memory:', { now: () => 1_000, newId: () => 'x' })
    try {
      const card = intake()
      logRoute(c, {
        key: hqRouterLogKey(card),
        at: 1,
        how: 'model',
        target: 'S1',
        top: ['S1', 'S2'],
        auto: false
      })
      hqIntakeCloseRoute(card, 'S2', {
        setConversationChat: () => undefined,
        bindChoice: (input) => bindChosenThread(c, input),
        logChoice: (key, chat, at) => logChoice(c, key, chat, at),
        now: 7
      })
      expect(c.db.prepare('SELECT chosen, chosen_at FROM router_log').get()).toEqual({
        chosen: 'S2',
        chosen_at: 7
      })
      expect(
        c.db.prepare("SELECT ts, source FROM router_bindings WHERE source = 'choice'").get()
      ).toEqual({ ts: 'choice:100.000001', source: 'choice' })
    } finally {
      c.close()
    }
  })
})

describe('hqIntakeSentClose (router v3 T9: «Close» on a card the router sent by itself)', () => {
  const sentIntake = intake({ sent: { chat: 'chat-ann', title: 'Ann retro', at: 2 } })

  it('the same chat logs ok and sends nothing to any chat', async () => {
    const deliver = vi.fn(async (_chat: string, _prompt: string) => true)
    const rewriteOutcome = vi.fn()
    const result = await hqIntakeSentClose(sentIntake, 'chat-ann', {
      deliver,
      rewriteOutcome,
      now: 5
    })
    expect(result).toBe('ok')
    expect(deliver).not.toHaveBeenCalled()
    expect(rewriteOutcome).toHaveBeenCalledWith(hqRouterLogKey(sentIntake), {
      chosen: 'chat-ann',
      at: 5,
      reason: 'ok',
      by: 'owner'
    })
  })

  it('«Close» (`ok`) closes to the chat that has it now, even on a card drawn before a move', async () => {
    const moved = intake({ sent: { chat: 'chat-bob', title: 'Bob work', at: 3 } })
    const { action, chat } = hqIntakeCloseAction('ok', 'chat-ann', moved)
    expect({ action, chat }).toEqual({ action: 'sent', chat: 'chat-bob' })
    expect(hqIntakeCloseAction('ok', 'chat-ann', moved).resolution).toBe('Sent to «Bob work»')
    const deliver = vi.fn(async (_chat: string, _prompt: string) => true)
    expect(await hqIntakeSentClose(moved, chat, { deliver, rewriteOutcome: vi.fn(), now: 5 })).toBe(
      'ok'
    )
    expect(deliver).not.toHaveBeenCalled()
    expect(hqIntakeCloseAction('sent', 'chat-ann', moved)).toEqual({
      action: 'sent',
      chat: 'chat-ann',
      resolution: null
    })
  })

  it("«Close» reads the router's record: a refusal never closes to the chat that refused (Codex 04.12)", () => {
    const stale = intake({ sent: { chat: 'chat-ann', title: 'Ann retro', at: 2 } })
    const refused = [{ chat: 'chat-ann', at: 2, refusedAt: 4, reason: 'не моё' }]
    // Given back while the owner looked at «Delivered»: he is told before it closes to no chat.
    expect(() => hqIntakeCloseAction('ok', 'chat-ann', stale, refused)).toThrow(/gave this/)
    expect(hqIntakeCloseAction('skipped', '', stale, refused)).toMatchObject({ action: 'skipped' })
    const moved = [...refused, { chat: 'chat-bob', at: 5, refusedAt: null, reason: null }]
    expect(hqIntakeCloseAction('ok', 'chat-ann', stale, moved)).toMatchObject({
      action: 'sent',
      chat: 'chat-bob',
      sent: { chat: 'chat-bob', at: 5 }
    })
  })

  it('«Close» on a card no chat has any more closes it as skipped (T8)', () => {
    expect(hqIntakeCloseAction('ok', 'chat-ann', intake())).toMatchObject({
      action: 'skipped',
      chat: ''
    })
  })

  it('«Close» while a Withdraw waits for its chat binds the thread to no chat (T8)', () => {
    const card = intake({ sent: { chat: 'chat-ann', title: 'Ann retro', at: 2 } })
    const sends = [{ chat: 'chat-ann', at: 2, refusedAt: null, reason: null }]
    expect(hqIntakeCloseAction('ok', 'chat-ann', card, sends, true)).toMatchObject({
      action: 'skipped',
      chat: ''
    })
  })

  it('another chat tells the chat that had it to ignore it', async () => {
    const deliver = vi.fn(async (_chat: string, _prompt: string) => true)
    const result = await hqIntakeSentClose(sentIntake, 'chat-bob', {
      deliver,
      rewriteOutcome: vi.fn(),
      now: 5
    })
    expect(result).toBe('wrong')
    expect(deliver).toHaveBeenCalledTimes(1)
    expect(deliver.mock.calls[0][0]).toBe('chat-ann')
  })
})

describe('hqIntakeFollowUpsLeft (Codex 09.12)', () => {
  it('marks each folded message refused by the chat that had the card; nothing for an unsent card', () => {
    const refused: string[] = []
    const refuse = (key: string, chat: string, reason: string) =>
      void refused.push(`${key}|${chat}|${reason}`)
    hqIntakeFollowUpsLeft(intake({ more: ['100.000003'] }), 'cancelled', refuse)
    expect(refused).toEqual([])
    hqIntakeFollowUpsLeft(
      intake({ more: ['100.000003', '100.000004'], sent: { chat: 'a', title: 'A', at: 1 } }),
      'wrong-chat',
      refuse
    )
    expect(refused).toEqual([
      'slack:D1:100.000003|a|wrong-chat',
      'slack:D1:100.000004|a|wrong-chat'
    ])
  })
})

it('refuses to close an inbox row replaced by a later reply during confirmation', () => {
  const old = intake({ conversationId: 'thread', lastTs: '10' })
  const next = { ...old, lastTs: '11', text: 'A second question' }
  expect(sameIntakeUpdate(next, old)).toBe(false)
  expect(sameIntakeUpdate({ ...old, text: 'Backfilled content' }, old)).toBe(false)
  expect(sameIntakeUpdate(next, null)).toBe(false)
  expect(sameIntakeUpdate({ ...old, deliveryPending: true }, old)).toBe(true)
})
