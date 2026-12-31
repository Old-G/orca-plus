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
import { createHqLeadReassign } from './hq-lead-reassign'
import { hqDeliverLeadBatch, hqLeadBatchGiveUp } from './hq-lead-delivery'
import { parseHqLeadHeld } from './hq-lead-held'
import { hqLeadBatchReceiptId } from './register-hq-lead-batch'
import { hqGiveBackLeadBatch, partsOf } from './hq-lead-give-back'
import { HQ_RECIPIENT_TRIES } from './hq-lead-successor'

// Who gets a message: records decide for every kind of it, and the owner's stays in the chat it names.

const OLD = 'chat/lead-acme'
const NEXT = 'chat/lead-beta'

let db: PulseDb
let threads: HqThreads
let batch: HqLeadBatch
let tabs: Set<string>
let pinned: boolean
let sent: string[]
let prompts: string[]
let timers: (() => void)[]
let clock: number
/** Runs once as a chat takes a message, before its last check. */
let atAdmission: (() => void) | null
let heldDeps: () => Parameters<typeof hqDeliverLeadBatch>[0]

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
  pinned = false
  sent = []
  prompts = []
  timers = []
  atAdmission = null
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
    leadMoveOf: (chat: string, lead: string, between?: { from: string | null; to: string }) =>
      db.chats.leadMoveOf(chat, lead, between),
    deliverySession: (id: string) => db.chats.deliverySession(id),
    workChain: (id: string) => db.chats.workChain(id)
  }
  const deliver = async (
    sessionId: string,
    prompt: string,
    validate?: () => void
  ): Promise<boolean> => {
    if (!tabs.has(sessionId)) {
      return false
    }
    atAdmission?.()
    validate?.()
    sent.push(sessionId)
    prompts.push(prompt)
    return true
  }
  const delivery = {
    pulse,
    openTabs: () => tabs,
    sessionWorkspace: (id: string) => db.getSession(id)?.worktreeId ?? null,
    deliver,
    reopen: (sessionId: string) => Boolean(tabs.add(sessionId)),
    wait: async () => {}
  }
  const heldDelivery = {
    ...delivery,
    sendHeld: (id: string, prompt: string, _op: string, validate: () => void) =>
      deliver(id, prompt, validate)
  }
  heldDeps = () => heldDelivery
  batch = queueOf({
    flush: (held, prompt) => hqDeliverLeadBatch(heldDelivery, held, prompt, 'op'),
    giveBack: (held, why, last) =>
      hqGiveBackLeadBatch(
        {
          ...delivery,
          deliver: heldDelivery.sendHeld,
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

const moveW1 = (whole: boolean): void =>
  db.chats.moveLead({
    chat: 'acme-api/one',
    sessionId: 'w1',
    fromLead: OLD,
    toLead: NEXT,
    toSessionId: 'next',
    at: clock,
    whole
  })
const openNext = (address = NEXT, parent: string | null = null): void => {
  clock += 1
  note('next', address, parent)
  tabs.add('next')
}

const LEAD_IS = {
  open: () => {},
  closed: () => tabs.delete('old'),
  continued: () => {
    openNext(OLD, 'old')
    tabs.delete('old')
  },
  'continued by a chat that closed': () => {
    note('next', OLD, 'old')
  },
  'continued by two': () => {
    openNext('chat/fork-1', 'old')
    note('next-2', 'chat/fork-2', 'old')
    tabs.add('next-2')
    tabs.delete('old')
  },
  'handed over': () => {
    openNext()
    moveW1(true)
    tabs.delete('old')
  },
  'handed over and still open': () => {
    openNext()
    moveW1(true)
  },
  'handed over to a Lead whose heir closed': () => {
    openNext()
    moveW1(true)
    note('late', NEXT, 'next')
  },
  'followed by a Lead only its plan names': () => {
    openNext()
    tabs.delete('old')
  },
  'without this chat, which moved': () => {
    openNext()
    moveW1(false)
  },
  'without another chat, which moved': () => {
    openNext()
    db.chats.moveLead({
      chat: 'acme-api/two',
      sessionId: 'w2',
      fromLead: OLD,
      toLead: NEXT,
      toSessionId: 'next',
      at: clock,
      whole: false
    })
  },
  'closed, its address with a stranger': () => {
    tabs.delete('old')
    openNext(OLD)
  },
  'closed after it launched another Lead': () => {
    openNext()
    db.chats.link({ sessionId: 'next', parentSessionId: 'old', via: 'launch', at: clock })
    tabs.delete('old')
  }
}
type LeadIs = keyof typeof LEAD_IS

const WRITER = { agent: 'w1', owner: null, 'new Lead': 'next' }

/** Every closed chat a message brought back is closed again before the next one. */
async function got(tabsBefore: ReadonlySet<string>, run: () => Promise<unknown>): Promise<string> {
  sent = []
  const refused = await run().then(
    () => false,
    () => true
  )
  tabs = new Set(tabsBefore)
  return refused ? 'refused' : sent.join(' ')
}

// HL1: who writes × what became of the Lead × how the message goes → who gets it.
it.each<[keyof typeof WRITER, LeadIs, string, string]>([
  ['agent', 'open', 'old', 'old'],
  ['agent', 'closed', 'old', 'w1'],
  ['agent', 'continued', 'next', 'next'],
  ['agent', 'continued by a chat that closed', 'old', 'old'],
  ['agent', 'continued by two', 'refused', 'w1'],
  ['agent', 'handed over', 'next', 'next'],
  ['agent', 'handed over and still open', 'next', 'next'],
  ['agent', 'handed over to a Lead whose heir closed', 'next', 'next'],
  ['agent', 'followed by a Lead only its plan names', 'old', 'w1'],
  ['agent', 'without this chat, which moved', 'next', 'old'],
  ['agent', 'without another chat, which moved', 'old', 'old'],
  ['agent', 'closed, its address with a stranger', 'next', 'w1'],
  ['agent', 'closed after it launched another Lead', 'old', 'w1'],
  ['new Lead', 'handed over', 'old', 'next'],
  ['new Lead', 'handed over and still open', 'old', 'old'],
  ['new Lead', 'handed over to a Lead whose heir closed', 'old', 'old'],
  ['new Lead', 'followed by a Lead only its plan names', 'old', 'next']
])('the %s writes to a Lead %s: now to %s, held to %s', async (who, state, now, held) => {
  const send = (text: string) => threads.send({ sessionId: WRITER[who] }, { address: OLD, text })
  await send('DONE · held')
  LEAD_IS[state]()
  const before = new Set(tabs)
  expect(await got(before, () => runTimers(HQ_LEAD_BATCH_MAX_TRIES))).toBe(held)
  expect(await got(before, () => send('BLOCKED · urgent'))).toBe(now)
  pinned = true
  expect(await got(before, () => send('DONE · direct'))).toBe(now)
})

it.each<[LeadIs, string]>([
  ['open', 'old'],
  ['closed', 'old'],
  ['continued', 'next'],
  ['continued by a chat that closed', 'next'],
  ['continued by two', 'refused'],
  ['handed over', 'old'],
  ['handed over and still open', 'old'],
  ['followed by a Lead only its plan names', 'old'],
  ['without another chat, which moved', 'old'],
  ['closed, its address with a stranger', 'old']
])('the owner writes to a Lead %s: it goes to %s, held by nobody', async (state, to) => {
  LEAD_IS[state]()
  const before = new Set(tabs)
  for (const text of ['DONE · direct', 'BLOCKED · urgent']) {
    const send = () => threads.send({ sessionId: null }, { address: 'old', text })
    expect(await got(before, send)).toBe(to)
  }
  expect(batch.undelivered()).toEqual([])
})

it.each<[LeadIs, string]>([
  ['open', 'old'],
  ['closed', ''],
  ['continued', 'next'],
  ['continued by two', ''],
  ['handed over', 'next'],
  ['handed over to a Lead whose heir closed', 'next'],
  ['followed by a Lead only its plan names', ''],
  ['closed, its address with a stranger', '']
])('what a Lead %s wrote to a chat that closed comes back to «%s»', async (state, to) => {
  note('boss', 'chat/lead-boss')
  db.chats.setRole({ sessionId: 'boss', role: 'lead', at: clock })
  tabs.add('boss')
  await threads.send({ sessionId: 'old' }, { address: 'boss', text: 'DONE · held' })
  tabs.delete('boss')
  LEAD_IS[state]()
  expect(await got(tabs, () => runTimers(HQ_LEAD_BATCH_MAX_TRIES))).toBe(to)
  expect(db.listJournal({ address: 'chat/lead-boss', source: 'lead-give-back' })).toHaveLength(1)
})

it('a stranger on a former Lead’s address has nothing to do with that Lead’s handover', async () => {
  LEAD_IS['handed over']()
  clock += 1
  note('stranger', OLD)
  note('boss', 'chat/lead-boss')
  db.chats.setRole({ sessionId: 'boss', role: 'lead', at: clock })
  tabs.add('boss')
  await threads.send({ sessionId: 'stranger' }, { address: 'boss', text: 'DONE · held' })
  tabs.delete('boss')
  await runTimers(HQ_LEAD_BATCH_MAX_TRIES)
  expect(sent).toEqual([])
  await threads.send({ sessionId: 'w1' }, { address: 'stranger', text: 'BLOCKED · x' })
  expect(sent).toEqual(['stranger'])
})

it('the words of a chat that leads now never come to it with the others held for the old Lead', async () => {
  openNext()
  await threads.send({ sessionId: 'w1' }, { address: OLD, text: 'DONE · from w1' })
  await threads.send({ sessionId: 'next' }, { address: OLD, text: 'DONE · from next' })
  moveW1(true)
  await runTimers()
  expect(sent.toSorted()).toEqual(['next', 'old'])
  expect(prompts[sent.indexOf('old')]).toContain('from next')
  expect(prompts[sent.indexOf('next')]).not.toContain('from next')
})

it('a parked chat that writes to its own address reaches who has its work, not itself', async () => {
  note('next', OLD, 'old')
  clock += 1
  note('late', 'chat/lead-late')
  tabs.add('late')
  db.chats.recordHandover({
    fromLead: OLD,
    toLead: 'chat/lead-late',
    toSessionId: 'late',
    at: clock
  })
  await threads.send({ sessionId: 'old' }, { address: OLD, text: 'BLOCKED · x' })
  expect(sent).toEqual(['late'])
})

it('a chat opened before the handover that gets the old address later has no part in it', async () => {
  note('early', 'chat/early')
  tabs.add('early')
  LEAD_IS['handed over']()
  clock += 1
  note('early', OLD)
  await threads.send({ sessionId: 'w1' }, { address: 'early', text: 'BLOCKED · x' })
  expect(sent).toEqual(['early'])
})

it('a chat moved to another Lead while its message goes reaches the new one, once', async () => {
  atAdmission = () => {
    atAdmission = null
    LEAD_IS['without this chat, which moved']()
  }
  await threads.send({ sessionId: 'w1' }, { address: OLD, text: 'BLOCKED · x' })
  expect(sent).toEqual(['next'])
})

it('a stranger on the old Lead’s address takes nothing from its handover, nor does its own', async () => {
  await threads.send({ sessionId: 'w1' }, { address: OLD, text: 'DONE · held' })
  LEAD_IS['handed over']()
  clock += 1
  note('stranger', OLD)
  await runTimers()
  expect(sent.splice(0)).toEqual(['next'])
  note('heir', 'chat/lead-heir')
  tabs.add('heir')
  const to = { toLead: 'chat/lead-heir', toSessionId: 'heir' }
  db.chats.recordHandover({ fromLead: OLD, ...to, at: clock + 1 })
  await threads.send({ sessionId: 'w1' }, { address: 'old', text: 'BLOCKED · x' })
  expect(sent).toEqual(['next'])
})

it('an urgent message goes alone; those held keep their own chat, their order, and come once', async () => {
  await threads.send({ sessionId: 'w1' }, { address: OLD, text: 'DONE · first' })
  await threads.send({ sessionId: 'w1' }, { address: OLD, text: 'DONE · second' })
  openNext()
  atAdmission = () => {
    atAdmission = null
    moveW1(true)
  }
  await threads.send({ sessionId: 'next' }, { address: 'old', text: 'BLOCKED · urgent' })
  expect(sent).toEqual(['old'])
  expect(prompts[0]).not.toMatch(/first|second/)
  await runTimers(3)
  expect(sent).toEqual(['old', 'next'])
  expect(prompts[1]).toMatch(/first.*second/s)
  expect(batch.undelivered()).toEqual([])
})

it('a reassign of the whole team leaves held messages to the queue: each to its own chat, once', async () => {
  openNext()
  await threads.send({ sessionId: 'w1' }, { address: OLD, text: 'DONE · from w1' })
  await threads.send({ sessionId: 'next' }, { address: OLD, text: 'DONE · from next' })
  db.chats.link({ sessionId: 'w1', parentSessionId: 'old', via: 'launch', at: clock })
  const chat = { workspace: 'acme', midTurn: false, tabOpen: true }
  const reassign = createHqLeadReassign({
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
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only what the move reads.
    live: async () => ['old', 'next', 'w1'].map((sessionId) => ({ ...chat, sessionId })) as never,
    deliver: async (_id, prompt) => Boolean(notices.push(prompt)),
    rewritePlans: async () => [],
    now: () => clock
  })
  const notices: string[] = []
  const done = await reassign.reassign({}, { from: OLD, to: NEXT, keepOld: true })
  expect(done.moved.map((moved) => moved.sessionId)).toEqual(['w1'])
  expect(notices.join()).not.toContain('from w1')
  await runTimers()
  expect(sent.toSorted()).toEqual(['next', 'old'])
  expect(prompts[sent.indexOf('next')]).toContain('from w1')
  expect(prompts[sent.indexOf('old')]).toContain('from next')
  expect(batch.undelivered()).toEqual([])
})

it('a chat whose state cannot be read right now does not leave its messages stuck', async () => {
  const taken: string[] = []
  const queue = queueOf({
    busy: () => {
      throw new Error('database is locked')
    },
    flush: async (held) => Boolean(taken.push(...held.prompts))
  })
  await queue.start()
  queue.hold('a', 'a', 'one')
  await runTimers(2)
  expect(taken).toEqual(['one'])
})

it('a part that splits again never shares an id or a card with an earlier one', async () => {
  LEAD_IS['handed over and still open']()
  const held = { ...saved(OLD), sessionId: 'old', part: 'next' }
  const again = { ...held, prompts: ['w1', 'next'], senders: ['w1', 'next'] }
  const parts = await hqDeliverLeadBatch(heldDeps(), again, 'x', 'op')
  expect(Array.isArray(parts) && parts.map((item) => item.part)).toEqual(['next>next', 'next>old'])
})

it('messages for two chats are on disk apart, each under its own id, before either goes', async () => {
  const one: HqLeadHeld = { ...saved('a'), prompts: ['same'], senders: ['x'], part: 'x' }
  const two: HqLeadHeld = { ...saved('a'), prompts: ['same'], senders: ['y'], part: 'y' }
  expect(hqLeadBatchReceiptId(one)).not.toBe(hqLeadBatchReceiptId(two))
  expect(parseHqLeadHeld(JSON.stringify([one]))[0].part).toBe('x')
  let onDisk: HqLeadHeld[] = []
  let failing = false
  const seen: number[] = []
  const queue = queueOf({
    flush: async (held) => {
      if (!held.part) {
        return [one, two]
      }
      seen.push(onDisk.filter((item) => item.part).length)
      return true
    },
    save: async (held) => {
      if (failing) {
        throw new Error('disk full')
      }
      onDisk = held
    }
  })
  await queue.start()
  queue.hold('a', 'a', 'same')
  failing = true
  await runTimers()
  expect(seen).toEqual([])
  expect(queue.undelivered()?.flatMap((item) => item.prompts)).toEqual(['same'])
  failing = false
  await runTimers()
  expect(seen).toEqual([2, 2])
})

it('two parts whose receipts cannot be read each leave the owner a card', () => {
  for (const part of ['x', 'y']) {
    const held = { ...saved(OLD), prompts: [`from ${part}`], part }
    const pulse = {
      getSession: (id: string) => db.getSession(id),
      record: (inputs: Parameters<PulseDb['recordJournal']>[0]) => db.recordJournal(inputs),
      list: (query: Parameters<PulseDb['listJournal']>[0]) => db.listJournal(query)
    }
    hqLeadBatchGiveUp({ pulse, now: () => clock }, held, held.prompts[0])
  }
  const text = db.listJournal({ address: OLD, source: 'lead-batch', status: 'open' })
  expect(text.map((row) => row.body).join()).toMatch(/from x.*from y|from y.*from x/s)
})

it('a handover that lands as the chat takes the message sends it to the new Lead, once', async () => {
  const land = () => {
    atAdmission = null
    LEAD_IS['handed over and still open']()
  }
  await threads.send({ sessionId: 'w1' }, { address: OLD, text: 'DONE · held' })
  atAdmission = land
  await runTimers()
  expect(sent).toEqual(['next'])
})

it('a direct message whose chat hands over meanwhile goes to the new Lead, once', async () => {
  atAdmission = () => {
    atAdmission = null
    LEAD_IS['handed over and still open']()
  }
  await threads.send({ sessionId: 'w1' }, { address: 'old', text: 'BLOCKED · x' })
  expect(sent).toEqual(['next'])
})

it('a chat that changes on every try ends the tries: the sender hears, nothing waits forever', async () => {
  let hop = 0
  const hand = () => {
    const from = hop === 0 ? 'old' : `hop-${hop}`
    hop += 1
    clock += 1
    note(`hop-${hop}`, `chat/hop-${hop}`)
    tabs.add(`hop-${hop}`)
    const to = { toLead: `hop-${hop}`, toSessionId: `hop-${hop}` }
    db.chats.recordHandover({ fromLead: from, ...to, at: clock })
  }
  await threads.send({ sessionId: 'w1' }, { address: OLD, text: 'DONE · held' })
  let asked = 0
  atAdmission = () => {
    asked += 1
    if (asked <= HQ_LEAD_BATCH_MAX_TRIES * HQ_RECIPIENT_TRIES) {
      hand()
    }
  }
  await runTimers(HQ_LEAD_BATCH_MAX_TRIES)
  expect(sent).toEqual(['w1'])
  expect(batch.undelivered()).toEqual([])
  sent = []
  atAdmission = hand
  const direct = threads.send({ sessionId: 'w1' }, { address: 'old', text: 'BLOCKED · x' })
  await expect(direct).rejects.toThrow('Not sent')
  expect(sent).toEqual([])
})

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
