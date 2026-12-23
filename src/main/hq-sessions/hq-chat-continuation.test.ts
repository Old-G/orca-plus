// Custom build (T29 23.12): a chat whose task a later chat took over closes, with no handoff on record.
import { describe, expect, it } from 'vitest'
import type { HqLiveSession } from '../../shared/hq-sessions'
import { withHqContinuations } from './hq-chat-continuation'
import { decideHqChatCleanup, type HqCleanupInput } from './hq-session-cleanup'

const MIN = 60_000
const T0 = new Date(2026, 11, 23, 21, 0).getTime()

function chat(sessionId: string, task: string, over: Partial<HqLiveSession> = {}): HqLiveSession {
  return {
    sessionId,
    address: `acme-api/${task}`,
    project: 'acme-api',
    workspace: 'acme',
    worktreeId: 'r-api::/w/api',
    name: null,
    state: 'done',
    midTurn: false,
    lastActivityAt: T0 - 5 * MIN,
    contextPct: 90,
    ownerAt: null,
    onScreen: false,
    tabOpen: true,
    role: 'worker',
    ...over
  }
}
const works = { state: 'working' as const, midTurn: true }

type Launches = Record<string, [by: string, minutesAgo: number]>
const launchOf = (launches: Launches) => (id: string) =>
  launches[id] ? { by: launches[id][0], at: T0 - launches[id][1] * MIN } : null

function continued(sessions: HqLiveSession[], launches: Launches, coordinates = false) {
  return withHqContinuations({
    sessions,
    launch: launchOf(launches),
    threadExists: () => false,
    coordinates: (id, except) =>
      coordinates ||
      sessions.some((s) => !except.has(s.sessionId) && launches[s.sessionId]?.[0] === id)
  })
}

const next = (sessions: HqLiveSession[], launches: Launches) =>
  Object.fromEntries(
    continued(sessions, launches).flatMap((s) =>
      s.handedOffTo ? [[s.sessionId, s.handedOffTo]] : []
    )
  )

const closes = (
  sessions: HqLiveSession[],
  launches: Launches,
  over: Partial<HqCleanupInput> = {}
) =>
  decideHqChatCleanup({
    sessions: continued(sessions, launches),
    onRow: new Set(['one']),
    launch: launchOf(launches),
    hasReport: () => true,
    reportStatus: (id) => (id === 'one' ? 'waiting' : null),
    lastSaid: () => ({ text: 'BLOCKED: потолок.\nНе закрывай: жду чат 2', at: T0 - 5 * MIN }),
    planLeads: [],
    now: T0,
    ...over
  }).map((action) => `${action.sessionId}:${action.reason}`)

describe('who goes on with a chat (T29)', () => {
  const launches: Launches = { one: ['lead', 60], two: ['one', 6] }

  it('a chat that started its own successor closes once the successor works', () => {
    const one = chat('one', 'w-t5-export')
    const two = chat('two', 'w-t5-chat-2-iz-3', works)
    expect(closes([one, two], launches)).toEqual(['one:parked'])
    // Launched, but no turn of it yet; or gone already.
    expect(
      closes(
        [one, { ...two, state: 'done', midTurn: false, lastActivityAt: T0 - 6 * MIN }],
        launches
      )
    ).toEqual([])
    expect(closes([one, { ...two, state: 'closed', tabOpen: false }], launches)).toEqual([])
    // On his screen, just left by him, mid-turn, or named by a plan as its Lead.
    expect(closes([{ ...one, onScreen: true }, two], launches)).toEqual([])
    expect(closes([{ ...one, ownerAt: T0 - MIN }, two], launches)).toEqual([])
    expect(closes([{ ...one, ...works }, two], launches)).toEqual([])
    const planLeads = [
      { file: 'p.md', current: ['acme-api/w-t5-export'], was: [], text: '', openRows: true }
    ]
    expect(closes([one, two], launches, { planLeads })).toEqual([])
  })

  it('a closed chat names the open one its work went on in, apart from handedOffTo', () => {
    const one = chat('one', 'w-t5-export', { state: 'closed', tabOpen: false })
    const [row] = continued([one, chat('two', 'w-t5-chat-2-iz-3', works)], launches)
    expect(row.wentOnIn).toBe('two')
    expect(row.handedOffTo).toBeUndefined()
    const page = continued([one, chat('two', 'w-t6-page', works)], launches)
    expect(page[0].wentOnIn).toBeUndefined()
  })

  it('a chat that started a real worker stays open', () => {
    const one = chat('one', 'w-t5-export')
    for (const worker of [
      chat('two', 'w-t6-page', works),
      chat('two', 'w-send-one-message', works),
      chat('two', 'review-t5-export-chat-2', { ...works, role: null }),
      chat('two', 'w-t5-export-2', { ...works, role: 'review' }),
      chat('two', 'w-t5-export-2', { ...works, worktreeId: 'r-api::/w/other' })
    ]) {
      expect(closes([one, worker], launches)).toEqual([])
    }
    // A successor beside a worker of its own, by launch or by a Lead's move.
    const two = chat('two', 'w-t5-export-2', works)
    const page = chat('three', 'w-t6-page', works)
    expect(next([one, two, page], { ...launches, three: ['one', 5] })).toEqual({})
    expect(continued([one, two], launches, true)[0].handedOffTo).toBeUndefined()
    // A Lead by role or by its thread, and a chat the owner opened.
    expect(next([{ ...one, role: 'lead' }, two], launches)).toEqual({})
    expect(
      next(
        [chat('one', 'lead-export', { role: null }), chat('two', 'lead-export-2', works)],
        launches
      )
    ).toEqual({})
    expect(next([one, two], { two: ['one', 6] })).toEqual({})
  })

  it('follows the chain past closed chats, whoever launched the next one', () => {
    const chain = [
      chat('one', 'w-export-report'),
      chat('two', 'w-export-report-2', { state: 'closed', tabOpen: false }),
      chat('three', 'w-export-report-3', works)
    ]
    const byLead: Launches = { one: ['lead', 60], two: ['lead', 30], three: ['two', 6] }
    expect(next(chain, byLead)).toEqual({ one: 'three' })
    // The later chat has no next one, also when it is idle and the earlier one works.
    expect(
      next([chat('one', 'w-export-report', works), chat('three', 'w-export-report-3')], byLead)
    ).toEqual({ one: 'three' })
  })
})
