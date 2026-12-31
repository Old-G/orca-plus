import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import { hqPlusLog } from '../../shared/hq-plus-log'
import type { HqCallerScope } from './hq-journal-rooms'
import { createHqThreads, type HqThreads } from './hq-journal-threads'
import { hqDeliverLeadBatch, hqLeadBatchGiveUp } from './hq-journal-send'
import { hqLeadBatchSession } from './hq-lead-delivery'
import {
  createHqLeadBatch,
  HQ_LEAD_BATCH_BUSY_STEP_MS,
  HQ_LEAD_BATCH_MAX_TRIES,
  HQ_LEAD_BATCH_SETTLE_MS,
  HQ_LEAD_BATCH_WINDOW_MS,
  hqLeadUrgent,
  parseHqLeadHeld,
  type HqLeadBatch,
  type HqLeadHeld
} from './hq-lead-batch'

let db: PulseDb
let threads: HqThreads
let batch: HqLeadBatch
let clock: number
let delivered: { sessionId: string; prompt: string }[]
let givenBack: string[]
let busy: Set<string>
let closed: Set<string>
let saved: HqLeadHeld[]
let tabs: Set<string> | null
let timers: { at: number; run: () => void; cancelled: boolean }[]

const ROOM = (sessionId: string): HqCallerScope => ({
  kind: 'room',
  room: 'acme',
  project: 'acme-api',
  sessionId,
  worktreeId: 'r-api::/w/api'
})
const SCOPES: Record<string, HqCallerScope> = {
  claude_lead: ROOM('claude_lead'),
  claude_plain: ROOM('claude_plain'),
  claude_w1: ROOM('claude_w1'),
  claude_w2: ROOM('claude_w2'),
  claude_heir: ROOM('claude_heir')
}

/** Runs every timer due by `clock + ms`, in order, like the event loop would. */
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

