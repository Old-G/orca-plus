import { afterEach, beforeEach, expect, it } from 'vitest'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import type { HqLiveSession } from '../../shared/hq-sessions'
import { createHqLeadReassign, type HqLeadReassign } from './hq-lead-reassign'

let db: PulseDb
let service: HqLeadReassign
let open: HqLiveSession[]
let rewrites: { to: string; dryRun: boolean }[]

beforeEach(() => {
  db = new PulseDb(':memory:')
  db.noteSessions(
    ['lead-a', 'lead-b', 'lead-c', 'notes', 'w-old'].map((name) => ({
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
  db.chats.setRole({ sessionId: 'lead-a', role: 'lead', at: 2 })
  db.chats.link({ sessionId: 'w-old', parentSessionId: 'lead-a', via: 'launch', at: 2 })
  open = []
  rewrites = []
  let clock = 10
  service = createHqLeadReassign({
    enabled: () => true,
    scope: async () => ({ kind: 'overview', sessionId: null, worktreeId: null }),
    pulse: {
      getSession: (id) => db.getSession(id),
      listSessionsByAddress: (address) => db.listSessionsByAddress(address),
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
    planChats: { plans: async () => [], locks: () => [] },
    live: async () => open,
    savedName: (id) => (id === 'w-old' ? 'SUB-LEAD · old' : null),
    deliver: async () => true,
    rewritePlans: async (from, to, _at, dryRun) => {
      if (from.address === 'hq/notes') {
        return []
      }
      rewrites.push({ to: to.sessionId, dryRun })
      return ['plan.md']
    },
    now: () => (clock += 1)
  })
})

afterEach(() => db.close())

const chat = (sessionId: string, name: string, tabOpen: boolean): HqLiveSession => ({
  sessionId,
  address: db.getSession(sessionId)?.address ?? null,
  project: 'hq',
  workspace: 'acme',
  worktreeId: 'w',
  name,
  state: tabOpen ? 'done' : 'closed',
  midTurn: false,
  lastActivityAt: 1,
  contextPct: null,
  ownerAt: null,
  onScreen: false,
  tabOpen,
  role: null
})
const move = async (from: string, to: string, dryRun = false) =>
  (await service.reassign({}, { from: `hq/${from}`, to: `hq/${to}`, dryRun })).handover
const next = (lead: string) => db.chats.leadsReassignedTo([`hq/${lead}`])[0]?.lead

it('records who leads after a Lead whose chats have all closed, and only after a Lead', async () => {
  expect(await move('lead-a', 'lead-b', true)).toBe(true)
  expect(next('lead-a')).toBeUndefined()
  expect(db.chats.roleOf('lead-b')).toBeNull()

  expect(rewrites).toEqual([{ to: 'lead-b', dryRun: true }])

  expect(await move('notes', 'lead-b')).toBeUndefined()
  expect(next('notes')).toBeUndefined()

  expect(await move('lead-a', 'lead-b')).toBe(true)
  expect(next('lead-a')).toBe('hq/lead-b')
  expect(db.chats.roleOf('lead-b')).toBe('lead')
  expect(rewrites.at(-1)).toEqual({ to: 'lead-b', dryRun: false })

  await move('lead-b', 'lead-c')
  await move('lead-a', 'lead-b')
  expect(next('lead-b')).toBe('hq/lead-c')

  await move('lead-b', 'lead-a')
  expect(next('lead-b')).toBe('hq/lead-a')
  expect(next('lead-a')).toBeUndefined()
})

it('a repeat keeps the later handover of a Lead recorded by its session id', async () => {
  const at = 5
  db.chats.recordHandover({ fromLead: 'lead-a', toLead: 'lead-b', toSessionId: 'lead-b', at })
  db.chats.setRole({ sessionId: 'lead-b', role: 'lead', at })
  await move('lead-b', 'lead-c')
  await move('lead-a', 'lead-b')
  expect(next('lead-b')).toBe('hq/lead-c')
  expect(next('lead-a')).toBeUndefined()

  await move('lead-a', 'lead-c')
  await move('lead-a', 'lead-b')
  expect(next('lead-a')).toBe('hq/lead-b')
  expect(db.chats.leadsReassignedTo(['lead-a'])).toEqual([])
})

it('records nothing while a chat of the old Lead stays open', async () => {
  db.chats.link({ sessionId: 'lead-b', parentSessionId: 'w-old', via: 'launch', at: 3 })
  open = [chat('w-old', 'W', true)]
  expect(await move('lead-a', 'lead-b')).toBeUndefined()
  expect(next('lead-a')).toBeUndefined()
})

it('a Sub-Lead known by its name hands on the Sub-Lead role', async () => {
  open = [chat('notes', 'SUB-LEAD · acme', false)]
  expect(await move('notes', 'lead-b')).toBe(true)
  expect(db.chats.roleOf('lead-b')).toBe('sublead')
  expect(await move('w-old', 'lead-c')).toBe(true)
  expect(db.chats.roleOf('lead-c')).toBe('sublead')
})

it('a chat with no role leads when a plan names it', async () => {
  open = [chat('w-old', 'Export', false)]
  expect(await move('w-old', 'lead-b')).toBe(true)
  expect(next('w-old')).toBe('hq/lead-b')
})
