import { afterEach, beforeEach, expect, it } from 'vitest'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import { createHqLeadReassign } from './hq-lead-reassign'

let db: PulseDb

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
})

afterEach(() => db.close())

it('records who leads after a Lead whose chats have all closed, and only after a Lead', async () => {
  let clock = 10
  const service = createHqLeadReassign({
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
      recordHandover: (input) => db.chats.recordHandover(input)
    },
    live: async () => [],
    deliver: async () => true,
    rewritePlans: async () => [],
    now: () => (clock += 1)
  })
  const move = async (from: string, to: string, dryRun = false) =>
    (await service.reassign({}, { from: `hq/${from}`, to: `hq/${to}`, dryRun })).handover
  const next = (lead: string) => db.chats.leadsReassignedTo([`hq/${lead}`])[0]?.lead

  expect(await move('lead-a', 'lead-b', true)).toBe(true)
  expect(next('lead-a')).toBeUndefined()
  expect(db.chats.roleOf('lead-b')).toBeNull()

  expect(await move('notes', 'lead-b')).toBeUndefined()
  expect(next('notes')).toBeUndefined()

  expect(await move('lead-a', 'lead-b')).toBe(true)
  expect(next('lead-a')).toBe('hq/lead-b')
  expect(db.chats.roleOf('lead-b')).toBe('lead')

  await move('lead-b', 'lead-c')
  await move('lead-a', 'lead-b')
  expect(next('lead-b')).toBe('hq/lead-c')

  await move('lead-b', 'lead-a')
  expect(next('lead-b')).toBe('hq/lead-a')
  expect(next('lead-a')).toBeUndefined()
})
