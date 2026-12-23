import { afterEach, expect, it } from 'vitest'
import { bindHqRouterMode } from './hq-router-mode'
import type { AgentSessionSendResult } from '../../shared/agent-session/agent-session-wire'
import type { AgentJournalDispatchState } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { HqIntake } from '../../shared/hq-slack-intake'
import { hqJoinDm } from '../../shared/hq-dm-burst'
import { PulseCore } from '../orca-plus/pulse/pulse-core'
import { intakeTurns } from '../orca-plus/pulse/pulse-intake-turns'
import { checkProjectTurn, runIntakeTurn } from './hq-intake-turn'

const card: HqIntake = {
  channel: 'DANN01',
  ts: '2',
  threadTs: null,
  author: 'Ann',
  authorSlackId: 'UANN',
  venue: 'dm',
  at: 2000,
  text: 'Ready',
  links: [],
  files: [],
  permalink: null,
  via: 'mention',
  directRequest: true,
  project: null,
  repoId: null,
  summary: 'Choose a chat'
}
const request = { card, scope: 'work', owner: true, prompt: 'Check the report', validate: () => {} }
function response(dispatchState: AgentJournalDispatchState): AgentSessionSendResult {
  return {
    clientMessageId: 'message',
    submission: {
      clientMessageId: 'message',
      fence: 1,
      payloadFingerprint: 'abc',
      dispatchState,
      providerItemId: null,
      reason: null,
      submittedAt: 2000,
      resolvedAt: dispatchState === 'pending' ? null : 2001
    }
  }
}

let c: PulseCore
afterEach(() => c.close())
function fixture() {
  c = new PulseCore(':memory:')
  const opens: string[] = []
  const submitted: string[] = []
  let receipt: AgentSessionSendResult | undefined
  const send = () =>
    runIntakeTurn(
      intakeTurns(() => c),
      {
        ...request,
        target: async () => {
          opens.push('chat')
          return { sessionId: 'chat' }
        }
      },
      {
        recover: async (turn) => {
          if (turn.chat !== 'chat' || turn.message !== 'message') {
            throw new Error('wrong turn')
          }
          return receipt
        },
        submit: async (chat, prompt) => {
          submitted.push(chat + prompt)
          return receipt
        }
      }
    )
  return {
    send,
    opens,
    submitted,
    set: (value?: AgentSessionSendResult) => {
      receipt = value
    }
  }
}

it('waits for provider acceptance across retries and concurrent New Chat clicks', async () => {
  const f = fixture()
  f.set(response('pending'))
  const [a, b] = await Promise.all([f.send(), f.send()])
  expect([a.state, b.state]).toEqual(['pending', 'pending'])
  f.set()
  expect((await f.send()).state).toBe('pending')
  f.set(response('unknown'))
  expect((await f.send()).state).toBe('pending')
  f.set(response('accepted'))
  expect(await f.send()).toMatchObject({ state: 'accepted', sessionId: 'chat', recovered: true })
  expect(f.opens).toHaveLength(1)
  expect(f.submitted).toHaveLength(1)
  expect(intakeTurns(() => c).lookup(card)).toBeNull()
})

it('leaves rejected and withdrawn turns available without confirming a delivery', async () => {
  const f = fixture()
  f.set(response('rejected'))
  expect((await f.send()).state).toBe('rejected')
  f.set({
    clientMessageId: 'message',
    queued: { messageId: 'message', position: 1, state: 'waiting' }
  })
  expect((await f.send()).state).toBe('pending')
  f.set({
    clientMessageId: 'message',
    queued: { messageId: 'message', position: 1, state: 'withdrawn' }
  })
  expect((await f.send()).state).toBe('rejected')
  expect(f.opens).toHaveLength(2)
  expect(f.submitted).toHaveLength(2)
})

it('recovers only the message already submitted when an earlier fragment changes the key', async () => {
  const f = fixture()
  f.set(response('pending'))
  await f.send()
  const late = { ...card, ts: '1', at: 1000, text: 'Late arrival' }
  const extended = hqJoinDm([late, card])
  const seen = await runIntakeTurn(
    intakeTurns(() => c),
    { ...request, card: extended, target: 'other' },
    {
      recover: async () => response('accepted'),
      submit: async () => {
        throw new Error('unexpected send')
      }
    }
  )
  expect(seen).toMatchObject({
    state: 'accepted',
    sessionId: 'chat',
    admitted: { ts: card.ts, text: card.text }
  })
  expect(seen.state === 'accepted' && seen.admitted.more).toBeUndefined()
})

