import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import { createHqThreads, type HqThreads, type HqThreadsDeps } from './hq-journal-threads'
import { createHqLeadOf, createHqLeadSuccessor, type HqPlanText } from './hq-lead-of'

let db: PulseDb
let threads: HqThreads
let open: Set<string>
let delivered: string[]
let reopened: string[]
let clock: number
let plans: HqPlanText[]

const ADDRESSES: Record<string, string> = {
  lead: 'acme/lead-app',
  one: 'acme/w-t3',
  two: 'acme/w-t3-2',
  three: 'acme/w-t3-3',
  next: 'acme/lead-next',
  stray: 'acme/stray',
  own: 'acme/w-own',
  own2: 'acme/w-own-2'
}

beforeEach(() => {
  db = new PulseDb(':memory:')
  clock = 1000
  plans = []
  open = new Set(Object.keys(ADDRESSES))
  delivered = []
  reopened = []
  const pulse: HqThreadsDeps['pulse'] = {
    record: (rows) => db.recordJournal(rows),
    list: (query) => db.listJournal(query),
    getEntry: (id) => db.getJournalEntry(id),
    noteSessions: (rows) => db.noteSessions(rows),
    getSession: (id) => db.getSession(id),
    listSessionsByAddress: (address) => db.listSessionsByAddress(address),
    listPeople: () => [],
    upsertPerson: (input) => db.upsertPerson(input),
    deliverySession: (id) => db.chats.deliverySession(id),
    linkChat: (input) => db.chats.link(input),
    roleOf: (id) => db.chats.roleOf(id),
    leadMoveOf: (chat, lead, between) => db.chats.leadMoveOf(chat, lead, between)
  }
  const openTabs = () => open
  threads = createHqThreads({
    enabled: () => true,
    pulse,
    scope: async ({ sessionId }) => ({
      kind: 'room',
      room: 'home',
      project: 'acme',
      sessionId: sessionId ?? null,
      worktreeId: 'tree'
    }),
    openTabs,
    leadOf: createHqLeadOf({
      plans: async () => plans,
      getSession: pulse.getSession,
      listSessionsByAddress: pulse.listSessionsByAddress,
      deliverySession: pulse.deliverySession,
      reportParent: (id) => db.chats.reportParent(id),
      openTabs
    }),
    leadSuccessor: createHqLeadSuccessor({
      plans: async () => plans,
      getSession: pulse.getSession,
      listSessionsByAddress: pulse.listSessionsByAddress,
      roleOf: (id) => db.chats.roleOf(id),
      launchedBy: () => null,
      reassignedTo: (lead) => db.chats.leadsReassignedTo(lead)
    }),
    sessionName: (id) => id,
    sessionWorkspace: () => 'tree',
    deliver: async (id) => {
      if (open.has(id)) {
        delivered.push(id)
      }
      return open.has(id)
    },
    reopen: (id) => {
      reopened.push(id)
      open.add(id)
      return true
    },
    wait: async () => {},
    now: () => ++clock
  })
  db.noteSessions(
    Object.entries(ADDRESSES).map(([sessionId, address]) => ({
      sessionId,
      address,
      agent: 'claude',
      worktreeId: 'tree',
      workspace: 'home',
      project: 'acme',
      state: 'working' as const,
      contextPct: null,
      parentSessionId: null,
      taskRef: null,
      at: 1
    }))
  )
  db.chats.setRole({ sessionId: 'lead', role: 'lead', at: 1 })
  for (const [sessionId, parentSessionId, at] of [
    ['one', 'lead', 10],
    ['two', 'one', 20],
    ['three', 'two', 30],
    ['own2', 'own', 20]
  ] as const) {
    db.chats.setRole({ sessionId, role: 'worker', at })
    db.chats.link({ sessionId, parentSessionId, via: 'launch', at })
  }
})

afterEach(() => db.close())

