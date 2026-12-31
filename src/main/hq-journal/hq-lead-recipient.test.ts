import { afterEach, beforeEach, expect, it } from 'vitest'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import { createHqThreads, type HqThreads } from './hq-journal-threads'
import {
  createHqLeadBatch,
  HQ_LEAD_BATCH_MAX_CHECKS,
  HQ_LEAD_BATCH_MAX_TRIES,
  type HqLeadBatch,
  type HqLeadBatchDeps,
  type HqLeadHeld
} from './hq-lead-batch'
import { hqDeliverLeadBatch } from './hq-lead-delivery'
import { hqGiveBackLeadBatch, partsOf } from './hq-lead-give-back'
import { createHqLeadSuccessor, type HqPlanText } from './hq-lead-of'

// Who gets a message: records decide for every kind of it, and the owner's stays in the chat it names.

const OLD = 'chat/lead-acme'
const NEXT = 'chat/lead-beta'

let db: PulseDb
let threads: HqThreads
let batch: HqLeadBatch
let tabs: Set<string>
let plans: HqPlanText[]
let pinned: boolean
let sent: string[]
let prompts: string[]
let timers: (() => void)[]
let clock: number

function note(sessionId: string, address: string, parentSessionId: string | null = null): void {
  const row = { agent: null, workspace: 'acme', contextPct: null, taskRef: null }
  const place = { worktreeId: `r-acme::/w/${sessionId}`, project: address.split('/')[0] }
  db.noteSessions([
    { ...row, ...place, state: 'done', sessionId, address, parentSessionId, at: clock }
  ])
}

async function runTimers(rounds = 1): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    clock += 60 * 60_000
    for (const run of timers.splice(0)) {
      run()
    }
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

const queueOf = (deps: Partial<HqLeadBatchDeps>): HqLeadBatch =>
  createHqLeadBatch({
    busy: () => false,
    flush: async () => false,
    giveBack: async () => ({ refused: null, unsettled: null }),
    giveUp: () => {},
    load: async () => [],
    save: async () => {},
    now: () => clock,
    schedule: (run) => {
      timers.push(run)
      return () => {
        timers = timers.filter((timer) => timer !== run)
      }
    },
    log: () => {},
    ...deps
  })

beforeEach(async () => {
  db = new PulseDb(':memory:')
  clock = 1_700_000_000_000
  tabs = new Set(['old', 'w1'])
  plans = []
  pinned = false
  sent = []
  prompts = []
  timers = []
  const pulse = {
    record: (inputs: Parameters<PulseDb['recordJournal']>[0]) => db.recordJournal(inputs),
    list: (query: Parameters<PulseDb['listJournal']>[0]) => db.listJournal(query),
    getSession: (id: string) => db.getSession(id),
    noteSessions: (inputs: Parameters<PulseDb['noteSessions']>[0]) => db.noteSessions(inputs),
    listSessionsByAddress: (address: string) => db.listSessionsByAddress(address),
    getEntry: (id: string) => db.getJournalEntry(id),
    listPeople: () => db.listPeople(),
    upsertPerson: (input: Parameters<PulseDb['upsertPerson']>[0]) => db.upsertPerson(input),
    roleOf: (id: string) => db.chats.roleOf(id),
    isPinned: () => pinned,
    deliverySession: (id: string) => db.chats.deliverySession(id),
    recordedChain: (id: string) => db.chats.recordedChain(id)
  }
  const records = {
    plans: async () => plans,
    openTabs: () => tabs,
    getSession: pulse.getSession,
    listSessionsByAddress: pulse.listSessionsByAddress,
    deliverySession: pulse.deliverySession,
    liveSessionOf: (id: string) => db.chats.liveSessionOf(id),
    reassignedTo: (lead: readonly string[]) => db.chats.leadsReassignedTo(lead)
  }
  const deliver = async (sessionId: string, prompt: string): Promise<boolean> => {
    if (!tabs.has(sessionId)) {
      return false
    }
    sent.push(sessionId)
    prompts.push(prompt)
    return true
  }
  const delivery = {
    pulse,
    leadSuccessor: createHqLeadSuccessor(records),
    openTabs: () => tabs,
    sessionWorkspace: (id: string) => db.getSession(id)?.worktreeId ?? null,
    deliver,
    reopen: (sessionId: string) => Boolean(tabs.add(sessionId)),
    wait: async () => {}
  }
  batch = queueOf({
    flush: (held, prompt) => hqDeliverLeadBatch(delivery, held, prompt),
    giveBack: (held, why, last) =>
      hqGiveBackLeadBatch(
        {
          ...delivery,
          receipt: async () => null,
          canTake: (id) => tabs.has(id),
          working: () => false,
          now: () => clock
        },
        held,
        why,
        last
      )
  })
  await batch.start()
  threads = createHqThreads({
    ...delivery,
    enabled: () => true,
    scope: async ({ sessionId }) =>
      sessionId
        ? { kind: 'room', room: 'acme', project: 'acme-api', sessionId, worktreeId: null }
        : { kind: 'overview', sessionId: null, worktreeId: null },
    sessionName: () => null,
    now: () => clock,
    leadBatch: batch
  })
  note('old', OLD)
  note('w1', 'acme-api/one')
  for (const sessionId of ['old', 'next']) {
    db.chats.setRole({ sessionId, role: 'lead', at: clock })
  }
})

