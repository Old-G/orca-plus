// Custom build (hq-autoclose-seconds, T2 22.12): a chat that finished closes by itself, within seconds — its
// own successor does not hold it, and nothing typed or sent to it is lost.
import { afterEach, describe, expect, it } from 'vitest'
import type { HqLiveSession } from '../../shared/hq-sessions'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import { hqSameThread } from './hq-same-thread'
import { readOwnerReplies } from './hq-owner-replies'
import { decideHqChatCleanup } from './hq-session-cleanup'
import type { HqSessionsDeps } from './hq-session-journal'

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
