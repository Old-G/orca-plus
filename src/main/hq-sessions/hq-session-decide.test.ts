import { describe, expect, it } from 'vitest'
import {
  HQ_SESSION_HANDOFF_AUTO_GRACE_MS,
  HQ_SESSION_HANDOFF_GRACE_MS,
  type HqLiveSession
} from '../../shared/hq-sessions'
import { decideHqDispatch, decideHqHandoff, decideHqLeadClose } from './hq-session-decide'

const NOW = new Date(2026, 9, 24, 15, 0).getTime()
const MIN = 60_000
const HOUR = 60 * MIN

function chat(over: Partial<HqLiveSession> = {}): HqLiveSession {
  return {
    sessionId: 'claude_a',
    address: 'acme-api/refunds',
    project: 'acme-api',
    workspace: 'acme',
    worktreeId: 'r-api::/w/api',
    name: 'refunds',
    state: 'done',
    midTurn: false,
    lastActivityAt: NOW - 2 * HOUR,
    contextPct: 30,
    ownerAt: NOW - 3 * HOUR,
    onScreen: false,
    tabOpen: true,
    role: null,
    ...over
  }
}

const decide = (sessions: HqLiveSession[]) =>
  decideHqDispatch({
    project: 'acme-api',
    address: 'acme-api/refunds',
    sessions,
    now: NOW
  })

describe('HQ+ session dispatcher: continue, new or queue', () => {
  it('continues the thread’s chat while it has room and was active within 12 h', () => {
    expect(decide([chat()])).toMatchObject({ kind: 'continue', sessionId: 'claude_a' })
    // A chat closed to History is brought back the same way.
    expect(decide([chat({ tabOpen: false, state: 'closed', contextPct: null })])).toMatchObject({
      kind: 'continue',
      why: '«refunds»: context unknown, active 2.0 h ago'
    })
  })

  it('hands the thread to a new chat seeded from the old one when it is full or quiet', () => {
    expect(decide([chat({ contextPct: 64 })])).toEqual({
      kind: 'new',
      address: 'acme-api/refunds',
      project: 'acme-api',
      seedFrom: 'claude_a',
      why: '«refunds» is 64% full'
    })
    expect(decide([chat({ lastActivityAt: NOW - 13 * HOUR })])).toMatchObject({
      kind: 'new',
      seedFrom: 'claude_a',
      why: '«refunds» has been quiet 13 h'
    })
  })

  it('keeps its hands off a chat the owner is in or one mid-turn', () => {
    expect(decide([chat({ ownerAt: NOW - 5 * MIN })])).toMatchObject({
      kind: 'queue',
      why: 'the owner is in «refunds»'
    })
    expect(decide([chat({ state: 'working', midTurn: true })])).toMatchObject({ kind: 'queue' })
    expect(decide([chat({ state: 'waiting', midTurn: true })])).toMatchObject({
      kind: 'queue',
      why: "«refunds» is mid-turn, waiting for the owner's permission"
    })
    // «Working» with nothing heard for 12 h has hung: a new chat takes the thread over.
    expect(
      decide([chat({ state: 'working', midTurn: true, lastActivityAt: NOW - 14 * HOUR })])
    ).toMatchObject({
      kind: 'new',
      seedFrom: 'claude_a'
    })
    // A full chat is not continued anyway, so the owner in it does not hold the new one back.
    expect(decide([chat({ ownerAt: NOW - 5 * MIN, contextPct: 70 })])).toMatchObject({
      kind: 'new',
      seedFrom: 'claude_a'
    })
  })

  it('opens a new chat however many others are live on the project', () => {
    const others = [
      chat({ sessionId: 'claude_b', address: 'acme-api/docs', state: 'working', name: 'docs' }),
      chat({ sessionId: 'claude_c', address: 'acme-api/ci', state: 'waiting', name: 'ci' })
    ]
    expect(decide(others)).toMatchObject({ kind: 'new', seedFrom: null })
  })
})

describe('HQ+ session dispatcher: handoffs', () => {
  const handoff = (over: Partial<Parameters<typeof decideHqHandoff>[0]> = {}) =>
    decideHqHandoff({
      raisedAt: NOW - 5 * MIN,
      session: chat({ ownerAt: NOW - 20 * MIN }),
      limitStopped: false,
      graceMs: HQ_SESSION_HANDOFF_GRACE_MS,
      now: NOW,
      ...over
    })

  it('starts a handoff the owner left for its grace, never one on his screen', () => {
    expect(handoff({ raisedAt: NOW - MIN })).toMatchObject({ start: false })
    expect(handoff()).toEqual({ start: true, why: '«refunds» handed off 5 min ago' })
    expect(handoff({ session: chat({ ownerAt: NOW, onScreen: true }) })).toEqual({
      start: false,
      why: 'the owner is looking at «refunds»'
    })
    // Shown in a window behind another app, or looked at a minute ago: not in front of him now.
    expect(handoff({ session: chat({ ownerAt: NOW, onScreen: false }) })).toMatchObject({
      start: true
    })
  })

  it('with the auto start, goes at once, even beside the chat on his screen, but not past a limit', () => {
    const auto = { graceMs: HQ_SESSION_HANDOFF_AUTO_GRACE_MS, auto: true }
    expect(handoff({ ...auto, raisedAt: NOW - 5_000 })).toEqual({
      start: true,
      why: '«refunds» handed off 5 s ago'
    })
    expect(
      handoff({ ...auto, raisedAt: NOW, session: chat({ ownerAt: NOW, onScreen: true }) })
    ).toMatchObject({ start: true })
    expect(handoff({ ...auto, limitStopped: true })).toMatchObject({ start: false })
  })

  it('waits while the chat that handed off is stopped on a limit', () => {
    expect(handoff({ limitStopped: true })).toEqual({
      start: false,
      why: 'its chat stopped on a limit; the new one waits until it lifts'
    })
  })
})

describe('HQ+ session dispatcher: a chat that handed off (hq-handoff-parked)', () => {
  it('gives the thread to the chat that continues it, while the old one still finishes its turn', () => {
    const decision = decide([
      chat({
        sessionId: 'claude_old',
        midTurn: true,
        state: 'working',
        lastActivityAt: NOW - MIN,
        handedOffTo: 'claude_new'
      }),
      chat({ sessionId: 'claude_new', lastActivityAt: NOW - 5 * MIN, contextPct: 10 })
    ])
    expect(decision).toMatchObject({ kind: 'continue', sessionId: 'claude_new' })
  })
})

describe('old Lead close after a handover (chat-kept-while-shown, 05.12)', () => {
  const movedAt = NOW - 10 * 60_000
  it('waits while the old Lead is in sight — sidebar, split or an unfocused window', () => {
    expect(decideHqLeadClose({ session: chat({ shown: true }), movedAt, now: NOW })).toMatchObject({
      close: false
    })
    expect(
      decideHqLeadClose({ session: chat({ onScreen: true }), movedAt, now: NOW })
    ).toMatchObject({ close: false })
    expect(decideHqLeadClose({ session: chat(), movedAt, now: NOW })).toEqual({ close: true })
  })

  it('waits for its turn to end, however long ago its chats moved', () => {
    const session = chat({ midTurn: true })
    expect(decideHqLeadClose({ session, movedAt: NOW - 24 * 60 * 60_000, now: NOW })).toMatchObject(
      { close: false }
    )
  })
})
