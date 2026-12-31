// Codex 31.12 (FX2): `reassign --chats` naming every linked chat looked like the whole team, whatever the
// old Lead's plans said: another plan was rewritten, held mail moved and the old Lead's tab closed.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { HqLiveSession } from '../../shared/hq-sessions'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import type { HqLeadBatch } from './hq-lead-batch'
import { hqReadPlanTexts } from './hq-lead-of'
import { hqRewritePlanLeads } from './hq-lead-plan-line'
import {
  createHqLeadReassign,
  hqLastOldLeadClose,
  type HqLeadReassignDeps
} from './hq-lead-reassign'

const ASKED = '2026-11-16-payouts.md'
const OTHER = '2026-11-20-other.md'
const LEAD = '`hq/lead-a` (lead-a)'
const plan = (chat: string, status = 'doing', lead = LEAD): string =>
  [
    '# LEAD · Plan',
    `Lead chat: ${lead} · started 16.11`,
    '| # | Task | Chat | Status |',
    '|---|---|---|---|',
    `| T9 | notes | ${chat} | ${status} |`
  ].join('\n')

let db: PulseDb
let hq: string
let closed: Set<string>
let tabsClosed: string[]
let heldTaken: number
let deps: HqLeadReassignDeps

const live = (sessionId: string): HqLiveSession => ({
  sessionId,
  address: `hq/${sessionId}`,
  project: 'hq',
  workspace: 'acme',
  worktreeId: 'w',
  name: sessionId,
  state: closed.has(sessionId) ? 'closed' : 'done',
  midTurn: false,
  lastActivityAt: 1,
  contextPct: null,
  ownerAt: null,
  onScreen: false,
  tabOpen: !closed.has(sessionId),
  role: null
})

beforeEach(() => {
  const names = ['lead-a', 'lead-b', 'lead-c', 'worker', 'peer']
  db = new PulseDb(':memory:')
  hq = mkdtempSync(join(tmpdir(), 'hq-plan-chats-'))
  mkdirSync(join(hq, 'runs'))
  writeFileSync(join(hq, 'runs', ASKED), plan('hq/worker'))
  closed = new Set()
  tabsClosed = []
  heldTaken = 0
  db.noteSessions(
    names.map((name) => ({
      sessionId: name,
      address: `hq/${name}`,
      agent: 'claude',
      worktreeId: 'w',
      workspace: 'acme',
      project: 'hq',
      state: 'working' as const,
      contextPct: null,
      parentSessionId: null,
      taskRef: null,
      at: 1
    }))
  )
  db.chats.link({ sessionId: 'worker', parentSessionId: 'lead-a', via: 'launch', at: 2 })
  let clock = 10
  deps = {
    enabled: () => true,
    scope: async () => ({ kind: 'overview', sessionId: null, worktreeId: null }),
    pulse: {
      getSession: (id) => db.getSession(id),
      listSessionsByAddress: (address) => db.listSessionsByAddress(address),
      liveSessionOf: (id) => db.chats.liveSessionOf(id),
      record: (inputs) => db.recordJournal(inputs),
      roleOf: (id) => db.chats.roleOf(id),
      setRole: (input) => db.chats.setRole(input)
    },
    chats: {
      links: () => db.chats.list(),
      moveLead: (input) => db.chats.moveLead(input),
      recordHandover: (input) => db.chats.recordHandover(input),
      leadMoveOf: (chat, lead) => db.chats.leadMoveOf(chat, lead)
    },
    planChats: { plans: () => hqReadPlanTexts(hq), locks: () => db.chats.taskLocks() },
    live: async () => names.map(live),
    deliver: async () => true,
    leadBatch: {
      ready: Promise.resolve(),
      accepts: () => true,
      take: () => {
        heldTaken += 1
        return null
      }
    } as unknown as HqLeadBatch,
    rewritePlans: (from, to, at, dryRun, only) =>
      hqRewritePlanLeads(hq, from, to, at, dryRun, only),
    now: () => (clock += 1),
    closeOldLead: {
      hold: async () => null,
      closeChat: async (sessionId) => {
        tabsClosed.push(sessionId)
        closed.add(sessionId)
        return true
      },
      wait: async () => {},
      log: () => {}
    }
  }
})

afterEach(() => {
  db.close()
  rmSync(hq, { recursive: true, force: true })
})

const move = async (other: string) => {
  writeFileSync(join(hq, 'runs', OTHER), other)
  const result = await createHqLeadReassign(deps).reassign(
    {},
    { from: 'hq/lead-a', to: 'hq/lead-b', chats: ['worker'], plans: [ASKED] }
  )
  await hqLastOldLeadClose()
  return result
}