afterEach(() => db.close())

const LEAD_IS = {
  open: () => {},
  closed: () => tabs.delete('old'),
  'handed over': () => {
    note('next', NEXT)
    tabs.add('next')
    db.chats.recordHandover({ fromLead: OLD, toLead: NEXT, toSessionId: 'next', at: clock })
    tabs.delete('old')
  },
  'closed after it launched another Lead': () => {
    note('next', NEXT)
    tabs.add('next')
    db.chats.link({ sessionId: 'next', parentSessionId: 'old', via: 'launch', at: clock })
    const text = `# LEAD · Beta\nLead chat: ${NEXT} (next)\nStarted by ${OLD}\n`
    plans = [{ file: 'beta.md', mtimeMs: 1, text }]
    tabs.delete('old')
  }
}

it.each([
  ['agent', 'open', 'old', 'old', 'old'],
  ['agent', 'closed', 'old', 'w1', 'old'],
  ['agent', 'handed over', 'next', 'next', 'next'],
  ['agent', 'closed after it launched another Lead', 'old', 'w1', 'old'],
  ['owner', 'open', 'old', 'old', 'old'],
  ['owner', 'closed', 'old', 'old', 'old'],
  ['owner', 'handed over', 'old', 'old', 'old'],
  ['owner', 'closed after it launched another Lead', 'old', 'old', 'old']
] as const)(
  'a message of the %s to a Lead that is %s: direct to %s, held to %s, urgent to %s',
  async (from, state, direct, held, urgent) => {
    const caller = { sessionId: from === 'agent' ? 'w1' : null }
    const send = (text: string) => threads.send(caller, { address: OLD, text })
    // Held while the Lead is open; its state changes before the queue goes out.
    await send('DONE · held')
    LEAD_IS[state]()
    await runTimers(HQ_LEAD_BATCH_MAX_TRIES)
    expect(sent.splice(0)).toEqual([held])
    if (state.startsWith('closed')) {
      tabs.delete('old')
    }
    await send('BLOCKED · urgent')
    expect(sent.splice(0)).toEqual([urgent])
    if (state.startsWith('closed')) {
      tabs.delete('old')
    }
    pinned = true
    await send('DONE · direct')
    expect(sent).toEqual([direct])
  }
)

it('a report to the heir on the same thread never joins the queue of the chat before it', async () => {
  await threads.send({ sessionId: 'w1' }, { address: OLD, text: 'DONE · for old' })
  note('next', OLD, 'old')
  tabs.add('next')
  await threads.send({ sessionId: 'w1' }, { address: 'next', text: 'DONE · for next' })
  tabs.delete('next')
  await runTimers(HQ_LEAD_BATCH_MAX_TRIES)
  expect(sent).toEqual(['next', 'old'])
  expect(prompts.map((text) => text.match(/for (old|next)/g))).toEqual([['for next'], ['for old']])
})

it('a new Lead that two open chats continue is no successor: the held message goes back', async () => {
  await threads.send({ sessionId: 'w1' }, { address: OLD, text: 'DONE · held' })
  LEAD_IS['handed over']()
  tabs.delete('next')
  for (const fork of ['fork-1', 'fork-2']) {
    note(fork, `chat/${fork}`, 'next')
    tabs.add(fork)
  }
  await runTimers(HQ_LEAD_BATCH_MAX_TRIES)
  expect(sent).toEqual(['w1'])
})

