// TR1: the chat whose dispatch opened another one is not its Lead, nor continued by it.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { HqLiveSession } from '../../shared/hq-sessions'
import { createHqLeadOf } from '../hq-journal/hq-lead-of'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import type { HqSessionsDeps } from './hq-session-journal'
import { createHqSessions, type HqSessionsService } from './hq-sessions'

const LEAD = '11111111-1111-4111-8111-111111111111'
const ASKING = { sessionId: 'claude_agent' }
const T7 = { address: 'acme-api/w-refund-cap', prompt: 'Do T7' }

let db: PulseDb
let live: HqLiveSession[]
let launched: number
let delivery: 'yes' | 'no' | 'unknown'
let service: HqSessionsService

beforeEach(() => {
  db = new PulseDb(':memory:')
  live = []
  launched = 0
  delivery = 'yes'
  service = createHqSessions({
    mode: () => 'on',
    enabled: () => true,
    autoHandoff: () => false,
    roomOf: async () => 'acme',
    dispatcherCaller: () => ({ cwd: '/hq' }),
    pulse: {
      list: (query) => db.listJournal(query),
      record: (inputs) => db.recordJournal(inputs),
      noteSessions: (inputs) => db.noteSessions(inputs),
      getSession: (sessionId) => db.getSession(sessionId),
      releaseAddress: (sessionId, address, at) => db.releaseSessionAddress(sessionId, address, at),
      openedByChat: (sessionId, askedBy, at) => db.chatEvents.opened(sessionId, false, at, askedBy)
    },
    subagentsHold: () => null,
    live: async () => live,
    workspaceFor: async () => ({ worktreeId: 'r-api::/w/api', name: 'Acme API' }),
    launch: async (worktreeId) => {
      launched += 1
      return { ok: true, sessionId: `claude_new${launched}`, worktreeId }
    },
    limit: async () => true,
    nameChat: async () => {},
    deliver: async () => {
      if (delivery === 'unknown') {
        throw new Error('Outcome unknown')
      }
      return delivery === 'yes'
    },
    offers: () => [],
    planLeads: async () => [],
    launchedBy: () => null,
    sync: async () => {},
    now: Date.now,
    log: () => {}
  } as Partial<HqSessionsDeps> as HqSessionsDeps)
})
afterEach(() => db.close())

describe('who opened a dispatched chat (TR1)', () => {
  it('an agent’s dispatch opens a quiet chat, at once or from the queue; the owner’s still rings', async () => {
    await service.dispatch(ASKING, T7)
    expect(db.chats.isAgentOpened('claude_new1')).toBe(true)
    expect([...db.chatEvents.openedBy(['claude_new1'])]).toEqual([['claude_new1', false]])

    await service.dispatch({ cwd: '/hq' }, { ...T7, address: 'acme-api/payouts' })
    expect(db.chats.isAgentOpened('claude_new2')).toBe(false)

    // The thread's chat is gone by the time the queued work goes out.
    live = [
      {
        sessionId: 'claude_old',
        address: 'acme-api/taxes',
        project: 'acme-api',
        workspace: 'acme',
        worktreeId: 'r-api::/w/api',
        name: 'taxes',
        state: 'working',
        midTurn: true,
        lastActivityAt: Date.now(),
        contextPct: 20,
        ownerAt: null,
        onScreen: false,
        tabOpen: true,
        role: null
      }
    ]
    await service.dispatch(ASKING, { ...T7, address: 'acme-api/taxes' })
    expect(launched).toBe(2)
    live = []
    await service.sweep({ run: true })
    expect(launched).toBe(3)
    expect(db.chats.isAgentOpened('claude_new3')).toBe(true)
  })

  it('its reports go to the Lead of its plan, and no handoff of the asking chat counts as taken', async () => {
    await service.dispatch(ASKING, T7)
    expect(db.chats.list().links).toEqual([])
    expect(db.chats.reportParent('claude_new1')).toBeNull()
    expect(db.chats.launchedSince(ASKING.sessionId, 0)).toEqual([])
    expect(db.chats.successorSince(ASKING.sessionId, 0)).toBeNull()

    const leadOf = createHqLeadOf({
      plans: async () => [
        {
          file: '2026-11-28-refunds.md',
          mtimeMs: 1,
          text: `# LEAD · Refunds\nLead chat: \`hq/lead-refunds\` (${LEAD})\n\n| # | Task | Chat |\n|---|---|---|\n| T7 | Refund cap | ${T7.address} |\n`
        }
      ],
      getSession: (id) => db.getSession(id),
      listSessionsByAddress: () => [],
      reportParent: (id) => db.chats.reportParent(id),
      openTabs: () => new Set([LEAD])
    })
    expect((await leadOf({ sessionId: 'claude_new1' })).sessionId).toBe(LEAD)
  })

  it('a chat that did not take the work is not the agent’s; one that may have is', async () => {
    delivery = 'no'
    await expect(service.dispatch(ASKING, T7)).rejects.toThrow('did not take the work')
    expect(db.chats.isAgentOpened('claude_new1')).toBe(false)
    delivery = 'unknown'
    await expect(service.dispatch(ASKING, T7)).rejects.toThrow('Outcome unknown')
    expect(db.chats.isAgentOpened('claude_new2')).toBe(true)
  })
})