function makeBatch(): HqLeadBatch {
  const pulse = {
    getSession: (id: string) => db.getSession(id),
    workChain: db.chats.workChain,
    record: (inputs: Parameters<PulseDb['recordJournal']>[0]) => db.recordJournal(inputs),
    list: (query: Parameters<PulseDb['listJournal']>[0]) => db.listJournal(query)
  }
  const deps = {
    pulse,
    sessionWorkspace: () => null,
    deliver,
    reopen: () => false,
    wait: async () => {}
  }
  return createHqLeadBatch({
    busy: (held) => busy.has(hqLeadBatchSession({ pulse }, held)),
    flush: (held, prompt) => hqDeliverLeadBatch(deps, held, prompt),
    giveBack: async (held) => {
      givenBack.push(...held.prompts)
      return { refused: null, unsettled: null }
    },
    giveUp: (held, prompt) => hqLeadBatchGiveUp({ pulse, now: () => clock }, held, prompt),
    load: async () => saved,
    save: async (held) => {
      saved = held
    },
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
}

beforeEach(async () => {
  db = new PulseDb(':memory:')
  clock = 1_000_000
  delivered = []
  givenBack = []
  busy = new Set()
  closed = new Set()
  saved = []
  tabs = null
  timers = []
  batch = makeBatch()
  await batch.start()
  threads = createHqThreads({
    enabled: () => true,
    scope: async (caller) =>
      SCOPES[caller.sessionId ?? ''] ?? { kind: 'overview', sessionId: null, worktreeId: null },
    pulse: {
      record: (inputs) => db.recordJournal(inputs),
      list: (query) => db.listJournal(query),
      getSession: (id) => db.getSession(id),
      noteSessions: (inputs) => db.noteSessions(inputs),
      listSessionsByAddress: (address) => db.listSessionsByAddress(address),
      workChain: db.chats.workChain,
      getEntry: (id) => db.getJournalEntry(id),
      listPeople: () => db.listPeople(),
      upsertPerson: (input) => db.upsertPerson(input),
      linkChat: (input) => db.chats.link(input),
      roleOf: (id) => db.chats.roleOf(id),
      setRole: (input) => db.chats.setRole(input),
      isPinned: (id) => db.chats.isPinned(id)
    },
    sessionName: (id) =>
      (
        {
          claude_lead: 'LEAD · Payouts',
          claude_plain: 'Refund limits',
          claude_w1: 'W · Payouts report',
          claude_w2: 'W · Payouts export'
        } as Record<string, string>
      )[id] ?? null,
    sessionWorkspace: () => null,
    deliver,
    reopen: () => false,
    wait: async () => {},
    openTabs: () => tabs,
    now: () => clock,
    leadBatch: batch
  })
  db.chats.setRole({ sessionId: 'claude_lead', role: 'lead', at: clock })
  for (const id of ['claude_w1', 'claude_w2']) {
    db.chats.setRole({ sessionId: id, role: 'worker', at: clock })
  }
  for (const id of ['claude_lead', 'claude_plain', 'claude_w1', 'claude_w2']) {
    await threads.report({ sessionId: id }, { done: 'started' })
  }
})

afterEach(() => db.close())

const lead = (): string => db.getSession('claude_lead')?.address ?? ''

describe('hqLeadUrgent', () => {
  it('reads the first non-empty line only', () => {
    expect(hqLeadUrgent('BLOCKED · T3 · acme · build')).toBe(true)
    expect(hqLeadUrgent('\n  NEEDS DECISION · T2')).toBe(true)
    expect(hqLeadUrgent('needs decision: a or b?')).toBe(true)
    expect(hqLeadUrgent('T3 BLOCKED: no key')).toBe(true)
    expect(hqLeadUrgent('Done: T3 BLOCKED: no key')).toBe(true)
    expect(hqLeadUrgent('Done: T3 NEEDS DECISION')).toBe(true)
    expect(hqLeadUrgent('so it is blocked')).toBe(false)
    expect(hqLeadUrgent('DONE · T1\nnot BLOCKED anymore')).toBe(false)
    expect(hqLeadUrgent('Not BLOCKED')).toBe(false)
  })
})

describe('Lead batch', () => {
  it('hands five DONE reports that come during a Lead turn over as one message when it ends', async () => {
    expect(lead()).toBe('acme-api/lead-payouts')
    busy.add('claude_lead')
    for (let n = 1; n <= 5; n += 1) {
      const sent = await threads.send(
        { sessionId: n % 2 ? 'claude_w1' : 'claude_w2' },
        { address: lead(), text: `DONE · T${n} · acme · step ${n}` }
      )
      expect(sent.heldUntil).toBe(1_000_000 + HQ_LEAD_BATCH_SETTLE_MS)
      expect(sent.entry.title).toContain(`DONE · T${n}`)
      await advance(60_000)
    }
    expect(delivered).toEqual([])
    busy.delete('claude_lead')
    await advance(HQ_LEAD_BATCH_BUSY_STEP_MS)
    expect(delivered).toHaveLength(1)
    expect(delivered[0].sessionId).toBe('claude_lead')
    expect(delivered[0].prompt).toMatch(/^Orca\+ · 5 messages to this Lead, held since/)
    for (let n = 1; n <= 5; n += 1) {
      expect(delivered[0].prompt).toContain(`DONE · T${n} · acme · step ${n}`)
    }
    expect(delivered[0].prompt).toContain('from thread acme-api/w-payouts-report')
    expect(saved).toEqual([])
  })

  it('C9: a DONE to a free Lead arrives within seconds, even after the worker chat closed', async () => {
    await threads.send(
      { sessionId: 'claude_w1' },
      { address: lead(), text: 'DONE · C5 · acme · shipped' }
    )
    // Why: autoclose takes the worker's tab right after the turn that sent DONE.
    closed.add('claude_w1')
    expect(delivered).toEqual([])
    await advance(HQ_LEAD_BATCH_SETTLE_MS)
    expect(delivered).toHaveLength(1)
    expect(delivered[0].sessionId).toBe('claude_lead')
    expect(delivered[0].prompt).toContain('DONE · C5 · acme · shipped')
    expect(saved).toEqual([])
  })

  it('C9: a DONE held through a restart still reaches the Lead after the worker chat closed', async () => {
    await threads.send({ sessionId: 'claude_w1' }, { address: lead(), text: 'DONE · C5' })
    closed.add('claude_w1')
    timers = []
    const restarted = makeBatch()
    await restarted.start()
    await advance(60_000)
    expect(delivered).toHaveLength(1)
    expect(delivered[0].prompt).toContain('DONE · C5')
  })

  it('does not wait on a Lead whose turn never seems to end: the window caps it', async () => {
    busy.add('claude_lead')
    await threads.send({ sessionId: 'claude_w1' }, { address: lead(), text: 'DONE · T1' })
    await advance(HQ_LEAD_BATCH_WINDOW_MS - HQ_LEAD_BATCH_BUSY_STEP_MS)
    expect(delivered).toEqual([])
    await advance(HQ_LEAD_BATCH_BUSY_STEP_MS * 2)
    expect(delivered).toHaveLength(1)
  })

  it('sends a BLOCKED at once and alone; what was held before it follows in order, once', async () => {
    await threads.send({ sessionId: 'claude_w1' }, { address: lead(), text: 'DONE · T1' })
    await threads.send({ sessionId: 'claude_w2' }, { address: lead(), text: 'DONE · T2' })
    const blocked = await threads.send(
      { sessionId: 'claude_w1' },
      { address: lead(), text: 'BLOCKED · T3 · acme · no key' }
    )
    expect(blocked.heldUntil).toBeUndefined()
    expect(delivered).toHaveLength(1)
    expect(delivered[0].prompt).toContain('BLOCKED · T3')
    expect(delivered[0].prompt).not.toContain('DONE')
    // The urgent one starts a turn; the held ones wait for its end, not for good.
    busy.add('claude_lead')
    await advance(HQ_LEAD_BATCH_SETTLE_MS)
    expect(delivered).toHaveLength(1)
    busy.clear()
    await advance(HQ_LEAD_BATCH_WINDOW_MS * 2)
    expect(delivered).toHaveLength(2)
    const { prompt } = delivered[1]
    expect(prompt).toContain('2 messages')
    expect(prompt.indexOf('DONE · T1')).toBeLessThan(prompt.indexOf('DONE · T2'))
  })

  it('sends a lone NEEDS DECISION as it is', async () => {
    await threads.send(
      { sessionId: 'claude_w1' },
      { address: lead(), text: 'NEEDS DECISION · T2 · acme · cap\nРешение: a или b?' }
    )
    expect(delivered).toHaveLength(1)
    expect(delivered[0].prompt).toMatch(
      /^Orca\+ · a message from thread acme-api\/w-payouts-report:/
    )
  })

  it('never holds a message for a pinned Lead', async () => {
    db.chats.pin('claude_lead', clock)
    const sent = await threads.send(
      { sessionId: 'claude_w1' },
      { address: lead(), text: 'DONE · T1' }
    )
    expect(sent.heldUntil).toBeUndefined()
    expect(delivered.map((item) => item.sessionId)).toEqual(['claude_lead'])
  })

  it('leaves chats without the lead role as they were', async () => {
    const plain = db.getSession('claude_plain')?.address ?? ''
    const toPlain = await threads.send(
      { sessionId: 'claude_w1' },
      { address: plain, text: 'DONE · T1' }
    )
    const toWorker = await threads.send(
      { sessionId: 'claude_lead' },
      { address: 'claude_w2', text: 'От лида: go on' }
    )
    expect(delivered[0].prompt).toBe(
      ['Orca+ · a message from thread acme-api/w-payouts-report:', '"""', 'DONE · T1', '"""'].join(
        '\n'
      )
    )
    expect(toPlain.heldUntil).toBeUndefined()
    expect(toWorker.heldUntil).toBeUndefined()
    expect(delivered.map((item) => item.sessionId)).toEqual(['claude_plain', 'claude_w2'])
  })

  it('never holds the owner typing in HQ+; the held ones follow', async () => {
    await threads.send({ sessionId: 'claude_w1' }, { address: lead(), text: 'DONE · T1' })
    const owner = await threads.send({}, { address: lead(), text: 'Ship T1.' })
    expect(owner.heldUntil).toBeUndefined()
    expect(delivered).toHaveLength(1)
    expect(delivered[0].prompt).toContain('from thread HQ+')
    expect(delivered[0].prompt).not.toContain('DONE')
    await advance(HQ_LEAD_BATCH_SETTLE_MS)
    expect(delivered[1].prompt).toContain('DONE · T1')
  })

  it('keeps holding while the Lead is in a turn; what comes meanwhile goes in the same message', async () => {
    busy.add('claude_lead')
    await threads.send({ sessionId: 'claude_w1' }, { address: lead(), text: 'DONE · T1' })
    await advance(HQ_LEAD_BATCH_WINDOW_MS / 2)
    expect(delivered).toEqual([])
    await threads.send({ sessionId: 'claude_w2' }, { address: lead(), text: 'DONE · T2' })
    busy.delete('claude_lead')
    await advance(HQ_LEAD_BATCH_BUSY_STEP_MS)
    expect(delivered).toHaveLength(1)
    expect(delivered[0].prompt).toContain('DONE · T1')
    expect(delivered[0].prompt).toContain('DONE · T2')
  })

  it('picks the held messages up again after a restart', async () => {
    await threads.send({ sessionId: 'claude_w1' }, { address: lead(), text: 'DONE · T1' })
    expect(parseHqLeadHeld(JSON.stringify(saved))).toHaveLength(1)
    timers = []
    const restarted = makeBatch()
    await restarted.start()
    await advance(HQ_LEAD_BATCH_WINDOW_MS)
    expect(delivered).toHaveLength(1)
    expect(delivered[0].prompt).toContain('DONE · T1')
  })

  it('keeps a batch the Lead could not take, tries again a window later, then gives it back', async () => {
    await threads.send({ sessionId: 'claude_w1' }, { address: lead(), text: 'DONE · T1' })
    closed.add('claude_lead')
    await advance(HQ_LEAD_BATCH_SETTLE_MS)
    expect(saved).toHaveLength(1)
    expect(saved[0]).toMatchObject({ tries: 1, dueAt: clock + HQ_LEAD_BATCH_WINDOW_MS })
    await advance(HQ_LEAD_BATCH_WINDOW_MS * (HQ_LEAD_BATCH_MAX_TRIES - 1))
    expect(saved).toEqual([])
    expect(delivered).toEqual([])
    expect(givenBack).toHaveLength(1)
    expect(givenBack[0]).toContain('DONE · T1')
    await advance(HQ_LEAD_BATCH_WINDOW_MS * 3)
    expect(givenBack).toHaveLength(1)
    expect(db.listJournal({ source: 'lead-batch', limit: 5 })).toEqual([])
  })

  describe('lines about messages no Lead took', () => {
    const giveUp = (since: number, prompts: string[], address = 'chat/lead-acme') =>
      hqLeadBatchGiveUp(
        {
          pulse: {
            getSession: () => null,
            record: (inputs) => db.recordJournal(inputs),
            list: (query) => db.listJournal(query)
          },
          now: () => since
        },
        { address, sessionId: 'claude_gone', prompts, since, dueAt: since, tries: 3 },
        prompts.join('\n\n')
      )
    const open = (address = 'chat/lead-acme') =>
      db.listJournal({ source: 'lead-batch', status: 'open', address })

    it('a lead has one open line about held messages', () => {
      giveUp(1, ['DONE · T1'])
      giveUp(2, ['DONE · T2', 'DONE · T3'])
      giveUp(3, ['DONE · T4'])
      giveUp(4, ['DONE · other'], 'chat/lead-other')
      expect(open()).toHaveLength(1)
      expect(open()[0].title).toContain('Check 4 held messages')
      expect(open()[0].body).toBe('DONE · T1\n\nDONE · T2\n\nDONE · T3\n\nDONE · T4')
      expect(open('chat/lead-other')).toHaveLength(1)
      // The same batch again, after a crash before the save, must not close its own line.
      giveUp(3, ['DONE · T4'])
      expect(open()[0].body).toContain('DONE · T1')
    })

    it('leaves a line open when its messages do not fit in the new one', () => {
      giveUp(1, ['a'.repeat(3_000)])
      giveUp(2, ['b'.repeat(3_000)])
      expect(open().map((row) => row.body?.length)).toEqual([3_000, 3_000])
    })
  })

  it('the card with held messages outlives the Lead’s reports and its handoff, until the owner answers', async () => {
    const giveUp = (since: number, prompt: string) =>
      hqLeadBatchGiveUp(
        {
          pulse: {
            getSession: (id) => db.getSession(id),
            record: (inputs) => db.recordJournal(inputs),
            list: (query) => db.listJournal(query)
          },
          now: () => clock
        },
        {
          address: lead(),
          sessionId: 'claude_lead',
          prompts: [prompt],
          since,
          dueAt: since,
          tries: 3
        },
        prompt
      )
    const card = () => db.listJournal({ source: 'lead-batch', status: 'open' })
    const questions = () =>
      db.listJournal({ sessionId: 'claude_lead', source: 'chat-report', status: 'open' })
    await threads.report({ sessionId: 'claude_lead' }, { done: 'Asked', ask: 'Ship it?' })
    clock += 1_000
    giveUp(1, 'DONE · T1')
    clock += 1_000
    await threads.report({ sessionId: 'claude_lead' }, { done: 'Next turn' })
    expect(questions()).toEqual([])
    expect(card()).toMatchObject([{ body: 'DONE · T1' }])
    const shown = hqPlusLog(db.listJournal({ limit: 100 }), [], 0)
    expect(shown.find((item) => item.id === card()[0].id)).toMatchObject({
      kind: 'card',
      open: true
    })

    threads.handoff('claude_lead', 'claude_heir')
    clock += 1_000
    await threads.report({ sessionId: 'claude_heir' }, { done: 'Went on' })
    expect(card()).toMatchObject([{ sessionId: 'claude_heir', body: 'DONE · T1' }])
    giveUp(2, 'DONE · T2')
    expect(card()).toMatchObject([{ body: 'DONE · T1\n\nDONE · T2' }])

    const { id, address } = card()[0]
    await threads.send({}, { address: address ?? '', text: 'Seen', replyTo: id })
    expect(card()).toEqual([])
  })

  it('puts the held ones back when an urgent message cannot be delivered', async () => {
    await threads.send({ sessionId: 'claude_w1' }, { address: lead(), text: 'DONE · T1' })
    closed.add('claude_lead')
    await expect(
      threads.send({ sessionId: 'claude_w2' }, { address: lead(), text: 'BLOCKED · T2' })
    ).rejects.toThrow(/could not bring it back/)
    expect(saved).toHaveLength(1)
    expect(saved[0].prompts).toHaveLength(1)
    expect(saved[0].prompts[0]).toContain('DONE · T1')
    await threads.send({ sessionId: 'claude_w2' }, { address: lead(), text: 'DONE · T3' })
    closed.delete('claude_lead')
    await advance(HQ_LEAD_BATCH_WINDOW_MS)
    expect(delivered).toHaveLength(1)
    const prompt = delivered[0].prompt
    expect(prompt.indexOf('DONE · T1')).toBeLessThan(prompt.indexOf('DONE · T3'))
  })

  it('follows a handoff: an urgent one goes to the new chat at once, the held ones after it, each once', async () => {
    await threads.send({ sessionId: 'claude_w1' }, { address: lead(), text: 'DONE · T1' })
    const address = lead()
    clock += 1_000
    threads.handoff('claude_lead', 'claude_lead2')
    expect(db.chats.roleOf('claude_lead2')).toBe('lead')
    expect(db.listSessionsByAddress(address)[0]?.sessionId).toBe('claude_lead2')
    await threads.send({ sessionId: 'claude_w2' }, { address, text: 'BLOCKED · T2' })
    await advance(HQ_LEAD_BATCH_SETTLE_MS)
    expect(delivered.map((item) => item.sessionId)).toEqual(['claude_lead2', 'claude_lead2'])
    expect(delivered.map((item) => item.prompt.match(/DONE · T1|BLOCKED · T2/g))).toEqual([
      ['BLOCKED · T2'],
      ['DONE · T1']
    ])
  })

  it('waits for the saved batches before an urgent message, so none is left behind', async () => {
    await threads.send({ sessionId: 'claude_w1' }, { address: lead(), text: 'DONE · T1' })
    timers = []
    let release: () => void = () => {}
    const restarted = createHqLeadBatch({
      busy: () => false,
      flush: async () => true,
      giveBack: async () => ({ refused: null, unsettled: null }),
      giveUp: () => {},
      load: () =>
        new Promise((resolve) => {
          release = () => resolve(parseHqLeadHeld(JSON.stringify(saved)))
        }),
      save: async () => {},
      now: () => clock,
      schedule: () => () => {},
      log: () => {}
    })
    const starting = restarted.start()
    let taken: ReturnType<HqLeadBatch['take']> | undefined
    const urgent = restarted.ready.then(() => {
      taken = restarted.take(lead())
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(taken).toBeUndefined()
    release()
    await Promise.all([starting, urgent])
    expect(taken?.prompts[0]).toContain('DONE · T1')
  })

  // T15: a held batch needs an open tab, so a report to a Lead that closed itself goes at once and reopens it.
  it('does not hold a report for a closed Lead', async () => {
    tabs = new Set()
    await threads.send({ sessionId: 'claude_w1' }, { address: lead(), text: 'DONE · C5' })
    expect(delivered.map((item) => item.sessionId)).toEqual(['claude_lead'])
    expect(saved).toEqual([])
  })
})

describe('a batch on its way to the Lead', () => {
  function pendingBatch(flush: HqLeadBatchFlush): { lead: HqLeadBatch; file: () => HqLeadHeld[] } {
    let file: HqLeadHeld[] = []
    const lead = createHqLeadBatch({
      busy: () => false,
      flush,
      giveBack: async () => ({ refused: null, unsettled: null }),
      giveUp: () => {},
      load: async () => [],
      save: async (held) => {
        file = held
      },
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
    return { lead, file: () => file }
  }
  type HqLeadBatchFlush = Parameters<typeof createHqLeadBatch>[0]['flush']
  const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

  it('stays in the saved file while a due batch is still being delivered', async () => {
    let land: (ok: boolean) => void = () => {}
    const { lead, file } = pendingBatch(
      () =>
        new Promise<boolean>((resolve) => {
          land = resolve
        })
    )
    await lead.start()
    lead.hold('acme/lead', 'claude_lead', 'DONE · T1')
    await advance(HQ_LEAD_BATCH_WINDOW_MS)
    await settle()
    expect(file().map((held) => held.prompts)).toEqual([['DONE · T1']])
    land(true)
    await settle()
    await settle()
    expect(file()).toEqual([])
  })

  it('keeps taken messages saved until the urgent delivery lands', async () => {
    const { lead, file } = pendingBatch(async () => true)
    await lead.start()
    lead.hold('acme/lead', 'claude_lead', 'DONE · T1')
    await settle()
    const taken = lead.take('acme/lead')
    await settle()
    expect(file().map((held) => held.prompts)).toEqual([['DONE · T1']])
    lead.delivered(taken!)
    await settle()
    expect(file()).toEqual([])
  })
})

it('never combines a held report with a different lead reusing the address', async () => {
  const address = lead()
  await threads.send({ sessionId: 'claude_w1' }, { address, text: 'DONE · original' })
  db.noteSessions([
    { ...db.getSession('claude_lead')!, sessionId: 'replacement', at: clock + 1000 }
  ])
  db.chats.setRole({ sessionId: 'replacement', role: 'lead', at: clock + 1000 })
  await threads.send({ sessionId: 'claude_w2' }, { address: 'replacement', text: 'BLOCKED · new' })
  expect(delivered.map((d) => d.sessionId)).toEqual(['replacement'])
  expect(delivered[0].prompt).not.toContain('DONE · original')
  await advance(HQ_LEAD_BATCH_SETTLE_MS)
  expect(delivered.map((d) => d.sessionId)).toEqual(['replacement', 'claude_lead'])
  expect(delivered[1].prompt).toContain('DONE · original')
})

it('does not admit a delayed batch on a closed chat', async () => {
  const item: HqLeadHeld = {
    address: lead(),
    sessionId: 'claude_lead',
    prompts: ['A'],
    since: clock,
    dueAt: clock,
    tries: 0
  }
  const pulse = {
    getSession: (id: string) => db.getSession(id),
    workChain: db.chats.workChain
  }
  const deps = {
    pulse,
    openTabs: () => new Set<string>(),
    sessionWorkspace: () => 'new-folder',
    deliver,
    reopen: () => true,
    wait: async () => {},
    sendHeld: async () => true
  }
  expect(await hqDeliverLeadBatch(deps, item, 'A', 'op')).toBe(false)
})

it('B7: a batch admitted before a crash is dropped on restart, not merged with a newer one', async () => {
  const lead = 'chat/lead-acme'
  const admittedBatch: HqLeadHeld = {
    address: lead,
    sessionId: 'claude_lead',
    prompts: ['DONE · T1'],
    since: 1_000,
    dueAt: 6_000,
    tries: 0
  }
  const newer: HqLeadHeld = { ...admittedBatch, prompts: ['DONE · T2'], since: 2_000, dueAt: 7_000 }
  let disk: HqLeadHeld[] = [newer, admittedBatch]
  const sent: string[] = []
  const pending: { run: () => void }[] = []
  const restarted = createHqLeadBatch({
    busy: () => false,
    flush: async (_held, prompt) => {
      sent.push(prompt)
      return true
    },
    giveBack: async () => ({ refused: null, unsettled: null }),
    giveUp: () => {},
    admitted: async (held) => held.since === admittedBatch.since,
    load: async () => disk,
    save: async (held) => {
      disk = held
    },
    now: () => 10_000,
    schedule: (run) => {
      pending.push({ run })
      return () => {}
    },
    log: () => {}
  })
  await restarted.start()
  for (const timer of pending.splice(0)) {
    timer.run()
  }
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(sent).toEqual(['DONE · T2'])
  expect(disk).toEqual([])
})

it('B7: with no chat host yet, restored batches stay apart and unsent until receipts can be read', async () => {
  const first: HqLeadHeld = {
    address: 'chat/lead-acme',
    sessionId: 'claude_lead',
    prompts: ['DONE · T1'],
    since: 1_000,
    dueAt: 6_000,
    tries: 0
  }
  const newer: HqLeadHeld = { ...first, prompts: ['DONE · T2'], since: 2_000, dueAt: 7_000 }
  let disk: HqLeadHeld[] = [newer, first]
  let hostUp = false
  const sent: string[] = []
  let pending: (() => void)[] = []
  const restarted = createHqLeadBatch({
    busy: () => false,
    flush: async (_held, prompt) => {
      sent.push(prompt)
      return true
    },
    giveBack: async () => ({ refused: null, unsettled: null }),
    giveUp: () => {},
    admitted: async (held) => (hostUp ? held.since === first.since : null),
    load: async () => disk,
    save: async (held) => {
      disk = held
    },
    now: () => 10_000,
    schedule: (run) => {
      pending.push(run)
      return () => {}
    },
    log: () => {}
  })
  const runTimers = async (): Promise<void> => {
    const due = pending
    pending = []
    for (const run of due) {
      run()
    }
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  await restarted.start()
  await runTimers()
  expect(sent).toEqual([])
  expect(disk).toHaveLength(2)
  hostUp = true
  await runTimers()
  await runTimers()
  expect(sent).toEqual(['DONE · T2'])
  expect(disk).toEqual([])
})