const saved = (address: string): HqLeadHeld => ({
  address,
  sessionId: address,
  prompts: [address],
  since: clock,
  dueAt: clock,
  tries: 0
})

it('no write of the queue file lacks a queue whose receipt was just read', async () => {
  let readable = false
  const writes: number[] = []
  const queue = queueOf({
    load: async () => [saved('a'), saved('b')],
    admitted: async () => (readable ? false : null),
    save: async (held) => {
      writes.push(held.length)
    }
  })
  await queue.start()
  readable = true
  await runTimers()
  expect(writes.length).toBeGreaterThan(0)
  expect(writes.filter((count) => count < 2)).toEqual([])
})

it('the journal switched off while the queue is saved or read keeps the messages waiting', async () => {
  let paused = false
  const given: string[] = []
  const queue = queueOf({
    paused: () => paused,
    flush: async () => 'folder-gone',
    save: async (held) => {
      paused ||= held.some((item) => item.returning)
    },
    giveBack: async (held) => {
      given.push(...held.prompts)
      return { refused: null, unsettled: null }
    }
  })
  await queue.start()
  queue.hold('a', 'a', 'one')
  await runTimers(3)
  expect(given).toEqual([])
  expect(queue.undelivered()?.flatMap((item) => item.prompts)).toEqual(['one'])

  timers = []
  paused = false
  let checks = 0
  const unread = queueOf({
    paused: () => paused,
    load: async () => [saved('b')],
    admitted: async () => {
      checks += 1
      paused = checks >= HQ_LEAD_BATCH_MAX_CHECKS
      return null
    },
    giveUp: (held) => given.push(...held.prompts)
  })
  await unread.start()
  await runTimers(HQ_LEAD_BATCH_MAX_CHECKS + 2)
  expect(checks).toBe(HQ_LEAD_BATCH_MAX_CHECKS)
  expect(given).toEqual([])

  timers = []
  paused = false
  const failing = queueOf({
    paused: () => paused,
    load: async () => [
      { ...saved('c'), tries: HQ_LEAD_BATCH_MAX_TRIES * 2, returning: 'not-taken' }
    ],
    giveBack: async (held) => {
      paused = true
      return { refused: null, unsettled: held }
    },
    giveUp: (held) => given.push(...held.prompts)
  })
  await failing.start()
  await runTimers(3)
  expect(paused).toBe(true)
  expect(given).toEqual([])
})

it('a journal switched off between two senders writes no row for the second', async () => {
  let paused = false
  const queue = {
    pulse: {
      getSession: (id: string) => db.getSession(id),
      record: (inputs: Parameters<PulseDb['recordJournal']>[0]) => db.recordJournal(inputs)
    },
    receipt: async () => null,
    deliver: async () => (paused = true),
    openTabs: () => tabs,
    canTake: () => true,
    working: () => false,
    paused: () => paused,
    now: () => clock
  }
  const held = { ...saved(OLD), prompts: ['one', 'two'], senders: ['w1', null] }
  const { refused } = await hqGiveBackLeadBatch(queue, held, 'not-taken')
  expect(refused?.prompts).toEqual(['two'])
  expect(db.listJournal({ address: OLD }).map((row) => row.body)).toEqual(['one'])
})

it('a long message kept in journal rows is whole: no space lost at a cut, no character split', () => {
  for (const shift of [0, 1, 2, 3, 4, 5]) {
    const text = `${'x'.repeat(shift)}${'    😀'.repeat(2_000)}`
    const bodies = partsOf(text).map((part, index) => {
      const row = { workspace: 'acme', kind: 'chat.message', at: clock, project: 'chat' } as const
      const ref = { address: OLD, sessionId: 'old', personId: null, replyTo: null }
      const more = { needs: 'nobody', status: 'dropped', refKind: 'session', refId: 'old' } as const
      const dedupeKey = `cut:${shift}:${index}`
      db.recordJournal([
        { ...row, ...ref, ...more, title: 'Part', body: part.body, source: 'test', dedupeKey }
      ])
      return db.listJournal({ dedupeKey, limit: 1 })[0].body ?? ''
    })
    expect(bodies.join('')).toBe(text)
    expect(bodies.filter((body) => /\p{Surrogate}/u.test(body))).toEqual([])
  }
  const cutOff = '\uD83D'
  expect(partsOf(cutOff).map((part) => part.body)).toEqual([cutOff])
})
