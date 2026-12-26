// Custom build (hq-autoclose-seconds, T2 22.12): a chat that finished closes by itself, within seconds — its
// own successor does not hold it, and nothing typed or sent to it is lost.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HqLiveSession } from '../../shared/hq-sessions'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import { createHqFinishedChats, hqTurnOf, type HqFinishedChats } from './hq-finished-chats'
import { decideHqChatCleanup } from './hq-session-cleanup'
import type { HqSessionsDeps } from './hq-session-journal'
import { createHqSessions, type HqSessionsService } from './hq-sessions'

const SEC = 1_000
const MIN = 60 * SEC
const T0 = new Date(2026, 11, 22, 2, 0).getTime()
const CAN_CLOSE = 'DONE · готово.\n\nЧат можно закрывать'

function chat(sessionId: string, over: Partial<HqLiveSession> = {}): HqLiveSession {
  return {
    sessionId,
    address: `acme-api/${sessionId}`,
    project: 'acme-api',
    workspace: 'acme',
    worktreeId: 'r-api::/w/api',
    name: sessionId,
    state: 'done',
    midTurn: false,
    lastActivityAt: T0 - 5 * MIN,
    contextPct: 20,
    ownerAt: null,
    onScreen: false,
    tabOpen: true,
    role: 'worker',
    ...over
  }
}

const open: PulseDb[] = []
function pulse(): PulseDb {
  const db = new PulseDb(':memory:')
  open.push(db)
  return db
}
afterEach(() => {
  for (const db of open.splice(0)) {
    db.close()
  }
})

describe('a chain of chats on one thread (T2)', () => {
  const working = { state: 'working', midTurn: true } as const
  const decide = (
    sessions: HqLiveSession[],
    launches: Record<string, string>,
    over: Partial<Parameters<typeof decideHqChatCleanup>[0]> = {}
  ): string[] =>
    decideHqChatCleanup({
      sessions,
      onRow: new Set(),
      launch: (id) => (launches[id] ? { by: launches[id], at: T0 - 60 * MIN } : null),
      hasReport: () => true,
      lastSaid: () => ({ text: CAN_CLOSE, at: T0 - 5 * MIN }),
      planLeads: [],
      now: T0,
      ...over
    }).map((action) => `${action.sessionId}:${action.reason}`)

  it('a successor chat does not hold its predecessor open', () => {
    const first = chat('one', { address: 'acme-api/w-export', name: 'W · Export' })
    const next = chat('two', { address: 'acme-api/w-export-2', name: 'W · Export', ...working })
    const launches = { one: 'lead', two: 'one' }
    expect(decide([first, next], launches)).toEqual(['one:owner'])
    // The successor holds the plan row now: its predecessor is parked, whatever its last line.
    expect(
      decide([first, next], launches, {
        onRow: new Set(['two']),
        lastSaid: () => ({ text: 'Передал чату 2.', at: T0 - 5 * MIN })
      })
    ).toEqual(['one:parked'])
    // A third chat goes on with the second, whatever either is called.
    const third = chat('three', { address: 'acme-api/w-export-3', name: null, ...working })
    const second = chat('two', { address: 'acme-api/w-export-2', name: 'W · Export' })
    expect(decide([first, second, third], { ...launches, three: 'two' })).toContain('two:owner')
    // Two tasks may differ by a number alone: there is no `dev` they both go on with, and one name proves nothing.
    const task = chat('one', { address: 'acme-api/dev-100', name: 'Export' })
    const other = chat('two', { address: 'acme-api/dev-101', name: 'Export', ...working })
    expect(decide([task, other], launches)).toEqual([])
  })

  it('is not made a Lead by its own successor, only by the chats it runs', () => {
    const db = pulse()
    const chats = { one: 'acme/w-export', two: 'acme/w-export-2', three: 'acme/w-page' }
    db.noteSessions(
      Object.entries(chats).map(([sessionId, address]) => ({
        sessionId,
        address,
        agent: 'claude',
        worktreeId: 'tree',
        workspace: 'room',
        project: 'acme',
        state: 'working' as const,
        contextPct: null,
        taskRef: null,
        parentSessionId: null,
        at: 1
      }))
    )
    db.chats.link({ sessionId: 'two', parentSessionId: 'one', via: 'launch', at: 2 })
    db.chats.link({ sessionId: 'three', parentSessionId: 'two', via: 'launch', at: 3 })
    expect([...db.chats.coordinators(Object.keys(chats)).keys()]).toEqual(['two'])
  })
})

