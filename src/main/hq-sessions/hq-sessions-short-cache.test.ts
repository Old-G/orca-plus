import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type {
  HqDispatcherCleanupMode,
  HqLiveSession,
  HqSessionDispatchMode,
  HqSessionsResult
} from '../../shared/hq-sessions'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import { createHqSessions, type HqSessionsService } from './hq-sessions'

const HOUR = 60 * 60_000
const T0 = new Date(2026, 11, 22, 10, 0).getTime()
const ON_THREAD = 'acme-api/refunds'

let db: PulseDb
let clock: number
let mode: HqSessionDispatchMode
let cleanup: HqDispatcherCleanupMode
let coldSwitch: boolean
let live: HqLiveSession[]
let reads: number
let plans: number
let readFails: boolean
// The next read of the chats waits for this; the ones after it do not.
let held: Promise<void> | null
let service: HqSessionsService

function chat(sessionId: string, over: Partial<HqLiveSession> = {}): HqLiveSession {
  return {
    sessionId,
    address: null,
    project: 'acme-api',
    workspace: 'acme',
    worktreeId: 'r-api::/w/api',
    name: sessionId,
    state: 'done',
    midTurn: false,
    lastActivityAt: clock - 2 * HOUR,
    contextPct: 20,
    ownerAt: null,
    onScreen: false,
    tabOpen: true,
    role: null,
    ...over
  }
}

const ann = (over: Partial<HqLiveSession> = {}) => chat('ann', { address: ON_THREAD, ...over })
const names = (result: HqSessionsResult) => result.sessions.map((session) => session.sessionId)

function holdNextRead(): () => void {
  let release = (): void => {}
  held = new Promise<void>((resolve) => {
    release = resolve
  })
  return () => release()
}

beforeEach(() => {
  db = new PulseDb(':memory:')
  clock = T0
  mode = 'report'
  cleanup = 'off'
  coldSwitch = false
  live = [ann()]
  reads = 0
  plans = 0
  readFails = false
  held = null
  service = createHqSessions({
    mode: () => mode,
    enabled: () => true,
    autoHandoff: () => false,
    roomOf: async () => 'acme',
    dispatcherCaller: () => ({ cwd: '/hq' }),
    pulse: {
      list: (query) => db.listJournal(query),
      record: (inputs) => db.recordJournal(inputs),
      noteSessions: (inputs) => db.noteSessions(inputs),
      getSession: (sessionId) => db.getSession(sessionId),
      releaseAddress: (sessionId, address, at) => db.releaseSessionAddress(sessionId, address, at)
    },
    live: async () => {
      reads += 1
      const seen = live
      const wait = held
      held = null
      await wait
      if (readFails) {
        throw new Error('the chats could not be read')
      }
      return seen
    },
    pinChat: () => {},
    subagentsHold: () => null,
    send: async () => {
      throw new Error('the message did not go through')
    },
    workspaceFor: async () => ({ worktreeId: 'r-api::/w/api', name: 'Acme API' }),
    launch: async (worktreeId) => ({ ok: true, sessionId: 'new', worktreeId }),
    limit: async () => true,
    nameChat: async () => {},
    deliver: async () => true,
    offers: () => [],
    startHandoff: async () => ({ ok: true }),
    planLeads: async () => {
      plans += 1
      return []
    },
    planRowChats: () => new Set<string>(),
    doneRowChats: async () => new Set(['ann']),
    launchOf: () => ({ at: clock - 3 * HOUR, by: 'lead' }),
    launchedBy: () => null,
    reassignLead: async () => ({ ok: true, moved: 0 }),
    closeChat: async () => true,
    cleanupMode: () => cleanup,
    coldChatHandoff: () => coldSwitch,
    contextTokens: async () => 150_000,
    sync: async () => {},
    now: () => clock,
    log: () => {}
  })
})

afterEach(() => db.close())