it('rejects a changed source on final admission without leaving an orphan reservation', async () => {
  fixture()
  const store = intakeTurns(() => c)
  let changed = false
  expect(
    await runIntakeTurn(
      store,
      {
        ...request,
        target: 'chat',
        validate: () => {
          if (changed) {
            throw new Error('changed')
          }
        }
      },
      {
        recover: async () => undefined,
        submit: async (_chat, _prompt, _id, validate) => {
          changed = true
          validate()
          return response('accepted')
        }
      }
    )
  ).toMatchObject({ state: 'refused' })
  expect(store.lookup(card)).toBeNull()
})

it('never retries across rooms and releases an interrupted pre-admission only on a verified absence', async () => {
  const f = fixture()
  f.set(response('pending'))
  await f.send()
  const store = intakeTurns(() => c)
  const host = { recover: async () => null, submit: async () => response('accepted') }
  expect(
    (await runIntakeTurn(store, { ...request, scope: 'personal', target: 'other' }, host)).state
  ).toBe('pending')
  expect(store.any()).toBe(true)
  expect((await runIntakeTurn(store, { ...request, target: 'chat' }, host)).state).toBe('rejected')
  expect(store.any()).toBe(false)
  expect(f.opens).toHaveLength(1)
  expect(f.submitted).toHaveLength(1)
})

it('discards only a fresh launch definitively refused before or during submission', async () => {
  fixture()
  const discarded: string[] = []
  for (const outcome of ['canceled', 'refused', 'accepted', 'unknown', 'pending'] as const) {
    let live = true
    const result = runIntakeTurn(
      intakeTurns(() => c),
      {
        ...request,
        card: { ...card, ts: outcome },
        owner: false,
        validate: () => {
          if (!live) {
            throw new Error('handled')
          }
        },
        target: async () => {
          live = outcome !== 'canceled'
          return { sessionId: outcome }
        },
        discardUnused: async ({ sessionId }) => {
          discarded.push(sessionId)
        }
      },
      {
        recover: async () => undefined,
        submit: async () =>
          outcome === 'refused' || outcome === 'canceled' ? null : response(outcome)
      }
    )
    await (outcome === 'canceled' ? expect(result).rejects.toThrow('handled') : result)
  }
  expect(discarded).toEqual(['canceled', 'refused'])
})

it('checks an automatic project receipt after restart without a second submission', async () => {
  fixture()
  const pending = { ...card, sourceScope: 'work' }
  const store = intakeTurns(() => c)
  const turn = { operation: 'op', message: 'msg', scope: 'work', chat: 'lead' }
  expect(store.claim(pending, turn, true)).toBe(true)
  const restored = intakeTurns(() => c)
  const accepted = async () => response('accepted')
  expect(
    await checkProjectTurn(restored, { ...pending, sourceScope: 'other' }, accepted)
  ).toBeNull()
  expect(await checkProjectTurn(restored, pending, async () => response('pending'))).toBeNull()
  const result = await checkProjectTurn(restored, pending, accepted)
  expect(result).toMatchObject({ state: 'accepted', prior: { chat: 'lead', message: 'msg' } })
  restored.forget(turn.operation)
  expect(restored.hasProject()).toBe(false)
  expect(await checkProjectTurn(restored, pending, accepted)).toBeNull()
})

it('does not confirm a new ledger reply using the receipt of the thread root', async () => {
  fixture()
  const store = intakeTurns(() => c)
  const original = { ...card, conversationId: 'thread', lastTs: '3' }
  const newer = { ...original, lastTs: '4', text: 'Another question' }
  const turn = { operation: 'old', message: 'msg', scope: 'work', chat: 'lead' }
  expect(store.claim(original, turn)).toBe(true)
  expect(store.lookup(newer)).toBeNull()
  const submissions: string[] = []
  const outcome = await runIntakeTurn(
    store,
    { ...request, card: newer, target: 'second' },
    {
      recover: async () => response('accepted'),
      submit: async (id) => {
        submissions.push(id)
        return response('pending')
      }
    }
  )
  expect(outcome.state).toBe('pending')
  expect(submissions).toEqual(['second'])
  expect(store.lookup(original)?.operation).toBe('old')
})