it.each([
  ['its session id', 'peer'],
  ['its thread', '`hq/peer`'],
  ['the row it took', '—']
])('a chat on another plan of the old Lead keeps it leading: named by %s', async (_by, cell) => {
  if (cell === '—') {
    const row = { plan: OTHER.replace('.md', ''), row: 'T9' }
    db.chats.setTaskLock({ ...row, sessionId: 'peer', at: 3 })
  }
  const result = await move(plan(cell))
  expect(result.moved.map((chat) => chat.sessionId)).toEqual(['worker'])
  expect(result.plans).toEqual([join(hq, 'runs', ASKED)])
  expect(readFileSync(join(hq, 'runs', OTHER), 'utf8')).toBe(plan(cell))
  expect(heldTaken).toBe(0)
  expect(result.oldLeadTab).toBeUndefined()
  expect(tabsClosed).toEqual([])
  expect(db.chats.leadsReassignedTo(['hq/lead-a'])).toEqual([])
  expect(result.kept).toMatchObject([
    { sessionId: 'peer', why: 'not asked for, on a plan of the old Lead' }
  ])
})

it.each([
  ['its row is done', plan('peer', 'DONE 20.11'), false],
  [
    'the plan has another Lead now',
    plan('peer', 'doing', '`hq/lead-c` (lead-c) (was: `hq/lead-a`, 21.11)'),
    false
  ],
  ['the chat is closed', plan('peer'), true]
])('the whole team still moves: %s', async (_why, other, chatClosed) => {
  if (chatClosed) {
    closed.add('peer')
  }
  const result = await move(other)
  expect(result.oldLeadTab).toBe('closed')
  expect(tabsClosed).toEqual(['lead-a'])
  expect(heldTaken).toBe(1)
})

it('the whole team still moves when an earlier move gave the plan’s chat to another Lead', async () => {
  db.chats.link({ sessionId: 'peer', parentSessionId: 'lead-a', via: 'launch', at: 2 })
  await createHqLeadReassign(deps).reassign(
    {},
    { from: 'hq/lead-a', to: 'hq/lead-c', chats: ['peer'] }
  )
  expect((await move(plan('peer'))).oldLeadTab).toBe('closed')
})

it('a plan that was not read stops the move before anything changes', async () => {
  deps.planChats.plans = () => Promise.reject(new Error('plans not read'))
  await expect(move(plan('peer'))).rejects.toThrow('plans not read')
  expect(db.chats.list().links).toMatchObject([{ sessionId: 'worker', parentSessionId: 'lead-a' }])
  expect(tabsClosed).toEqual([])
})

// Codex 31.12: the last row of a repeated id hid an open one.
it('a chat on an open row keeps the old Lead when a later table has the same id done', async () => {
  db.chats.setTaskLock({ plan: OTHER.replace('.md', ''), row: 'T9', sessionId: 'peer', at: 3 })
  const done = ['| # | Task | Chat | Status |', '|---|---|---|---|', '| T9 | notes | — | DONE |']
  const result = await move([plan('—'), '', ...done].join('\n'))
  expect(result.kept).toMatchObject([{ sessionId: 'peer' }])
  expect(tabsClosed).toEqual([])
})

it.each([
  ['known only from the plan', false],
  ['linked and asked for, yet kept', true]
])('the chat that launched the new Lead does not move with it: %s', async (_why, linked) => {
  db.chats.link({ sessionId: 'lead-b', parentSessionId: 'peer', via: 'launch', at: 3 })
  if (linked) {
    db.chats.link({ sessionId: 'peer', parentSessionId: 'lead-a', via: 'launch', at: 2 })
  }
  writeFileSync(join(hq, 'runs', OTHER), plan('peer'))
  const result = await createHqLeadReassign(deps).reassign(
    {},
    {
      from: 'hq/lead-a',
      to: 'hq/lead-b',
      chats: linked ? ['worker', 'peer'] : ['worker'],
      plans: [ASKED]
    }
  )
  await hqLastOldLeadClose()
  expect(result.kept.map((chat) => chat.sessionId)).toEqual(['peer'])
  expect(result.plans).toEqual([join(hq, 'runs', ASKED)])
  expect(tabsClosed).toEqual([])
})

// Codex 31.12: the plan is written after the chats moved, so a move between the two left them with two Leads.
it.each([
  ['the same old Lead: refused', 'hq/lead-a', 'rejected', 'lead-b'],
  ['the new one: goes on from it', 'hq/lead-b', 'fulfilled', 'lead-c']
])(
  'a move waits until the one before wrote its plan, from %s',
  async (_why, from, second, leads) => {
    const rewrite = deps.rewritePlans
    let write = () => {}
    const written = new Promise<void>((resolve) => (write = resolve))
    deps.rewritePlans = async (...args) => {
      await written
      return rewrite(...args)
    }
    const service = createHqLeadReassign(deps)
    const move = (old: string, to: string) =>
      service.reassign({}, { from: old, to, chats: ['worker'], keepOld: true })
    const both = Promise.allSettled([move('hq/lead-a', 'hq/lead-b'), move(from, 'hq/lead-c')])
    await new Promise((resolve) => setTimeout(resolve, 30))
    write()
    expect((await both).map(({ status }) => status)).toEqual(['fulfilled', second])
    expect(db.chats.list().links).toMatchObject([{ parentSessionId: leads }])
    expect(readFileSync(join(hq, 'runs', ASKED), 'utf8')).toContain(`Lead chat: \`hq/${leads}\``)
  }
)