describe('the close follows the turn, not the two-minute sweep (T2)', () => {
  let db: PulseDb
  let live: HqLiveSession[]
  let replies: Record<string, { text: string; at: number }>
  let closed: string[]
  let finished: HqFinishedChats
  let service: HqSessionsService
  let closing: (() => Promise<void>) | null
  let why: Map<string, string | null>
  /** The chats something waits in, and what happens while a queue is read. */
  let waits: Set<string>
  let reading: (() => void) | null
  /** The chats the owner opened himself, and when he last had each in front of him. */
  let his: Set<string>
  let seen: Map<string, number>

  beforeEach(() => {
    vi.useFakeTimers({ now: T0 })
    db = pulse()
    live = []
    replies = {}
    closed = []
    closing = null
    why = new Map()
    waits = new Set()
    reading = null
    his = new Set()
    seen = new Map()
    service = createHqSessions({
      queueHold: async (sessionId) => {
        reading?.()
        return waits.has(sessionId) ? 'undelivered: 1 in its queue' : null
      },
      held: (sessionId, _label, reason) => why.set(sessionId, reason),
      mode: () => 'off',
      enabled: () => true,
      autoHandoff: () => true,
      roomOf: async () => 'acme',
      dispatcherCaller: () => ({ cwd: '/hq' }),
      pulse: {
        list: (query) => db.listJournal(query),
        record: (inputs) => db.recordJournal(inputs),
        noteSessions: (inputs) => db.noteSessions(inputs),
        getSession: (sessionId) => db.getSession(sessionId),
        releaseAddress: () => true
      },
      subagentsHold: () => null,
      live: async () => live,
      offers: () => [],
      planLeads: async () => [],
      planRowChats: () => new Set(),
      launchOf: () => null,
      liveSessionOf: (sessionId) => sessionId,
      wentOn: (sessionId) => live.some((s) => s.sessionId === sessionId && !!s.handedOffTo),
      closeChat: async (sessionId) => {
        await closing?.()
        closed.push(sessionId)
        live = live.filter((session) => session.sessionId !== sessionId)
        return true
      },
      cleanupMode: () => 'on',
      sync: async () => {},
      now: Date.now,
      lastReply: async (sessionId) => replies[sessionId] ?? null,
      ownerOpened: async (ids) => new Set(ids.filter((id) => his.has(id))),
      seenAt: (sessionId) => seen.get(sessionId) ?? 0,
      log: () => {}
    } as Partial<HqSessionsDeps> as HqSessionsDeps)
    finished = createHqFinishedChats((ids, retry) => service.closeFinished(ids, retry))
  })
  afterEach(() => {
    finished.dispose()
    vi.useRealTimers()
  })

  /** The chat's turn ends now with these words, as its status event says. */
  const turnEnds = (sessionId: string, text: string, over: Partial<HqLiveSession> = {}): void => {
    const at = Date.now()
    live = [
      ...live.filter((session) => session.sessionId !== sessionId),
      chat(sessionId, { role: null, lastActivityAt: at, ...over })
    ]
    replies[sessionId] = { text, at }
    finished.ended(sessionId, at)
  }

  it('closes a finished chat within seconds of its last turn', async () => {
    turnEnds('mine', CAN_CLOSE)
    turnEnds('asks', 'Готово.\nНе закрывай: жду Ann')
    // Why not at once: the turn's other Stop hooks still write its summary.
    await vi.advanceTimersByTimeAsync(9 * SEC)
    expect(closed).toEqual([])
    await vi.advanceTimersByTimeAsync(3 * SEC)
    expect(closed).toEqual(['mine'])
    await vi.advanceTimersByTimeAsync(10 * MIN)
    expect(closed).toEqual(['mine'])
  })

  it('a turn that starts meanwhile keeps the chat, and one that ends during a close is not lost', async () => {
    turnEnds('again', CAN_CLOSE)
    await vi.advanceTimersByTimeAsync(5 * SEC)
    finished.started('again')
    live = [chat('again', { role: null, state: 'working', midTurn: true })]
    await vi.advanceTimersByTimeAsync(MIN)
    expect(closed).toEqual([])

    let release = (): void => {}
    closing = () => new Promise((resolve) => (release = resolve))
    turnEnds('slow', CAN_CLOSE)
    await vi.advanceTimersByTimeAsync(11 * SEC)
    turnEnds('late', CAN_CLOSE)
    // The timer's sweep starts while the first close still runs: neither closes a chat twice.
    const sweep = service.sweep({ run: true })
    await vi.advanceTimersByTimeAsync(11 * SEC)
    closing = null
    release()
    await vi.advanceTimersByTimeAsync(SEC)
    await sweep
    expect(closed.toSorted()).toEqual(['late', 'slow'])
  })

  it('keeps a finished chat the owner looks at and closes it once he leaves, not 30 minutes later', async () => {
    const look = (over: Partial<HqLiveSession>): void => {
      live = live.map((session) => ({ ...session, ...over }))
    }
    turnEnds('mine', CAN_CLOSE)
    turnEnds('wrote', CAN_CLOSE)
    turnEnds('plain', 'DONE · готово.')
    look({ shown: true, ownerAt: Date.now() })
    await vi.advanceTimersByTimeAsync(5 * MIN)
    expect(closed).toEqual([])
    // He leaves the tabs; in one of them he wrote something after the closing line.
    look({ shown: false, ownerAt: Date.now() })
    delete replies.wrote
    for (const session of live) {
      finished.ended(session.sessionId)
    }
    await vi.advanceTimersByTimeAsync(12 * SEC)
    expect(closed).toEqual(['mine'])
  })

  it('a chat the owner opened stays open until he has seen its last reply', async () => {
    his.add('mine')
    // He looked at it before the answer came, then went elsewhere.
    seen.set('mine', T0 - SEC)
    turnEnds('mine', CAN_CLOSE)
    await vi.advanceTimersByTimeAsync(10 * MIN)
    await service.sweep({ run: true })
    expect(closed).toEqual([])
    expect(why.get('mine')).toMatch(/^unseen: /)
  })

  it('a chat the owner opened closes by itself once he has seen the reply and left', async () => {
    his.add('mine')
    turnEnds('mine', CAN_CLOSE)
    await vi.advanceTimersByTimeAsync(MIN)
    live = live.map((session) => ({ ...session, shown: true, ownerAt: Date.now() }))
    await vi.advanceTimersByTimeAsync(MIN)
    expect(closed).toEqual([])
    live = live.map((session) => ({ ...session, shown: false }))
    seen.set('mine', Date.now())
    finished.ended('mine')
    await vi.advanceTimersByTimeAsync(12 * SEC)
    expect(closed).toEqual(['mine'])
  })

  const LONG = `${'разбор '.repeat(300)}\n\nЧат можно закрывать`
  /** He has the reply in front of him, then leaves the chat. */
  const reads = (sessionId: string): void => {
    seen.set(sessionId, Date.now())
    finished.ended(sessionId)
  }

  it('a long answer he opened is kept an hour after he leaves it, then closes by itself', async () => {
    his.add('long').add('short')
    turnEnds('long', LONG)
    turnEnds('short', CAN_CLOSE)
    turnEnds('worker', LONG)
    await vi.advanceTimersByTimeAsync(MIN)
    expect(closed).toEqual(['worker'])
    reads('long')
    reads('short')
    await vi.advanceTimersByTimeAsync(59 * MIN)
    await service.sweep({ run: true })
    expect(closed).toEqual(['worker', 'short'])
    expect(why.get('long')).toMatch(/^reading: /)
    await vi.advanceTimersByTimeAsync(2 * MIN)
    await service.sweep({ run: true })
    expect(closed).toEqual(['worker', 'short', 'long'])
  })

  it('the hour starts anew with the reply to his next message', async () => {
    his.add('long')
    turnEnds('long', LONG)
    await vi.advanceTimersByTimeAsync(MIN)
    reads('long')
    await vi.advanceTimersByTimeAsync(50 * MIN)
    turnEnds('long', LONG)
    await vi.advanceTimersByTimeAsync(MIN)
    reads('long')
    await vi.advanceTimersByTimeAsync(30 * MIN)
    await service.sweep({ run: true })
    expect(closed).toEqual([])
    await vi.advanceTimersByTimeAsync(31 * MIN)
    await service.sweep({ run: true })
    expect(closed).toEqual(['long'])
  })

  it.each([
    ['says it can close', LONG],
    ['has no closing words', 'разбор '.repeat(300)]
  ])('a two-day-old long answer he has just read is not closed as stale: %s', async (_, text) => {
    his.add('old')
    turnEnds('old', text)
    await vi.advanceTimersByTimeAsync(49 * 60 * MIN)
    reads('old')
    await vi.advanceTimersByTimeAsync(40 * MIN)
    await service.sweep({ run: true })
    expect(closed).toEqual([])
    await vi.advanceTimersByTimeAsync(21 * MIN)
    await service.sweep({ run: true })
    expect(closed).toEqual(['old'])
  })

  it('a look that lands between the sweep’s decision and the close keeps the chat', async () => {
    his.add('long')
    turnEnds('long', LONG)
    let looks = 0
    vi.spyOn(seen, 'get').mockImplementation(() =>
      looks++ === 0 ? Date.now() + MIN - 2 * 60 * MIN : Date.now()
    )
    live = live.map((session) => ({ ...session, lastActivityAt: T0 - 3 * 60 * MIN }))
    replies.long = { text: LONG, at: T0 - 3 * 60 * MIN }
    await service.sweep({ run: true })
    expect(closed).toEqual([])
    expect(why.get('long')).toMatch(/^reading: /)
  })

  it('an automation run that says it can close still closes at once', async () => {
    his.add('mine')
    turnEnds('mine', CAN_CLOSE)
    turnEnds('run', CAN_CLOSE)
    await vi.advanceTimersByTimeAsync(12 * SEC)
    expect(closed).toEqual(['run'])
  })

  it('a newer reply that lands before the close is checked anew', async () => {
    his.add('mine')
    turnEnds('mine', CAN_CLOSE)
    seen.set('mine', Date.now())
    waits.add('mine')
    // The close reads the queue last; until then the reply he saw is replaced by one he has not.
    const first = replies.mine
    let reads = 0
    Object.defineProperty(replies, 'mine', {
      get: () => (reads++ < 2 ? first : { text: CAN_CLOSE, at: T0 + SEC })
    })
    waits.clear()
    await vi.advanceTimersByTimeAsync(12 * SEC)
    expect(closed).toEqual([])
    expect(why.get('mine')).toMatch(/^unseen: /)
  })

  it('its own BLOCKED does not hold a chat its live successor goes on with (T29)', async () => {
    const next = chat('two', { state: 'working', midTurn: true })
    const blocked = 'T5 BLOCKED: нужен чат 2\nНе закрывай: жду чат 2'
    live = [next]
    turnEnds('one', blocked)
    await vi.advanceTimersByTimeAsync(MIN)
    expect(closed).toEqual([])
    turnEnds('one', blocked, { handedOffTo: 'two' })
    await vi.advanceTimersByTimeAsync(12 * SEC)
    expect(closed).toEqual(['one'])
  })

  it('a chat with anything in its queue stays open', async () => {
    const stuck = ['one', 'two', 'three', 'four', 'five']
    for (const sessionId of stuck) {
      waits.add(sessionId)
      turnEnds(sessionId, CAN_CLOSE)
    }
    await vi.advanceTimersByTimeAsync(12 * SEC)
    expect(closed).toEqual([])
    for (const sessionId of stuck) {
      expect(why.get(sessionId)).toMatch(/^undelivered: /)
    }

    // The sweep closes five chats at most, the quietest first: the stuck ones must not take every place.
    replies.free = { text: CAN_CLOSE, at: Date.now() }
    live = [...live, chat('free', { role: null, lastActivityAt: Date.now() })]
    await vi.advanceTimersByTimeAsync(MIN)
    await service.sweep({ run: true })
    expect(closed).toEqual(['free'])
    // Nothing waits in it any more: it closes by itself then.
    waits.delete('three')
    await vi.advanceTimersByTimeAsync(10 * MIN)
    await service.sweep({ run: true })
    expect(closed).toEqual(['free', 'three'])
  })

  it('a turn that takes the message while its queue is read keeps the chat open', async () => {
    turnEnds('one', CAN_CLOSE)
    reading = () => {
      live = [chat('one', { role: null, state: 'working', midTurn: true })]
    }
    await vi.advanceTimersByTimeAsync(12 * SEC)
    expect(closed).toEqual([])
  })

  it('reads a turn end from the chat’s own status event, never from a replayed one', () => {
    const event = {
      paneKey: 'structured-agent-session-claude_one:0',
      tabId: 'structured-agent-session-claude_one',
      stateStartedAt: T0,
      payload: { state: 'working', mainAgent: { state: 'done' } }
    } as unknown as Parameters<typeof hqTurnOf>[0]
    // A background command keeps the row working after the turn itself ended.
    expect(hqTurnOf(event)).toEqual({ sessionId: 'claude_one', ended: true, at: T0 })
    expect(hqTurnOf({ ...event, isReplay: true })).toBeNull()
    expect(hqTurnOf({ ...event, tabId: 'terminal-1', paneKey: 'terminal-1:0' })).toBeNull()
  })
})