it.each([true, false])(
  'preserves the other fragment when confirming a split burst, project=%s',
  async (project) => {
    fixture()
    const store = intakeTurns(() => c)
    const a = { ...card, sourceScope: 'work' }
    const b = { ...a, ts: '3', text: 'Second piece' }
    const turn = { operation: 'pair', message: 'm', scope: 'work', chat: 'lead' }
    expect(store.claim(hqJoinDm([a, b]), turn, project)).toBe(true)
    let submitted = 0
    for (const part of [b, a]) {
      if (project) {
        const result = await checkProjectTurn(store, part, async () => response('accepted'))
        expect(result?.state).toBe('accepted')
        store.acknowledge(turn.operation, part)
      } else {
        const result = await runIntakeTurn(
          store,
          { ...request, card: part, target: 'lead' },
          {
            recover: async () => response('accepted'),
            submit: async () => {
              submitted++
              return response('accepted')
            }
          }
        )
        expect(result).toMatchObject({
          state: 'accepted',
          recovered: true,
          admitted: { ts: part.ts }
        })
      }
      expect(store.lookup(part)).toBeNull()
      if (part === b) {
        expect(store.lookup(a)?.operation).toBe('pair')
        expect(store.hasProject('pair')).toBe(project)
      }
    }
    expect(store.hasProject()).toBe(false)
    expect(submitted).toBe(0)
  }
)

it('never retries or confirms a ledger turn whose saved key predates versioning', async () => {
  fixture()
  const store = intakeTurns(() => c)
  const ledger = { ...card, conversationId: 'thread', lastTs: '3' }
  const old = { operation: 'legacy', message: 'm', chat: 'lead', scope: 'work' }
  expect(store.claim(card, old)).toBe(true)
  expect(store.claim(ledger, { ...old, operation: 'other' })).toBe(false)
  let submitted = false
  const recovered = await runIntakeTurn(
    store,
    { ...request, card: ledger, target: 'lead' },
    {
      recover: async () => response('accepted'),
      submit: async () => {
        submitted = true
        return response('accepted')
      }
    }
  )
  expect(submitted).toBe(false)
  expect(recovered.state).toBe('pending')
  expect(store.lookup(ledger)?.operation).toBe('legacy')
  store.skipLegacy(ledger)
  expect(store.lookup({ ...ledger, lastTs: '4' })).toBeNull()
  expect(store.lookup(card)?.operation).toBe('legacy')
  expect(store.claim(ledger, { ...old, operation: 'new' })).toBe(true)
  store.skipLegacy(ledger)
  expect(store.lookup(ledger)?.legacy).toBe(false)
  expect(store.lookup({ ...ledger, text: 'Earlier context\nReady' })).toBeNull()
})

it('manual mode sends nothing and starts no chat without a press', async () => {
  fixture()
  bindHqRouterMode(() => ({ hqRouterMode: 'manual', hqRouterModeAt: 1 }))
  try {
    const steps: string[] = []
    const run = (owner: boolean) =>
      runIntakeTurn(
        intakeTurns(() => c),
        {
          ...request,
          owner,
          target: async () => {
            steps.push('chat')
            return { sessionId: 'chat' }
          }
        },
        {
          recover: async () => undefined,
          submit: async (_chat, _prompt, _operation, validate) => {
            validate()
            steps.push('sent')
            return response('accepted')
          }
        }
      )
    await expect(run(false)).rejects.toThrow('manual')
    expect(steps).toEqual([])
    expect((await run(true)).state).toBe('accepted')
    expect(steps).toEqual(['chat', 'sent'])
  } finally {
    bindHqRouterMode(null)
  }
})

it('a send waiting on a timer rechecks the router mode', async () => {
  fixture()
  let mode: 'auto' | 'manual' = 'auto'
  bindHqRouterMode(() => ({ hqRouterMode: mode }))
  try {
    const sent: string[] = []
    const result = await runIntakeTurn(
      intakeTurns(() => c),
      { ...request, owner: false, target: 'chat' },
      {
        recover: async () => undefined,
        submit: async (chat, _prompt, _operation, validate) => {
          mode = 'manual'
          validate()
          sent.push(chat)
          return response('accepted')
        }
      }
    )
    expect(result.state).toBe('refused')
    expect(sent).toEqual([])
  } finally {
    bindHqRouterMode(null)
  }
})