describe('the chats list and its short cache', () => {
  it('hq.sessions answers from a short cache', async () => {
    expect(names(await service.sweep())).toEqual(['ann'])
    live = [ann(), chat('bob')]
    clock += 2_900
    expect(names(await service.sweep())).toEqual(['ann'])
    expect(reads).toBe(1)
    clock += 200
    expect(names(await service.sweep())).toEqual(['ann', 'bob'])
    expect(reads).toBe(2)
  })

  it('a plain list never asks for the cleanup plan; run and plan do, and the cache keeps them apart', async () => {
    cleanup = 'report'
    const closes = (result: HqSessionsResult) =>
      result.actions.flatMap((action) => (action.kind === 'cleanup' ? [action.sessionId] : []))
    // Why relative: the lead handover may read the plans too; the cleanup plan reads them once more.
    const plansReadBy = async (options?: { run?: boolean; plan?: boolean }) => {
      const before = plans
      return { closes: closes(await service.sweep(options)), plans: plans - before }
    }
    const plain = await plansReadBy()
    expect(plain.closes).toEqual([])
    const planned = await plansReadBy({ plan: true })
    expect(planned).toEqual({ closes: ['ann'], plans: plain.plans + 1 })
    expect((await plansReadBy()).closes).toEqual([])
    expect((await plansReadBy({ run: true })).closes).toEqual(['ann'])
  })

  it('one read answers everyone waiting for it', async () => {
    const release = holdNextRead()
    const asked = [service.sweep(), service.sweep(), service.sweep()]
    release()
    expect((await Promise.all(asked)).map(names)).toEqual([['ann'], ['ann'], ['ann']])
    expect(reads).toBe(1)
  })

  it.each<[string, () => Promise<unknown>]>([
    ['a run', () => service.sweep({ run: true })],
    ['a pin', () => service.pin('ann', true)],
    ['a dispatch', () => service.dispatch({}, { address: ON_THREAD, prompt: 'Fix the cap' })],
    ['a close', () => service.mayClose('ann', 'handoff')],
    [
      'a cold handoff',
      () => {
        coldSwitch = true
        return service.coldHandoff({ sessionId: 'ann', work: 'Fix the cap', from: null })
      }
    ],
    [
      'a wake',
      () => service.wakeFrom({ sessionId: 'ann', work: 'Fix the cap', deliver: async () => true })
    ]
  ])('after %s the list is read anew', async (_name, change) => {
    await service.sweep()
    await change()
    live = [ann(), chat('bob')]
    expect(names(await service.sweep())).toEqual(['ann', 'bob'])
  })

  it('a dispatch that failed half way drops the list too', async () => {
    mode = 'on'
    await service.sweep()
    const failed = service.dispatch({}, { address: ON_THREAD, prompt: 'Fix the cap' })
    await expect(failed).rejects.toThrow('the message did not go through')
    live = []
    expect(names(await service.sweep())).toEqual([])
  })

  it('what changed no chat keeps the list', async () => {
    coldSwitch = true
    await service.sweep()
    live = [ann({ midTurn: true }), chat('bob')]
    await service.coldHandoff({ sessionId: 'ann', work: 'Fix the cap', from: null })
    await service.dispatch({}, { address: ON_THREAD, prompt: 'Fix the cap', dryRun: true })
    expect(await service.mayClose('ann', 'cleanup')).toMatchObject({ ok: false })
    expect(names(await service.sweep())).toEqual(['ann'])
  })

  it('a read that began before a change answers only those already waiting', async () => {
    const release = holdNextRead()
    const before = service.sweep()
    await service.pin('ann', true)
    live = [ann(), chat('bob')]
    const after = service.sweep()
    expect(names(await after)).toEqual(['ann', 'bob'])
    release()
    expect(names(await before)).toEqual(['ann'])
    expect(names(await service.sweep())).toEqual(['ann', 'bob'])
  })

  it('a failed read is not kept', async () => {
    readFails = true
    await expect(service.sweep()).rejects.toThrow('the chats could not be read')
    readFails = false
    expect(names(await service.sweep())).toEqual(['ann'])
  })

  it('a read that never ends does not hold the list for good', async () => {
    holdNextRead()
    void service.sweep()
    clock += 30_000
    expect(names(await service.sweep())).toEqual(['ann'])
  })

  it('a switched mode is answered under the new one', async () => {
    expect((await service.sweep()).mode).toBe('report')
    mode = 'on'
    expect((await service.sweep()).mode).toBe('on')
    await service.sweep({ plan: true })
    cleanup = 'report'
    await service.sweep({ plan: true })
    expect(reads).toBe(3)
  })

  it('whatever acts on a chat reads the chats itself', async () => {
    await service.sweep()
    live = [ann({ midTurn: true, state: 'working' })]
    expect(await service.mayClose('ann', 'cleanup')).toMatchObject({ ok: false })
    await service.sweep()
    live = []
    expect(await service.live()).toEqual([])
    const { decision } = await service.dispatch(
      {},
      { address: ON_THREAD, prompt: 'Fix the cap', dryRun: true }
    )
    expect(decision.kind).toBe('new')
  })
})
