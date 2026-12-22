// Custom build (hq-autoclose-seconds, T2 22.12): a chat that finished closes by itself, within seconds — its
// own successor does not hold it, and nothing typed or sent to it is lost.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HqChatSendResult } from '../../shared/hq-journal'
import type { HqLiveSession } from '../../shared/hq-sessions'
import type { HqPlanLeadRef } from '../hq-journal/hq-lead-plan-line'
import { hqReassignNotices } from '../hq-journal/hq-lead-reassign-notices'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import {
  restartAlarmsPrompt,
  shipRestartPrompt
} from '../orca-plus/ship-restart/ship-restart-notice'
import { createHqFinishedChats, hqTurnOf, type HqFinishedChats } from './hq-finished-chats'
import { hqSameThread } from './hq-same-thread'
import { readOwnerReplies } from './hq-owner-replies'
import { decideHqChatCleanup } from './hq-session-cleanup'
import type { HqSessionsDeps } from './hq-session-journal'
import { createHqSessions, type HqSessionsService } from './hq-sessions'
import { hqOldLeadStopPrompt } from './hq-session-lead-handover'
import type { HqUndelivered } from './hq-undelivered'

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
    // The next tasks' addresses differ by a number too, and its own worker is no successor either.
    const task = chat('one', { address: 'acme-api/dev-12', name: 'DEV-12 export' })
    const other = chat('two', { address: 'acme-api/dev-13', name: 'DEV-13 import', ...working })
    expect(decide([task, other], launches)).toEqual([])
    expect(hqSameThread(chat('a', { name: null }), chat('b', { name: null }))).toBe(false)
  })

  it('is not made a Lead by its own successor, only by the chats it runs', () => {
    const db = pulse()
    const ids = ['one', 'two', 'three']
    db.noteSessions(
      ids.map((sessionId) => ({
        sessionId,
        address: `acme/${sessionId}`,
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
    const continues = (child: string, parent: string): boolean =>
      child === 'two' && parent === 'one'
    expect([...db.chats.coordinators(ids)]).toEqual([
      ['one', 'lead'],
      ['two', 'sublead']
    ])
    expect([...db.chats.coordinators(ids, continues)]).toEqual([['two', 'sublead']])
  })
})

describe('the sweep log names what really keeps a chat open (T2)', () => {
  it('says too fresh, unread, whom it coordinates or what it waits for, and never loses «on screen»', async () => {
    const said: Record<string, string> = {
      asks: 'Готово. Выкатить сейчас?',
      blocked: 'T2 BLOCKED: нет доступа',
      shown: CAN_CLOSE
    }
    const live = [
      chat('fresh', { lastActivityAt: T0 - 2 * SEC }),
      chat('unread'),
      chat('boss'),
      chat('kid', { state: 'working', midTurn: true }),
      chat('planned'),
      chat('asks'),
      chat('blocked'),
      chat('shown', { shown: true })
    ]
    const read = await readOwnerReplies(
      {
        lastReply: async (id: string) => {
          if (id === 'unread') {
            throw new Error('the latest turn has no confirmed reply')
          }
          return { text: said[id] ?? 'DONE · готово.', at: T0 - 5 * MIN }
        }
      } as Partial<HqSessionsDeps> as HqSessionsDeps,
      live,
      T0
    )
    const why = new Map<string, string | null>()
    decideHqChatCleanup({
      sessions: live,
      onRow: new Set(),
      doneRow: new Set(live.map((session) => session.sessionId)),
      launch: (id) => ({ by: id === 'kid' ? 'boss' : 'lead', at: T0 - 60 * MIN }),
      hasReport: () => true,
      lastSaid: (id) => read.get(id),
      planLeads: [{ file: 'p.md', current: ['acme-api/planned'], was: [], text: '' }],
      held: (id, _label, reason) => why.set(id, reason),
      now: T0
    })
    expect(why.get('fresh')).toMatch(/^tooFresh/)
    expect(why.get('unread')).toMatch(/^unread/)
    expect(why.get('boss')).toBe('coordinates: it launched acme-api/kid, still open')
    expect(why.get('planned')).toMatch(/^leadsPlan/)
    expect(why.get('asks')).toMatch(/^asks/)
    expect(why.get('blocked')).toMatch(/^waits/)
    expect(why.get('shown')).toMatch(/^inSight/)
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
  let queues: Map<string, HqUndelivered[] | 'unreadable'>
  let leads: Record<string, string>
  let letters: { from: string | null | undefined; address: string; text: string }[]
  let why: Map<string, string | null>
  let plans: HqPlanLeadRef[]
  /** What happens while the close does this step. */
  let during: Partial<Record<'send' | 'lead' | 'move' | 'plans', () => unknown>>
  let edited: Set<string>
  let reopened: string[]

  beforeEach(() => {
    vi.useFakeTimers({ now: T0 })
    db = pulse()
    live = []
    replies = {}
    closed = []
    closing = null
    queues = new Map()
    leads = {}
    letters = []
    why = new Map()
    plans = []
    during = {}
    edited = new Set()
    reopened = []
    const queueOf = (sessionId: string): HqUndelivered[] => {
      const queue = queues.get(sessionId) ?? []
      if (queue === 'unreadable') {
        throw new Error('the journal is busy')
      }
      return queue
    }
    service = createHqSessions({
      chatQueue: {
        undelivered: async (sessionId) => [...queueOf(sessionId)],
        move: async (from, to, ids) => {
          queues.set(to, [...queueOf(to), ...queueOf(from).filter(({ id }) => ids.has(id))])
          queues.set(
            from,
            queueOf(from).filter(({ id }) => !ids.has(id))
          )
          await during.move?.()
        },
        withdraw: async (sessionId, messages) => {
          const gone = ({ id, text }: HqUndelivered): boolean =>
            !edited.has(id) && messages.some((sent) => sent.id === id && sent.text === text)
          queues.set(
            sessionId,
            queueOf(sessionId).filter((message) => !gone(message))
          )
        }
      },
      openLeadOf: async (sessionId) => {
        await during.lead?.()
        return leads[sessionId] ?? null
      },
      reopenChat: async (sessionId) => {
        reopened.push(sessionId)
      },
      send: async (caller, message) => {
        await during.send?.()
        letters.push({ from: caller.sessionId, ...message })
        return {} as HqChatSendResult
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
      planLeads: async () => {
        await during.plans?.()
        return plans
      },
      launchedBy: () => null,
      reassignLead: async () => ({ ok: true, moved: 1 }),
      planRowChats: () => new Set(),
      launchOf: () => null,
      liveSessionOf: (sessionId) => sessionId,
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

  it('hands undelivered messages on before closing', async () => {
    const asked: HqUndelivered = { id: 'm1', text: 'Ann: export to CSV too', relayable: true }
    const typed: HqUndelivered = { id: 'm2', text: 'and look at this file', relayable: false }
    // Orca+'s own words about the chat are no news once it is finished: they go nowhere and hold nothing.
    const [from, to] = ['acme/lead', 'acme/lead-2'].map((address) => ({
      address,
      sessionId: address,
      name: null
    }))
    const stale = [
      hqReassignNotices({ from, to, moved: [], by: 'Ann', plans: [], whole: true, held: null })
        .chat,
      hqReassignNotices({
        from: null,
        to,
        moved: [],
        by: 'Ann',
        plans: [],
        whole: true,
        held: null
      }).chat,
      restartAlarmsPrompt('1a2b3c4')
    ].map((text, index): HqUndelivered => ({ id: `s${index}`, text, relayable: true }))

    // The chat that continues this one takes everything, the owner's own words and files too.
    turnEnds('next', 'Работаю.', { state: 'working', midTurn: true })
    queues.set('done', [asked, ...stale, typed])
    turnEnds('done', CAN_CLOSE, { handedOffTo: 'next' })
    // No chat continues this one: its Lead gets what other chats wrote, in one letter from the chat itself.
    const check: HqUndelivered = { id: 'm3', text: shipRestartPrompt('1a2b3c4'), relayable: true }
    queues.set('worker', [asked, ...stale, check])
    leads.worker = 'lead'
    turnEnds('worker', CAN_CLOSE)
    queues.set('told', [...stale])
    turnEnds('told', CAN_CLOSE)
    await vi.advanceTimersByTimeAsync(12 * SEC)
    expect(closed.toSorted()).toEqual(['done', 'told', 'worker'])
    expect(queues.get('next')).toEqual([asked, typed])
    expect(letters).toHaveLength(1)
    expect(letters[0]).toMatchObject({ from: 'worker', address: 'lead' })
    expect(letters[0].text).toContain(asked.text)
    expect(letters[0].text).toContain(check.text)
    expect(letters[0].text).not.toMatch(/your Lead changed|you have a Lead now|\(выкатка\)/)
    // Left waiting, they would keep the closed chat open in the host, and its merged worktree with it.
    expect(['done', 'worker', 'told'].map((id) => queues.get(id))).toEqual([[], [], []])
  })
  it('stays open for messages nobody can take, and lets the other finished chats close', async () => {
    const asked: HqUndelivered = { id: 'm1', text: 'Ann: export to CSV too', relayable: true }
    const notice: HqUndelivered = {
      id: 's1',
      text: restartAlarmsPrompt('1a2b3c4'),
      relayable: true
    }
    queues.set('alone', [asked, notice])
    queues.set('typed', [{ ...asked, relayable: false }])
    // The owner wrote his own words into a notice.
    queues.set('four', [{ ...notice, relayable: false }])
    leads.typed = 'lead'
    queues.set('broken', 'unreadable')
    leads.broken = 'lead'
    const stuck = ['alone', 'typed', 'broken', 'four', 'five']
    for (const sessionId of stuck) {
      queues.set(sessionId, queues.get(sessionId) ?? [asked])
      turnEnds(sessionId, CAN_CLOSE)
    }
    await vi.advanceTimersByTimeAsync(12 * SEC)
    expect(closed).toEqual([])
    expect(letters).toEqual([])
    for (const sessionId of stuck) {
      expect(why.get(sessionId)).toMatch(/^undelivered: /)
    }
    expect(queues.get('alone')).toEqual([asked, notice])

    // The sweep closes five chats at most, the quietest first: the stuck ones must not take every place.
    replies.free = { text: CAN_CLOSE, at: Date.now() }
    live = [...live, chat('free', { role: null, lastActivityAt: Date.now() })]
    await vi.advanceTimersByTimeAsync(MIN)
    await service.sweep({ run: true })
    expect(closed).toEqual(['free'])
    // A Lead opens later: the chat closes by itself then.
    leads.alone = 'lead'
    await vi.advanceTimersByTimeAsync(10 * MIN)
    await service.sweep({ run: true })
    expect(closed).toEqual(['free', 'alone'])
    expect(letters.map(({ from }) => from)).toEqual(['alone'])
  })

  it('an old Lead’s undelivered messages go to the new Lead before its tab closes', async () => {
    const report: HqUndelivered = { id: 'r1', text: 'BLOCKED · T4 · export', relayable: true }
    const stop: HqUndelivered = {
      id: 'r2',
      text: hqOldLeadStopPrompt('acme/lead-2'),
      relayable: true
    }
    plans = [{ file: 'plan.md', current: ['acme/lead-2'], was: ['acme/lead-1'], text: '' }]
    live = [
      chat('one', { address: 'acme/lead-1', role: 'lead' }),
      chat('two', { address: 'acme/lead-2', role: 'lead', state: 'working', midTurn: true })
    ]
    queues.set('one', [report, stop])
    queues.set('two', 'unreadable')
    await service.sweep({ run: true })
    await vi.advanceTimersByTimeAsync(5 * MIN)
    await service.sweep({ run: true })
    expect(closed).toEqual([])
    expect(queues.get('one')).toEqual([report, stop])
    queues.set('two', [])
    // One that comes while the tab closes is not left behind either.
    const late: HqUndelivered = { id: 'r3', text: 'DONE · T5 · import', relayable: true }
    closing = async () => void queues.set('one', [late, stop])
    await service.sweep({ run: true })
    expect(closed).toEqual(['one'])
    expect(queues.get('two')).toEqual([report, late])
  })

  it('a chat whose successor cannot take its messages stays open', async () => {
    const asked: HqUndelivered = { id: 'm1', text: 'Ann: export to CSV too', relayable: true }
    const close = async (): Promise<boolean> => closed.push('old') > 0
    queues.set('old', [asked])
    // It closed meanwhile: what moved there would lie in History. An open question still reads as waiting.
    for (const state of ['closed', 'waiting'] as const) {
      live = [chat('new', { state, tabOpen: false })]
      expect(await service.closeTakenOver('old', 'new', close)).toBe(false)
    }
    // Just started by the handoff, it works before its tab is listed.
    live = [chat('new', { state: 'working', midTurn: true, tabOpen: false })]
    queues.set('new', 'unreadable')
    expect(await service.closeTakenOver('old', 'new', close)).toBe(false)
    expect(queues.get('old')).toEqual([asked])
    expect(closed).toEqual([])
    queues.set('new', [])
    expect(await service.closeTakenOver('old', 'new', close)).toBe(true)
    expect(closed).toEqual(['old'])
    expect(queues.get('new')).toEqual([asked])
  })

  it('hands a message on once, however its close, a handoff and a new turn meet', async () => {
    const asked: HqUndelivered = { id: 'm1', text: 'Ann: export to CSV too', relayable: true }
    leads.worker = 'lead'
    leads.busy = 'lead'
    queues.set('worker', [asked])
    let handoff: Promise<boolean> | undefined
    during.send = async () => {
      handoff = service.closeTakenOver('worker', 'next', async () => true)
      await new Promise((resolve) => setTimeout(resolve, SEC))
    }
    turnEnds('worker', CAN_CLOSE)
    await vi.advanceTimersByTimeAsync(15 * SEC)
    expect(await handoff).toBe(true)
    expect(letters).toHaveLength(1)
    expect(queues.get('next') ?? []).toEqual([])

    // A turn takes the message while the plans are read for its Lead: there is nothing left to send on.
    queues.set('busy', [asked])
    during.lead = () => queues.set('busy', [])
    turnEnds('busy', CAN_CLOSE)
    await vi.advanceTimersByTimeAsync(15 * SEC)
    expect(letters).toHaveLength(1)
  })

  it('sends a message on again only when its words changed since the letter', async () => {
    const asked: HqUndelivered = { id: 'm1', text: 'Ann: export to CSV too', relayable: true }
    leads.worker = 'lead'
    queues.set('worker', [asked])
    edited.add('m1')
    turnEnds('worker', CAN_CLOSE)
    await vi.advanceTimersByTimeAsync(12 * SEC)
    await vi.advanceTimersByTimeAsync(10 * MIN)
    await service.sweep({ run: true })
    expect(closed).toEqual([])
    expect(letters).toHaveLength(1)
    edited.clear()
    queues.set('worker', [{ ...asked, text: 'Ann: export to XLSX instead' }])
    await vi.advanceTimersByTimeAsync(10 * MIN)
    await service.sweep({ run: true })
    expect(letters).toHaveLength(2)
    expect(letters[1].text).toContain('XLSX')
    expect(closed).toEqual(['worker'])
  })

  it('brings a chat back when nobody can take what came while its tab closed', async () => {
    turnEnds('plain', CAN_CLOSE)
    await vi.advanceTimersByTimeAsync(12 * SEC)
    expect(db.listJournal({ sessionId: 'plain', limit: 5 })).not.toEqual([])
    const typed: HqUndelivered = { id: 'm1', text: 'wait, one more thing', relayable: false }
    closing = async () => void queues.set('done', [typed])
    turnEnds('done', CAN_CLOSE)
    await vi.advanceTimersByTimeAsync(12 * SEC)
    expect(reopened).toEqual(['done'])
    expect(why.get('done')).toMatch(/^undelivered: /)
    expect(db.listJournal({ sessionId: 'done', limit: 5 })).toEqual([])
    // The chat that took it over may close while its tab does.
    live = [chat('new')]
    const taken = await service.closeTakenOver('old', 'new', async () => {
      live = []
      queues.set('old', [typed])
      return true
    })
    expect(taken).toBe(false)
    expect(reopened).toEqual(['done', 'old'])
  })

  it('an old Lead’s close looks again: its new Lead may have closed, its own turn started', async () => {
    const report: HqUndelivered = { id: 'r1', text: 'BLOCKED · T4 · export', relayable: true }
    const old = chat('one', { address: 'acme/lead-1', role: 'lead' })
    const next = chat('two', { address: 'acme/lead-2', role: 'lead' })
    plans = [{ file: 'plan.md', current: ['acme/lead-2'], was: ['acme/lead-1'], text: '' }]
    live = [old, next]
    queues.set('one', [report])
    await service.sweep({ run: true })
    await vi.advanceTimersByTimeAsync(5 * MIN)
    during.plans = () => (live = [old, { ...next, state: 'closed', tabOpen: false }])
    await service.sweep({ run: true })
    expect(queues.get('one')).toEqual([report])
    expect(closed).toEqual([])
    during = { move: () => (live = [{ ...old, state: 'working', midTurn: true }, next]) }
    live = [old, next]
    await service.sweep({ run: true })
    expect(queues.get('two')).toEqual([report])
    expect(closed).toEqual([])
    during = {}
    live = [old, next]
    await service.sweep({ run: true })
    expect(closed).toEqual(['one'])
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
