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
