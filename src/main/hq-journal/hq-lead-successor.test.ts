import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import type { HqSession } from '../../shared/hq-journal'
import type { HqCallerScope } from './hq-journal-rooms'
import { createHqThreads, type HqThreads } from './hq-journal-threads'
import { hqDeliverLeadBatch, hqLeadBatchSession } from './hq-journal-send'
import { hqLeadPassedOnLine } from './hq-lead-successor'
import {
  createHqLeadBatch,
  HQ_LEAD_BATCH_SETTLE_MS,
  HQ_LEAD_BATCH_WINDOW_MS,
  type HqLeadBatch
} from './hq-lead-batch'
import { createHqLeadSuccessor, type HqPlanText } from './hq-lead-of'

// Custom build (hq-lead-successor, R3a): what comes to a Lead whose plan names a new Lead goes there.

let db: PulseDb
let threads: HqThreads
let batch: HqLeadBatch
let clock: number
let delivered: { sessionId: string; prompt: string }[]
let closed: Set<string>
let plans: HqPlanText[]
let chatLeads: Record<string, string> = {}
let timers: { at: number; run: () => void; cancelled: boolean }[]

const OLD = 'acme-api/lead-payouts'
const NEW = 'acme-api/lead-payouts-2'

const ROOM = (sessionId: string): HqCallerScope => ({
  kind: 'room',
  room: 'acme',
  project: 'acme-api',
  sessionId,
  worktreeId: 'r-api::/w/api'
})
const NAMES: Record<string, string> = {
  claude_lead: 'LEAD · Payouts',
  claude_lead2: 'LEAD · Payouts 2',
  claude_w1: 'W · Payouts report',
  claude_shtab: 'LEAD · Shtab'
}

function plan(leadLine: string): HqPlanText {
  return {
    file: '2026-11-29-payouts.md',
    mtimeMs: 1,
    text: `# LEAD · Payouts\n${leadLine} · started 2026-11-29\n\n| # | Task | Chat |\n|---|---|---|\n| T1 | Report | acme-api/w-payouts-report |\n`
  }
}
const BEFORE = plan(`Lead chat: ${OLD} (claude_lead)`)
const AFTER = plan(`Lead chat: ${NEW} (claude_lead2) (was: ${OLD}, 29.11)`)