it('a move that failed does not hold the next one', async () => {
  const service = createHqLeadReassign(deps)
  const { plans } = deps.planChats
  deps.planChats.plans = () => Promise.reject(new Error('plans not read'))
  const request = { from: 'hq/lead-a', to: 'hq/lead-b', chats: ['worker'] }
  const failed = service.reassign({}, request)
  await expect(failed).rejects.toThrow('plans not read')
  deps.planChats.plans = plans
  expect((await service.reassign({}, request)).moved).toHaveLength(1)
  await hqLastOldLeadClose()
})

it('a chat holding a row the plan does not list keeps the old Lead', async () => {
  db.chats.setTaskLock({ plan: OTHER.replace('.md', ''), row: 'T77', sessionId: 'peer', at: 3 })
  const result = await move(plan('—'))
  expect(result.kept).toMatchObject([{ sessionId: 'peer' }])
  expect(result.plans).toEqual([join(hq, 'runs', ASKED)])
  expect(tabsClosed).toEqual([])
})

// Codex 31.12: the open chats were listed before the plans were read, so one that opened meanwhile was not seen.
it.each(['the plans', 'the open chats'])(
  'a chat that opens while %s are read keeps the old Lead',
  async (during) => {
    closed.add('peer')
    const open = () => {
      closed.delete('peer')
      db.chats.setTaskLock({ plan: OTHER.replace('.md', ''), row: 'T9', sessionId: 'peer', at: 3 })
    }
    const { live: readLive, planChats } = deps
    const { plans } = planChats
    if (during === 'the plans') {
      planChats.plans = async () => {
        const texts = await plans()
        open()
        return texts
      }
    } else {
      deps.live = async () => {
        const chats = await readLive()
        open()
        return chats
      }
    }
    const result = await move(plan('—'))
    expect(result.kept).toMatchObject([{ sessionId: 'peer' }])
    expect(result.plans).toEqual([join(hq, 'runs', ASKED)])
    expect(tabsClosed).toEqual([])
  }
)

it('a part of the team moves even when the plans cannot be read', async () => {
  db.chats.link({ sessionId: 'peer', parentSessionId: 'lead-a', via: 'launch', at: 2 })
  deps.planChats.plans = () => Promise.reject(new Error('plans not read'))
  expect((await move(plan('peer'))).moved).toHaveLength(1)
})

// Codex 31.12: A → B told B and waited for A's turn while B → A gave the team back; A's tab closed all the same.
it.each(['the new Lead is told', 'the old Lead ends its turn', 'the tab is being closed'])(
  'the old Lead keeps its tab when it takes the team back while %s',
  async (during) => {
    const service = createHqLeadReassign(deps)
    let back: Promise<unknown> | null = null
    const giveBack = () =>
      (back ??= service.reassign({}, { from: 'hq/lead-b', to: 'hq/lead-a', keepOld: true }))
    const readLive = deps.live
    let midTurn = during === 'the old Lead ends its turn'
    deps.live = async () =>
      (await readLive()).map((chat) => (chat.sessionId === 'lead-a' ? { ...chat, midTurn } : chat))
    const close = deps.closeOldLead!
    if (during === 'the new Lead is told') {
      deps.deliver = async (to) => {
        if (to === 'lead-b') {
          await giveBack()
        }
        return true
      }
    } else if (midTurn) {
      close.wait = async () => {
        await giveBack()
        midTurn = false
      }
    } else {
      // A close already under way ends first; the team then goes to a chat known to be closed.
      const { closeChat } = close
      close.closeChat = async (...args) => {
        void giveBack()
        await new Promise((resolve) => setTimeout(resolve, 10))
        expect(db.chats.list().links).toMatchObject([{ parentSessionId: 'lead-b' }])
        return closeChat(...args)
      }
    }
    const result = await service.reassign({}, { from: 'hq/lead-a', to: 'hq/lead-b' })
    await hqLastOldLeadClose()
    await back
    expect(db.chats.list().links).toMatchObject([{ parentSessionId: 'lead-a' }])
    const closing = during === 'the tab is being closed'
    expect(tabsClosed).toEqual(closing ? ['lead-a'] : [])
    expect(result.oldLeadTab).toBe(
      closing ? 'closed' : during === 'the new Lead is told' ? 'leads again' : 'after turn'
    )
  }
)