describe('`orca chat send lead` from a chain of chats on one task', () => {
  it.each([
    ['chat 2, chat 1 open', 'two', []],
    ['chat 2, chat 1 closed', 'two', ['one']],
    ['chat 3, the earlier chats closed', 'three', ['one', 'two']]
  ])('reaches the Lead once and wakes no earlier chat: %s', async (_name, from, closed) => {
    for (const id of closed) {
      open.delete(id)
      db.noteSessions([{ ...db.getSession(id)!, state: 'closed', at: 40 }])
    }
    await threads.send({ sessionId: from }, { address: 'lead', text: 'DONE · T3' })
    expect({ delivered, reopened }).toEqual({ delivered: ['lead'], reopened: [] })
  })

  it('reaches the new Lead after a change that moved only the chats right under the old one', async () => {
    db.chats.moveLead({
      chat: ADDRESSES.stray,
      sessionId: 'stray',
      fromLead: ADDRESSES.lead,
      toLead: ADDRESSES.next,
      toSessionId: 'next',
      at: 50,
      whole: true
    })
    await threads.send({ sessionId: 'two' }, { address: 'lead', text: 'DONE · T3' })
    expect({ delivered, reopened }).toEqual({ delivered: ['next'], reopened: [] })
  })

  it.each(['two', 'three'])(
    'passes on what a later chat sends to the old Lead its brief names: %s',
    async (from) => {
      const move = { chat: ADDRESSES.one, sessionId: 'one', toLead: ADDRESSES.next, at: 50 }
      db.chats.moveLead({ ...move, fromLead: ADDRESSES.lead, toSessionId: 'next' })
      await threads.send({ sessionId: from }, { address: ADDRESSES.lead, text: 'DONE · T3' })
      expect({ delivered, reopened }).toEqual({ delivered: ['next'], reopened: [] })
      // Another chat of the old Lead, in no moved task, still reaches it.
      await threads.send({ sessionId: 'stray' }, { address: ADDRESSES.lead, text: 'Any news?' })
      expect(delivered).toEqual(['next', 'lead'])
    }
  )

  it('brings back the Lead the task was given, not another chat on its address', async () => {
    const move = { chat: ADDRESSES.one, sessionId: 'one', toLead: ADDRESSES.next, at: 50 }
    db.chats.moveLead({ ...move, fromLead: ADDRESSES.lead, toSessionId: 'next' })
    const next = db.getSession('next')!
    db.noteSessions([
      { ...next, state: 'closed', at: 55 },
      { ...next, sessionId: 'other', at: 60 }
    ])
    open.delete('next')
    open.add('other')
    await threads.send({ sessionId: 'two' }, { address: ADDRESSES.lead, text: 'DONE · T3' })
    expect({ delivered, reopened }).toEqual({ delivered: ['next'], reopened: ['next'] })
  })

  it.each([
    ['the chat before its handoff', 'next'],
    ['the chat after its handoff', 'next2']
  ])('goes on to the Lead the plan names now; it was %s', async (_name, was) => {
    const move = { chat: ADDRESSES.one, sessionId: 'one', toLead: ADDRESSES.next, at: 50 }
    db.chats.moveLead({ ...move, fromLead: ADDRESSES.lead, toSessionId: 'next' })
    const next = db.getSession('next')!
    db.noteSessions([
      { ...next, state: 'closed', at: 55 },
      { ...next, sessionId: 'next2', parentSessionId: 'next', at: 60 },
      { ...next, sessionId: 'last', address: 'acme/lead-last', at: 70 }
    ])
    open = new Set([...open, 'next2', 'last'])
    open.delete('next')
    plans = [
      {
        file: '2026-01-05-t3.md',
        text: `Lead chat: \`acme/lead-last\` (last) (was: ${was})\n\n| T3 | \`acme/w-t3\` |\n`,
        mtimeMs: 1
      }
    ]
    await threads.send({ sessionId: 'three' }, { address: ADDRESSES.lead, text: 'DONE · T3' })
    expect({ delivered, reopened }).toEqual({ delivered: ['last'], reopened: [] })
  })

  it('knows the old Lead by its session id at the move, and the chat it went on in', async () => {
    const move = { chat: ADDRESSES.one, sessionId: 'one', toLead: ADDRESSES.next, at: 50 }
    db.chats.moveLead({ ...move, fromLead: 'lead', toSessionId: 'next' })
    await threads.send({ sessionId: 'two' }, { address: ADDRESSES.lead, text: 'DONE · T3' })
    const old = db.getSession('lead')!
    db.noteSessions([
      { ...old, sessionId: 'lead2', address: 'acme/lead-app-2', parentSessionId: 'lead', at: 60 },
      { ...old, sessionId: 'twin', at: 61 }
    ])
    open = new Set([...open, 'lead2', 'twin'])
    await threads.send({ sessionId: 'two' }, { address: 'acme/lead-app-2', text: 'And T4?' })
    expect(delivered).toEqual(['next', 'next'])
    // Another chat that took the old address later is not the Lead the task was moved from.
    await threads.send({ sessionId: 'two' }, { address: 'twin', text: 'Can you look at T3?' })
    expect(delivered.at(-1)).toBe('twin')
  })

  it('reaches a new Lead that works in another room', async () => {
    db.noteSessions([{ ...db.getSession('next')!, workspace: 'office', at: 45 }])
    const move = { chat: ADDRESSES.one, sessionId: 'one', toLead: ADDRESSES.next, at: 50 }
    db.chats.moveLead({ ...move, fromLead: ADDRESSES.lead, toSessionId: 'next' })
    await threads.send({ sessionId: 'two' }, { address: ADDRESSES.lead, text: 'DONE · T3' })
    expect({ delivered, reopened }).toEqual({ delivered: ['next'], reopened: [] })
  })

  it("reaches the plan's Lead when the owner opened chat 1 by hand", async () => {
    plans = [
      {
        file: '2026-01-05-own.md',
        text: 'Lead chat: `acme/lead-next` (next)\n\n| T1 | `acme/w-own-2` |\n',
        mtimeMs: 1
      }
    ]
    open.delete('own')
    db.noteSessions([{ ...db.getSession('own')!, state: 'closed', at: 40 }])
    await threads.send({ sessionId: 'own2' }, { address: 'lead', text: 'DONE · T1' })
    expect({ delivered, reopened }).toEqual({ delivered: ['next'], reopened: [] })
  })

  it('refuses a chat no plan names and nobody launched, leaving no trace', async () => {
    await expect(
      threads.send({ sessionId: 'stray' }, { address: 'lead', text: 'DONE · T9' })
    ).rejects.toThrow(/^No plan in HQ\/runs names this chat/)
    expect({ delivered, reopened }).toEqual({ delivered: [], reopened: [] })
    expect(db.listJournal({ kind: 'chat.message' })).toEqual([])
  })
})