async function advance(ms: number): Promise<void> {
  const until = clock + ms
  for (;;) {
    const next = timers
      .filter((timer) => !timer.cancelled && timer.at <= until)
      .sort((a, b) => a.at - b.at)[0]
    if (!next) {
      break
    }
    next.cancelled = true
    clock = Math.max(clock, next.at)
    next.run()
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  clock = until
}

const deliver = async (sessionId: string, prompt: string): Promise<boolean> => {
  if (closed.has(sessionId)) {
    return false
  }
  delivered.push({ sessionId, prompt })
  return true
}

beforeEach(async () => {
  db = new PulseDb(':memory:')
  clock = 1_000_000
  delivered = []
  closed = new Set()
  plans = [BEFORE]
  timers = []
  const pulse = {
    getSession: (id: string) => db.getSession(id),
    listSessionsByAddress: (address: string) => db.listSessionsByAddress(address),
    record: (inputs: Parameters<PulseDb['recordJournal']>[0]) => db.recordJournal(inputs)
  }
  const leadSuccessor = createHqLeadSuccessor({
    plans: async () => plans,
    getSession: pulse.getSession,
    listSessionsByAddress: pulse.listSessionsByAddress,
    roleOf: (id) => db.chats.roleOf(id),
    launchedBy: (id) =>
      db.chats.launchLinks().find((link) => link.sessionId === id)?.parentSessionId ?? null,
    reassignedTo: (lead) => db.chats.leadsReassignedTo(lead)
  })
  const delivery = {
    pulse,
    leadSuccessor,
    sessionWorkspace: () => null,
    deliver,
    reopen: () => false,
    wait: async () => {}
  }
  batch = createHqLeadBatch({
    busy: () => false,
    flush: (held, prompt) => hqDeliverLeadBatch(delivery, held, prompt),
    giveUp: () => {},
    load: async () => [],
    save: async () => {},
    now: () => clock,
    schedule: (run, ms) => {
      const timer = { at: clock + ms, run, cancelled: false }
      timers.push(timer)
      return () => {
        timer.cancelled = true
      }
    },
    log: () => {}
  })
  await batch.start()
  threads = createHqThreads({
    enabled: () => true,
    scope: async (caller) =>
      caller.sessionId
        ? ROOM(caller.sessionId)
        : { kind: 'overview', sessionId: null, worktreeId: null },
    pulse: {
      record: (inputs) => db.recordJournal(inputs),
      list: (query) => db.listJournal(query),
      getSession: (id) => db.getSession(id),
      noteSessions: (inputs) => db.noteSessions(inputs),
      listSessionsByAddress: (address) => db.listSessionsByAddress(address),
      getEntry: (id) => db.getJournalEntry(id),
      listPeople: () => db.listPeople(),
      upsertPerson: (input) => db.upsertPerson(input),
      linkChat: (input) => db.chats.link(input),
      roleOf: (id) => db.chats.roleOf(id),
      setRole: (input) => db.chats.setRole(input)
    },
    sessionName: (id) => NAMES[id] ?? null,
    sessionWorkspace: () => null,
    deliver,
    reopen: () => false,
    wait: async () => {},
    now: () => clock,
    leadBatch: batch,
    leadSuccessor,
    chatLeadOf: (id) => chatLeads[id] ?? null
  })
  for (const id of ['claude_lead', 'claude_lead2', 'claude_shtab']) {
    db.chats.setRole({ sessionId: id, role: 'lead', at: clock })
  }
  db.chats.setRole({ sessionId: 'claude_w1', role: 'worker', at: clock })
  for (const id of Object.keys(NAMES)) {
    await threads.report({ sessionId: id }, { done: 'started' })
  }
})

afterEach(() => {
  db.close()
  chatLeads = {}
})

describe('a Lead address outlives the handover (hq-lead-successor, R3a)', () => {
  it('routes to successor lead: a send to the old Lead after the plan names a new one', async () => {
    expect(db.getSession('claude_lead')?.address).toBe(OLD)
    plans = [AFTER]
    const sent = await threads.send(
      { sessionId: 'claude_w1' },
      { address: OLD, text: 'NEEDS DECISION · T1 · acme · cap\nРешение: a или b?' }
    )
    expect(delivered.map((item) => item.sessionId)).toEqual(['claude_lead2'])
    expect(delivered[0].prompt).toContain(hqLeadPassedOnLine(OLD))
    expect(delivered[0].prompt).toContain('NEEDS DECISION · T1')
    expect(sent.sessionId).toBe('claude_lead2')
    expect(sent.forwardedFrom).toBe(OLD)
    expect(sent.entry.address).toBe(NEW)
  })

  // T12 (02.12): the old Lead launched a standing Lead (the Штаб) whose plan mentions it; after
  // `orca hq reassign --from <old> --to <new>` the plan guess took the Штаб for the successor and sent the
  // Штаб's own letter back to it. The reassign names the successor.
  it('reassign forwards old lead mail to successor, not to a Lead the old one launched', async () => {
    const SHTAB = 'acme-api/lead-shtab'
    expect(db.getSession('claude_shtab')?.address).toBe(SHTAB)
    db.chats.link({
      sessionId: 'claude_shtab',
      parentSessionId: 'claude_lead',
      via: 'launch',
      at: clock
    })
    plans = [
      plan(`Lead chat: ${NEW} (claude_lead2) · owner's go`),
      {
        file: 'shtab.md',
        mtimeMs: 2,
        text: `# LEAD · Shtab\nLead chat: ${SHTAB} (claude_shtab)\nStarted by ${OLD}\n`
      }
    ]
    const sendToOld = () =>
      threads.send(
        { sessionId: 'claude_shtab' },
        { address: OLD, text: 'Штаб: запись итога дублируется' }
      )
    // Without a reassign the plan guess decides — the 02.12 path: the held letter goes back to the Штаб.
    await sendToOld()
    await advance(HQ_LEAD_BATCH_WINDOW_MS)
    expect(delivered.map((item) => item.sessionId)).toEqual(['claude_shtab'])
    delivered = []
    db.chats.moveLead({
      chat: 'acme-api/w-payouts-report',
      sessionId: 'claude_w1',
      fromLead: OLD,
      toLead: NEW,
      toSessionId: 'claude_lead2',
      at: clock,
      whole: true
    })
    // Held for the old Lead, then given out: to the successor, not back to the Штаб.
    const sent = await sendToOld()
    expect(sent.sessionId).toBe('claude_lead2')
    expect(sent.forwardedFrom).toBe(OLD)
    await advance(HQ_LEAD_BATCH_WINDOW_MS)
    expect(delivered.map((item) => item.sessionId)).toEqual(['claude_lead2'])
    expect(delivered[0].prompt).toContain('Штаб: запись итога дублируется')
  })

  // Codex 02.12: `orca hq reassign --chats` moving part of a team leaves the old Lead in charge — mail to it
  // stays with it, even when no plan names it; only the moved chats' own mail is forwarded.
  it('a partial reassign does not redirect the old Lead mail; a whole team move does', async () => {
    plans = []
    db.chats.moveLead({
      chat: 'acme-api/w-payouts-report',
      sessionId: 'claude_w1',
      fromLead: OLD,
      toLead: NEW,
      toSessionId: 'claude_lead2',
      at: clock
    })
    const stayed = await threads.send(
      { sessionId: 'claude_shtab' },
      { address: OLD, text: 'stayed' }
    )
    expect(stayed.sessionId).toBe('claude_lead')
    expect(stayed.forwardedFrom).toBeUndefined()
    db.chats.moveLead({
      chat: 'acme-api/w-payouts-other',
      sessionId: 'claude_w2',
      fromLead: OLD,
      toLead: NEW,
      toSessionId: 'claude_lead2',
      at: clock + 1,
      whole: true
    })
    const after = await threads.send({ sessionId: 'claude_shtab' }, { address: OLD, text: 'after' })
    expect(after.sessionId).toBe('claude_lead2')
    expect(after.forwardedFrom).toBe(OLD)
    // Undo: the team goes back to the old Lead, which leads again.
    db.chats.moveLead({
      chat: 'acme-api/w-payouts-other',
      sessionId: 'claude_w2',
      fromLead: NEW,
      toLead: OLD,
      toSessionId: 'claude_lead',
      at: clock + 2,
      whole: true
    })
    const back = await threads.send({ sessionId: 'claude_shtab' }, { address: OLD, text: 'back' })
    expect(back.sessionId).toBe('claude_lead')
  })

  it('the owner typing from HQ+ to the old Lead is not redirected', async () => {
    plans = [AFTER]
    const sent = await threads.send({ sessionId: null }, { address: OLD, text: 'owner here' })
    expect(delivered.map((item) => item.sessionId)).toEqual(['claude_lead'])
    expect(sent.forwardedFrom).toBeUndefined()
  })

  it('routes to successor lead when the old Lead is closed, and by its session id too', async () => {
    plans = [AFTER]
    closed.add('claude_lead')
    await threads.send(
      { sessionId: 'claude_w1' },
      { address: 'claude_lead', text: 'BLOCKED · T1 · no key' }
    )
    expect(delivered.map((item) => item.sessionId)).toEqual(['claude_lead2'])
  })

  it('a held DONE batch for the old Lead goes to the new one when its window ends', async () => {
    const sent = await threads.send(
      { sessionId: 'claude_w1' },
      { address: OLD, text: 'DONE · T1 · acme' }
    )
    expect(sent.heldUntil).toBe(clock + HQ_LEAD_BATCH_SETTLE_MS)
    // The handover lands while the report waits; the old Lead is closed by then.
    plans = [AFTER]
    closed.add('claude_lead')
    await advance(HQ_LEAD_BATCH_WINDOW_MS)
    expect(delivered.map((item) => item.sessionId)).toEqual(['claude_lead2'])
    expect(delivered[0].prompt).toContain(hqLeadPassedOnLine(OLD))
    expect(delivered[0].prompt).toContain('DONE · T1 · acme')
  })

  it('a DONE sent after the handover waits in the new Lead batch, not the old one', async () => {
    plans = [AFTER]
    const sent = await threads.send({ sessionId: 'claude_w1' }, { address: OLD, text: 'DONE · T1' })
    expect(sent.heldUntil).toBeDefined()
    expect(sent.sessionId).toBe('claude_lead2')
    await advance(HQ_LEAD_BATCH_WINDOW_MS)
    expect(delivered.map((item) => item.sessionId)).toEqual(['claude_lead2'])
  })

  it('without a successor nothing changes: the old Lead gets it, a closed one is an error', async () => {
    await threads.send({ sessionId: 'claude_w1' }, { address: OLD, text: 'BLOCKED · T1' })
    expect(delivered.map((item) => item.sessionId)).toEqual(['claude_lead'])
    closed.add('claude_lead')
    await expect(
      threads.send({ sessionId: 'claude_w1' }, { address: OLD, text: 'BLOCKED · T1 again' })
    ).rejects.toThrow()
    expect(delivered).toHaveLength(1)
  })

  it('a held batch with no successor stays with the old Lead, and stays held when it is closed', async () => {
    await threads.send({ sessionId: 'claude_w1' }, { address: OLD, text: 'DONE · T1' })
    closed.add('claude_lead')
    await advance(HQ_LEAD_BATCH_WINDOW_MS)
    expect(delivered).toEqual([])
    closed.delete('claude_lead')
    await advance(HQ_LEAD_BATCH_WINDOW_MS * 2)
    expect(delivered.map((item) => item.sessionId)).toEqual(['claude_lead'])
  })

  // Codex 02.12: a chat given to the old Lead after its handover reports to that Lead, not the successor.
  it('a chat the old Lead leads now is not redirected', async () => {
    plans = [AFTER]
    chatLeads = { claude_w1: 'claude_lead' }
    await threads.send(
      { sessionId: 'claude_w1' },
      { address: OLD, text: 'NEEDS DECISION · T9 · acme · cap\nРешение: a или b?' }
    )
    expect(delivered.map((item) => item.sessionId)).toEqual(['claude_lead'])
  })

  it('the new Lead may still write to the old one', async () => {
    plans = [AFTER]
    await threads.send(
      { sessionId: 'claude_lead2' },
      { address: OLD, text: 'BLOCKED · what was T1 about?' }
    )
    expect(delivered.map((item) => item.sessionId)).toEqual(['claude_lead'])
  })

  it('a plan that cannot be read changes nothing', async () => {
    plans = [AFTER]
    const broken = createHqThreads({
      enabled: () => true,
      scope: async (caller) => ROOM(caller.sessionId ?? ''),
      pulse: {
        record: (inputs) => db.recordJournal(inputs),
        list: (query) => db.listJournal(query),
        getSession: (id) => db.getSession(id),
        noteSessions: (inputs) => db.noteSessions(inputs),
        listSessionsByAddress: (address) => db.listSessionsByAddress(address),
        getEntry: (id) => db.getJournalEntry(id),
        listPeople: () => db.listPeople(),
        upsertPerson: (input) => db.upsertPerson(input)
      },
      sessionName: (id) => NAMES[id] ?? null,
      sessionWorkspace: () => null,
      deliver,
      reopen: () => false,
      wait: async () => {},
      now: () => clock,
      leadSuccessor: async () => {
        throw new Error('HQ/runs not read')
      }
    })
    await broken.send({ sessionId: 'claude_w1' }, { address: OLD, text: 'DONE · T1' })
    expect(delivered.map((item) => item.sessionId)).toEqual(['claude_lead'])
  })

  it('hqLeadBatchSession alone still names the old thread (the successor is asked at delivery)', () => {
    const held = {
      address: OLD,
      sessionId: 'claude_lead',
      prompts: [],
      since: 0,
      dueAt: 0,
      tries: 0
    }
    expect(
      hqLeadBatchSession(
        {
          getSession: (id) => db.getSession(id),
          listSessionsByAddress: (a) => db.listSessionsByAddress(a)
        },
        held
      )
    ).toBe('claude_lead')
  })
})

describe('createHqLeadSuccessor', () => {
  const S = (sessionId: string, address: string | null): HqSession => ({
    sessionId,
    address,
    agent: 'claude',
    worktreeId: null,
    workspace: 'acme',
    project: 'hq',
    state: 'working',
    contextPct: null,
    openedAt: 0,
    lastActivityAt: 0,
    closedAt: null,
    parentSessionId: null,
    taskRef: null
  })
  const sessions = new Map([
    ['ann_lead', S('ann_lead', 'hq/lead-ann')],
    ['ann_lead2', S('ann_lead2', 'hq/lead-ann-2')],
    ['bob_lead', S('bob_lead', 'hq/lead-bob')]
  ])
  const successor = (
    texts: HqPlanText[],
    extra: {
      launchedBy?: (id: string) => string | null
      open?: string[]
      role?: string | null
      reassignedTo?: (lead: readonly string[]) => { lead: string; sessionId: string }[]
    } = {}
  ) =>
    createHqLeadSuccessor({
      plans: async () => texts,
      getSession: (id) => sessions.get(id) ?? null,
      listSessionsByAddress: (address) =>
        [...sessions.values()].filter((one) => one.address === address),
      ...(extra.open ? { openTabs: () => new Set(extra.open) } : {}),
      roleOf: () => (extra.role === undefined ? 'lead' : extra.role),
      ...(extra.launchedBy ? { launchedBy: extra.launchedBy } : {}),
      ...(extra.reassignedTo ? { reassignedTo: extra.reassignedTo } : {})
    })
  const ask = { sessionId: 'ann_lead', address: 'hq/lead-ann' }
  const named = (file: string, line: string, body = ''): HqPlanText => ({
    file,
    mtimeMs: 1,
    text: `# LEAD\n${line}\n${body}`
  })

  it('reads the «(was: …)» of a Lead line', async () => {
    const found = await successor([
      named('a.md', 'Lead chat: hq/lead-ann-2 (ann_lead2) (was: hq/lead-ann)')
    ])(ask)
    expect(found?.sessionId).toBe('ann_lead2')
  })

  it('takes a Lead the old one launched while the plan still mentions the old one', async () => {
    const texts = [named('a.md', 'Lead chat: hq/lead-ann-2 (ann_lead2)', 'Old Lead: hq/lead-ann')]
    await expect(successor(texts)(ask)).resolves.toBeNull()
    const found = await successor(texts, {
      launchedBy: (id) => (id === 'ann_lead2' ? 'ann_lead' : null)
    })(ask)
    expect(found?.sessionId).toBe('ann_lead2')
  })

  it('does not take a Lead launched by a chat that never led (no role)', async () => {
    const texts = [
      named('a.md', 'Lead chat: hq/lead-ann-2 (ann_lead2)', 'Launched from hq/lead-ann')
    ]
    const found = await successor(texts, {
      role: null,
      launchedBy: (id) => (id === 'ann_lead2' ? 'ann_lead' : null)
    })(ask)
    expect(found).toBeNull()
  })

  it('is null while any plan names the old chat as its Lead now', async () => {
    const found = await successor([
      named('a.md', 'Lead chat: hq/lead-ann-2 (ann_lead2) (was: hq/lead-ann)'),
      named('b.md', 'Lead chat: hq/lead-ann (ann_lead)')
    ])(ask)
    expect(found).toBeNull()
  })

  it('is null when plans name different successors and not exactly one is open', async () => {
    const texts = [
      named('a.md', 'Lead chat: hq/lead-ann-2 (ann_lead2) (was: hq/lead-ann)'),
      named('b.md', 'Lead chat: hq/lead-bob (bob_lead) (was: hq/lead-ann)')
    ]
    await expect(successor(texts)(ask)).resolves.toBeNull()
    const found = await successor(texts, { open: ['bob_lead'] })(ask)
    expect(found?.sessionId).toBe('bob_lead')
  })

  it('a reassign wins over a launched Lead, follows a chain, and yields to a plan the old one still leads', async () => {
    const texts = [
      named('a.md', 'Lead chat: hq/lead-ann-2 (ann_lead2)'),
      named('b.md', 'Lead chat: hq/lead-bob (bob_lead)', 'Started by hq/lead-ann')
    ]
    const launchedBy = (id: string) => (id === 'bob_lead' ? 'ann_lead' : null)
    expect((await successor(texts, { launchedBy })(ask))?.sessionId).toBe('bob_lead')
    const moves: Record<string, { lead: string; sessionId: string }> = {
      'hq/lead-ann': { lead: 'hq/lead-ann-2', sessionId: 'ann_lead2' }
    }
    const reassignedTo = (names: readonly string[]) =>
      names.map((name) => moves[name]).filter(Boolean)
    const found = await successor(texts, { launchedBy, reassignedTo })(ask)
    expect(found).toMatchObject({ sessionId: 'ann_lead2', address: 'hq/lead-ann-2', plan: 'a.md' })
    moves['ann_lead2'] = { lead: 'hq/lead-bob', sessionId: 'bob_lead' }
    // ann_lead2 leads a.md: the chain stops there; leading nothing, it hands on to bob_lead.
    expect((await successor(texts, { reassignedTo })(ask))?.sessionId).toBe('ann_lead2')
    expect((await successor([texts[1]], { reassignedTo })(ask))?.sessionId).toBe('bob_lead')
    const stillLeads = [...texts, named('c.md', 'Lead chat: hq/lead-ann (ann_lead)')]
    await expect(successor(stillLeads, { reassignedTo })(ask)).resolves.toBeNull()
  })

  it('a plan «(was: …)» beats an older reassign; a reassign target relaunched on its thread is found open', async () => {
    const reassignedTo = (names: readonly string[]) =>
      names.includes('hq/lead-ann') ? [{ lead: 'hq/lead-ann-2', sessionId: 'ann_lead2' }] : []
    const wasBob = [named('b.md', 'Lead chat: hq/lead-bob (bob_lead) (was: hq/lead-ann)')]
    expect((await successor(wasBob, { reassignedTo })(ask))?.sessionId).toBe('bob_lead')
    sessions.set('ann_lead2b', S('ann_lead2b', 'hq/lead-ann-2'))
    try {
      const found = await successor([], { reassignedTo, open: ['ann_lead2b'] })(ask)
      expect(found?.sessionId).toBe('ann_lead2b')
    } finally {
      sessions.delete('ann_lead2b')
    }
  })
})
