import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import type { HqCallerScope } from './hq-journal-rooms'
import { createHqThreads, type HqThreads } from './hq-journal-threads'
import { hqDeliverLeadBatch } from './hq-journal-send'
import { hqLeadPassedOnLine } from './hq-lead-successor'
import {
  createHqLeadBatch,
  HQ_LEAD_BATCH_SETTLE_MS,
  HQ_LEAD_BATCH_WINDOW_MS,
  type HqLeadBatch
} from './hq-lead-batch'
import { createHqPlanHeirs, type HqPlanText } from './hq-lead-of'

// Custom build (hq-lead-successor, R3a): what comes to a Lead whose plan names a new Lead goes there.

let db: PulseDb
let threads: HqThreads
let batch: HqLeadBatch
let clock: number
let delivered: { sessionId: string; prompt: string }[]
let closed: Set<string>
let plans: HqPlanText[]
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
    workChain: (id: string, planned?: (chat: string) => string | null) =>
      db.chats.workChain(id, planned),
    record: (inputs: Parameters<PulseDb['recordJournal']>[0]) => db.recordJournal(inputs)
  }
  const planHeirs = createHqPlanHeirs({
    plans: async () => plans,
    getSession: pulse.getSession,
    liveSessionOf: (id) => db.chats.liveSessionOf(id),
    listSessionsByAddress: pulse.listSessionsByAddress
  })
  const delivery = {
    pulse,
    planHeirs,
    sessionWorkspace: () => null,
    deliver,
    reopen: () => false,
    wait: async () => {}
  }
  batch = createHqLeadBatch({
    busy: () => false,
    flush: (held, prompt) => hqDeliverLeadBatch(delivery, held, prompt),
    giveUp: () => {},
    giveBack: async () => ({ refused: null, unsettled: null }),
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
      workChain: pulse.workChain,
      setRole: (input) => db.chats.setRole(input)
    },
    sessionName: (id) => NAMES[id] ?? null,
    sessionWorkspace: () => null,
    deliver,
    reopen: () => false,
    wait: async () => {},
    now: () => clock,
    leadBatch: batch,
    planHeirs
  })
  for (const id of ['claude_lead', 'claude_lead2', 'claude_shtab']) {
    db.chats.setRole({ sessionId: id, role: 'lead', at: clock })
  }
  db.chats.setRole({ sessionId: 'claude_w1', role: 'worker', at: clock })
  for (const id of Object.keys(NAMES)) {
    await threads.report({ sessionId: id }, { done: 'started' })
  }
})

afterEach(() => db.close())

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
    // Without a reassign no record names a successor: the old Lead keeps its letter.
    await sendToOld()
    await advance(HQ_LEAD_BATCH_WINDOW_MS)
    expect(delivered.map((item) => item.sessionId)).toEqual(['claude_lead'])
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
      planHeirs: async () => {
        throw new Error('HQ/runs not read')
      }
    })
    await broken.send({ sessionId: 'claude_w1' }, { address: OLD, text: 'DONE · T1' })
    expect(delivered.map((item) => item.sessionId)).toEqual(['claude_lead'])
  })
})
