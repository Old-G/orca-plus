// Custom build (hq-reassign-chain, 03.12): `orca hq reassign` and a worker chain that handed over in
// another project, so its next chat got another address and hangs under the closed one, not the Lead.
import { beforeEach, describe, expect, it } from 'vitest'
import type { HqLiveSession } from '../../shared/hq-sessions'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import { createHqLeadReassign, type HqLeadReassign } from './hq-lead-reassign'

let db: PulseDb
let reassign: HqLeadReassign
let chats: Map<string, { address: string; closed: boolean }>

/** A chat on `address`, linked under `parent` (by launch); `at` orders chats on one address. */
function add(sessionId: string, address: string, parent: string | null, closed = false, at = 3) {
  chats.set(sessionId, { address, closed })
  db.noteSessions([
    {
      sessionId,
      address,
      agent: 'claude',
      worktreeId: 'w',
      workspace: 'acme',
      project: address.split('/')[0],
      state: 'working',
      contextPct: null,
      parentSessionId: null,
      taskRef: null,
      at
    }
  ])
  if (parent) {
    db.chats.link({ sessionId, parentSessionId: parent, via: 'launch', at })
  }
}

function live(): HqLiveSession[] {
  return [...chats].map(([sessionId, chat]) => ({
    sessionId,
    address: chat.address,
    project: chat.address.split('/')[0],
    workspace: 'acme',
    worktreeId: 'w',
    name: sessionId,
    state: chat.closed ? 'closed' : 'done',
    midTurn: false,
    lastActivityAt: 1,
    contextPct: null,
    ownerAt: null,
    onScreen: false,
    tabOpen: !chat.closed,
    role: db.chats.roleOf(sessionId)
  }))
}

const parentOf = (sessionId: string) =>
  db.chats.list().links.find((link) => link.sessionId === sessionId)?.parentSessionId
const movedIds = (result: Awaited<ReturnType<HqLeadReassign['reassign']>>) =>
  result.moved.map((chat) => chat.sessionId).sort()
const move = (chatsAsked?: string[], to = 'hq/lead-billing') =>
  reassign.reassign({}, { from: 'hq/lead-payouts', to, chats: chatsAsked })

beforeEach(() => {
  db = new PulseDb(':memory:')
  chats = new Map()
  let clock = 1_000_000
  add('l1', 'hq/lead-payouts', null)
  add('l2', 'hq/lead-billing', null)
  db.chats.setRole({ sessionId: 'l1', role: 'lead', at: 2 })
  add('w1', 'acme-api/w-report', 'l1')
  add('w2', 'acme-web/w-page', 'l1')
  // w3 closed and handed over in another project: w3b hangs under it. Open w1 started its own w1x.
  add('w3', 'acme-api/w-old', 'l1', true)
  add('w3b', 'acme-web/w-old-2', 'w3')
  add('w1x', 'acme-web/w-sub', 'w1')
  reassign = createHqLeadReassign({
    enabled: () => true,
    scope: async () => ({ kind: 'overview', sessionId: null, worktreeId: null }),
    pulse: {
      record: (inputs) => db.recordJournal(inputs),
      getSession: (id) => db.getSession(id),
      listSessionsByAddress: (address) => db.listSessionsByAddress(address),
      liveSessionOf: (id) => db.chats.liveSessionOf(id),
      roleOf: (id) => db.chats.roleOf(id),
      setRole: (input) => db.chats.setRole(input)
    },
    chats: { links: () => db.chats.list(), moveLead: (input) => db.chats.moveLead(input) },
    rowHolders: () => live().map((chat) => chat.sessionId),
    live: async () => live(),
    deliver: async () => true,
    rewritePlans: async () => [],
    now: () => (clock += 1_000)
  })
})

describe('orca hq reassign: a chain that handed over in another project', () => {
  it('moves the chat under a closed one with the team; an open chat keeps its own', async () => {
    expect(movedIds(await move())).toEqual(['w1', 'w2', 'w3b'])
    expect(parentOf('w3b')).toBe('l2')
    expect(parentOf('w1x')).toBe('w1')
  })

  it('takes that chat by its own address; a sub-lead’s worker is not the Lead’s', async () => {
    expect(movedIds(await move(['acme-web/w-old-2']))).toEqual(['w3b'])
    expect(parentOf('w3b')).toBe('l2')
    await expect(move(['acme-web/w-sub'])).rejects.toThrow(
      'acme-web/w-sub is not a chat of hq/lead-payouts'
    )
  })

  it('passes a closed chat deeper down; refuses a closed chat alone that would take an open one along', async () => {
    chats.set('w3b', { address: 'acme-web/w-old-2', closed: true })
    add('w3c', 'acme-web/w-old-3', 'w3b')
    await expect(move(['acme-web/w-old-2'])).rejects.toThrow('is not a chat of')
    await expect(move(['acme-api/w-old'])).rejects.toThrow('name them in --chats too')
    expect(movedIds(await move())).toEqual(['w1', 'w2', 'w3c'])
  })

  it('a closed chat that stays (the new Lead is under it) takes no one along and is not refused', async () => {
    const result = await move(['acme-api/w-old', 'acme-web/w-page'], 'acme-web/w-old-2')
    expect(movedIds(result)).toEqual(['w2'])
    expect(result.kept).toContainEqual(
      expect.objectContaining({ sessionId: 'w3', why: 'the new Lead works under it' })
    )
  })

  it('an open sub-lead whose handoff on its address closed keeps its own workers', async () => {
    add('w1h', 'acme-api/w-report', null, true, 5)
    await move()
    expect(parentOf('w1x')).toBe('w1')
  })

  it('moves an older open tab on a line whose newest chat closed', async () => {
    add('w3b2', 'acme-web/w-old-2', null, true, 5)
    expect(movedIds(await move())).toEqual(['w1', 'w2', 'w3b'])
  })
})
