import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import { hqChatSendDelivery } from '../orca-plus/waiting-replies/deliver-waiting-reply'
import { createHqThreads, type HqThreads } from './hq-journal-threads'
import { isHqNotDelivered } from './hq-journal-send'
import {
  HQ_LEAD_BATCH_FILE,
  HQ_LEAD_BATCH_MAX_TRIES,
  HQ_LEAD_BATCH_WINDOW_MS,
  parseHqLeadHeld
} from './hq-lead-batch'
import type { HqLeadHeld } from './hq-lead-batch'
import { createHqLeadSuccessor } from './hq-lead-of'
import { registerHqLeadBatch } from './register-hq-lead-batch'

const LEAD = 'lead-1'
const LEAD_ADDRESS = 'chat/lead-acme'
const START = 1_700_000_000_000
const HOUR = 60 * 60_000

const realSetTimeout = setTimeout

type Sent = { sessionId: string; text: string }
type Receipt = { sessionId: string; callerKey: string }

let db: PulseDb
let dir: string
let threads: HqThreads
/** Sessions whose worktree was removed from Orca. */
let gone: Set<string>
let running: Set<string>
let tabs: Set<string>
let sent: Sent[]
let receipts: Map<string, Receipt>
let failWrites: boolean
/** Chats that refuse a turn for a passing reason. */
let refusing: Set<string>
/** Whether a session's folder can be read on disk now. */
let unplugged: Set<string>
let working: Set<string>
/** Chats whose send fails right after the chat took the message. */
let failAfter: Set<string>
let receiptsUnreadable: boolean
let journalOn: boolean
/** Sends wait for it, as for a slow host. */
let holdSend: Promise<void> | null

const workspaceOf = (sessionId: string) => `r-acme::/w/${sessionId}`

async function settle(): Promise<void> {
  for (let i = 0; i < 40; i += 1) {
    await new Promise((resolve) => setImmediate(resolve))
  }
}

async function advance(ms: number): Promise<void> {
  await settle()
  await vi.advanceTimersByTimeAsync(ms)
  await settle()
}

const onDisk = async (): Promise<HqLeadHeld[]> =>
  parseHqLeadHeld(await readFile(join(dir, HQ_LEAD_BATCH_FILE), 'utf8').catch(() => '[]'))

/** The folder check and the queue file take real disk time, which the fake clock does not move. */
async function eventually<T>(read: () => Promise<T> | T, done: (value: T) => boolean): Promise<T> {
  for (let tries = 0; tries < 300; tries += 1) {
    const value = await read()
    if (done(value)) {
      return value
    }
    await new Promise((resolve) => realSetTimeout(resolve, 10))
  }
  throw new Error(`Still ${JSON.stringify(await read())}`)
}

const expectOnDisk = (prompts: number): Promise<HqLeadHeld[]> =>
  eventually(onDisk, (held) => held.flatMap((item) => item.prompts).length === prompts)

/** The queue tried, failed and holds the messages for its next try. */
const expectTried = (tries: number): Promise<HqLeadHeld[]> =>
  eventually(onDisk, (held) => held.length === 1 && held[0].tries === tries)

const textsTo = (sessionId: string) =>
  sent.filter((item) => item.sessionId === sessionId).map((item) => item.text)

const notDelivered = () =>
  db.listJournal({ address: LEAD_ADDRESS }).filter((row) => row.title.startsWith('Not delivered'))

function note(sessionId: string, address: string, parentSessionId: string | null = null): void {
  db.noteSessions([
    {
      sessionId,
      address,
      agent: null,
      worktreeId: workspaceOf(sessionId),
      workspace: 'acme',
      project: address.split('/')[0],
      state: 'done',
      contextPct: null,
      parentSessionId,
      taskRef: null,
      at: Date.now()
    }
  ])
}

/** Starts Orca+'s queue as the app does; called again it stands for a restart. */
async function startOrca(): Promise<void> {
  // clearAllTimers also turns the fake clock back.
  const now = Date.now()
  vi.clearAllTimers()
  vi.setSystemTime(now)
  const pulse = {
    record: (inputs: Parameters<PulseDb['recordJournal']>[0]) => {
      if (failWrites) {
        throw new Error('disk full')
      }
      return db.recordJournal(inputs)
    },
    list: (query: Parameters<PulseDb['listJournal']>[0]) => db.listJournal(query),
    getSession: (id: string) => db.getSession(id),
    noteSessions: (inputs: Parameters<PulseDb['noteSessions']>[0]) => db.noteSessions(inputs),
    listSessionsByAddress: (address: string) => db.listSessionsByAddress(address),
    getEntry: (id: string) => db.getJournalEntry(id),
    listPeople: () => db.listPeople(),
    upsertPerson: (input: Parameters<PulseDb['upsertPerson']>[0]) => db.upsertPerson(input),
    roleOf: (id: string) => db.chats.roleOf(id),
    deliverySession: (id: string) => db.chats.deliverySession(id),
    recordedChain: (id: string) => db.chats.recordedChain(id)
  }
  const delivery = {
    pulse,
    sessionWorkspace: workspaceOf,
    deliver: hqChatSendDelivery,
    reopen: () => false,
    wait: async () => {},
    openTabs: () => tabs,
    enabled: () => journalOn,
    leadSuccessor: createHqLeadSuccessor({
      plans: async () => [],
      openTabs: () => tabs,
      getSession: pulse.getSession,
      listSessionsByAddress: pulse.listSessionsByAddress,
      deliverySession: pulse.deliverySession,
      reassignedTo: (lead) => db.chats.leadsReassignedTo(lead)
    })
  }
  const leadBatch = registerHqLeadBatch(dir, {
    ...delivery,
    successor: (id) => db.chats.supervisorSuccessor(id)
  })
  threads = createHqThreads({
    ...delivery,
    scope: async ({ sessionId }) =>
      sessionId
        ? { kind: 'room', room: 'acme', project: 'acme-api', sessionId, worktreeId: null }
        : { kind: 'overview', sessionId: null, worktreeId: null },
    sessionName: () => null,
    now: Date.now,
    leadBatch
  })
  await leadBatch.ready
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: START })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  dir = await mkdtemp(join(tmpdir(), 'hq-give-back-'))
  db = new PulseDb(':memory:')
  gone = new Set()
  running = new Set()
  tabs = new Set([LEAD, 'w1', 'w2'])
  sent = []
  receipts = new Map()
  failWrites = false
  refusing = new Set()
  unplugged = new Set()
  working = new Set()
  failAfter = new Set()
  receiptsUnreadable = false
  journalOn = true
  holdSend = null
  await mkdir(join(dir, 'w'))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: serves every host read the queue makes.
  setStructuredAgentSessionHost({
    deps: {
      store: {
        getRecord: (sessionId: string) => ({
          sessionId,
          location: { workspaceId: workspaceOf(sessionId), executionHostId: 'local' },
          lease: { runtimeFence: 5 }
        }),
        readCommandReceipt: async (_scope: object, operationId: string) => {
          const known = receipts.get(operationId)
          if (receiptsUnreadable) {
            return { verdict: 'unreadable' }
          }
          return known
            ? {
                verdict: 'readable',
                receipt: {
                  ...known,
                  status: 'accepted',
                  method: 'agentSession.send',
                  acceptedAt: 1,
                  result: { kind: 'journaled' }
                }
              }
            : { verdict: 'absent' }
        }
      },
      resolveWorkspacePath: async (workspaceId: string) =>
        [...unplugged].some((id) => workspaceOf(id) === workspaceId)
          ? join(dir, 'unplugged')
          : join(dir, 'w'),
      isWorkspaceGone: (workspaceId: string) =>
        [...gone].some((sessionId) => workspaceOf(sessionId) === workspaceId)
    },
    reads: { agentRunning: (sessionId: string) => running.has(sessionId) },
    tabs: { isSessionTabVisible: (sessionId: string) => tabs.has(sessionId) },
    readStatusSummary: (id: string) => (working.has(id) ? { status: 'working' } : null),
    send: async (
      caller: { callerKey: string },
      message: {
        envelope: { sessionId: string; clientOperationId: string }
        body: { blocks: { text: string }[] }
        beforeRun?: () => void
        admitting?: () => void
      }
    ) => {
      await holdSend
      message.beforeRun?.()
      message.admitting?.()
      const { sessionId, clientOperationId } = message.envelope
      if (refusing.has(sessionId)) {
        return { ok: false, refusal: { code: 'agent_session_busy' } }
      }
      if (Date.now() - Number(clientOperationId.slice(0, 13)) > 24 * HOUR) {
        return { ok: false, refusal: { code: 'agent_session_operation_expired' } }
      }
      if (!receipts.has(clientOperationId)) {
        receipts.set(clientOperationId, { sessionId, callerKey: caller.callerKey })
        sent.push({ sessionId, text: message.body.blocks[0].text })
      }
      if (failAfter.has(sessionId)) {
        throw new Error('The link to the chat broke.')
      }
      return {
        ok: true,
        value: { clientMessageId: clientOperationId, submission: { dispatchState: 'accepted' } }
      }
    }
  } as never)
  note(LEAD, LEAD_ADDRESS)
  note('w1', 'acme-api/one')
  note('w2', 'acme-api/two')
  db.chats.setRole({ sessionId: LEAD, role: 'lead', at: START })
  await startOrca()
  await settle()
})

afterEach(async () => {
  await settle()
  setStructuredAgentSessionHost(null)
  vi.useRealTimers()
  vi.restoreAllMocks()
  db.close()
  await rm(dir, { recursive: true, force: true })
})

/** Returns once a held message is in the file, so an empty file later means it left the queue. */
async function report(sessionId: string, text: string): Promise<void> {
  await threads.send({ sessionId }, { address: LEAD, text, onClosed: 'refuse' })
  await eventually(onDisk, (held) =>
    held.some((item) => item.prompts.some((prompt) => prompt.includes(text)))
  )
}

it('a queued message to a chat whose folder is gone goes back to its sender once', async () => {
  await report('w1', 'DONE · one')
  await report('w2', 'DONE · two')
  await report('w1', 'DONE · three')
  const beforeCrash = await expectOnDisk(3)
  gone.add(LEAD)
  await advance(10_000)
  await expectOnDisk(0)

  expect(textsTo(LEAD)).toEqual([])
  expect(textsTo('w1')).toHaveLength(1)
  expect(textsTo('w1')[0]).toMatch(/not delivered/i)
  expect(textsTo('w1')[0]).toContain(LEAD_ADDRESS)
  expect(textsTo('w1')[0]).toContain('DONE · one')
  expect(textsTo('w1')[0]).toContain('DONE · three')
  expect(textsTo('w1')[0]).not.toContain('DONE · two')
  expect(textsTo('w2')).toHaveLength(1)
  expect(textsTo('w2')[0]).toContain('DONE · two')
  expect(notDelivered().map((row) => row.status)).toEqual(['dropped', 'dropped', 'dropped'])
  await expectOnDisk(0)

  // Orca+ died after handing them back and before the file was saved: the restart repeats nothing.
  await writeFile(join(dir, HQ_LEAD_BATCH_FILE), JSON.stringify(beforeCrash))
  await startOrca()
  await advance(HOUR)
  await expectOnDisk(0)
  expect(sent).toHaveLength(2)
  expect(notDelivered()).toHaveLength(3)
  await expectOnDisk(0)
})

it('a message whose sender is closed, gone too or unknown stays in the journal as not delivered', async () => {
  await report('w1', 'DONE · one')
  await report('w2', 'DONE · two')
  const held = await expectOnDisk(2)
  gone.add(LEAD).add('w2')
  tabs.delete('w1')
  // Held by an older Orca+: no senders in the file, and one count that does not match.
  const old = { address: LEAD_ADDRESS, sessionId: LEAD, since: START - 1, dueAt: START, tries: 0 }
  await writeFile(
    join(dir, HQ_LEAD_BATCH_FILE),
    JSON.stringify([
      ...held,
      { ...old, prompts: ['old one'] },
      { ...old, since: START - 2, prompts: ['old two', 'old three'], senders: ['w1'] }
    ])
  )
  await startOrca()
  await advance(HOUR)
  await expectOnDisk(0)
  expect(sent).toEqual([])
  const rows = notDelivered()
  expect(rows.map((row) => row.status)).toEqual(rows.map(() => 'dropped'))
  const bodies = rows.map((row) => row.body ?? '').join('\n')
  for (const text of ['DONE · one', 'DONE · two', 'old one', 'old two', 'old three']) {
    expect(bodies).toContain(text)
  }
  await expectOnDisk(0)
})

it('a folder that is only out of reach keeps the message in the queue', async () => {
  await report('w1', 'DONE · one')
  await expectOnDisk(1)
  // The drive is unplugged: Orca still lists the worktree, and the chat's tab is open.
  unplugged.add(LEAD)
  await advance(10_000)
  await expectTried(1)
  expect(sent).toEqual([])
  unplugged.clear()
  await advance(HQ_LEAD_BATCH_WINDOW_MS)
  await expectOnDisk(0)
  expect(textsTo(LEAD)).toHaveLength(1)
  expect(textsTo('w1')).toEqual([])
  expect(notDelivered()).toEqual([])
})

it('a sender that cannot take a turn just now gets its message back later, the others at once', async () => {
  await report('w1', 'DONE · one')
  await report('w2', 'DONE · two')
  gone.add(LEAD)
  refusing.add('w1')
  await advance(10_000)
  // The file already says «tried» while the notices are on their way.
  await eventually(onDisk, (held) => held[0]?.senders?.join() === 'w1')
  expect(textsTo('w2')).toHaveLength(1)
  refusing.clear()
  await advance(HQ_LEAD_BATCH_WINDOW_MS)
  await expectOnDisk(0)
  expect(textsTo('w1')).toHaveLength(1)
  expect(textsTo('w2')).toHaveLength(1)
  expect(notDelivered()).toHaveLength(2)
})

it('a message already given back goes neither to a later successor nor to the owner', async () => {
  await report('w2', `DONE · two ${'x'.repeat(5_000)}`)
  await report('w1', 'DONE · one')
  gone.add(LEAD)
  refusing.add('w1')
  await advance(10_000)
  await expectTried(1)
  note('lead-2', LEAD_ADDRESS, LEAD)
  tabs.add('lead-2')
  await advance(HQ_LEAD_BATCH_WINDOW_MS)
  await expectOnDisk(0)
  expect(textsTo('lead-2')).toHaveLength(1)
  expect(textsTo('lead-2')[0]).toContain('DONE · one')
  expect(textsTo('lead-2')[0]).not.toContain('DONE · two')
})

it('a sender that never takes its message back leaves it in the journal, not on an owner card', async () => {
  await report('w2', `DONE · two ${'x'.repeat(5_000)}`)
  await report('w1', 'DONE · one')
  gone.add(LEAD)
  refusing.add('w1')
  await advance(10_000)
  for (let tries = 1; tries < HQ_LEAD_BATCH_MAX_TRIES * 2; tries += 1) {
    await expectTried(tries)
    await advance(HQ_LEAD_BATCH_WINDOW_MS)
  }
  await expectOnDisk(0)
  expect(textsTo('w1')).toEqual([])
  expect(notDelivered().filter((row) => row.body?.includes('DONE · one'))).toHaveLength(1)
  expect(cards()).toEqual([])
})

it('the journal keeps the whole text of a long message nobody could be given back', async () => {
  const text = `DONE · start ${'x'.repeat(6_000)} the end`
  await report('w1', text)
  gone.add(LEAD)
  tabs.delete('w1')
  await advance(10_000)
  await expectOnDisk(0)
  const bodies = notDelivered().map((row) => row.body ?? '')
  expect(bodies.some((body) => body.includes('DONE · start'))).toBe(true)
  expect(bodies.some((body) => body.includes('the end'))).toBe(true)
})

it('a chat that continues the gone one takes its queue; nothing goes back', async () => {
  await report('w1', 'DONE · one')
  note('lead-2', LEAD_ADDRESS, LEAD)
  tabs.add('lead-2')
  gone.add(LEAD)
  await advance(10_000)
  await expectOnDisk(0)
  expect(textsTo('lead-2')).toHaveLength(1)
  expect(textsTo('w1')).toEqual([])
  expect(notDelivered()).toEqual([])
})

it('a message sent once the folder is gone is refused, and what was held before goes back', async () => {
  await report('w1', 'DONE · one')
  gone.add(LEAD)
  for (const text of ['DONE · two', 'BLOCKED · three']) {
    const error = await report('w2', text).catch((reason: unknown) => reason)
    expect(isHqNotDelivered(error)).toBe(true)
  }
  await advance(10_000)
  await expectOnDisk(0)
  expect(textsTo('w1')).toHaveLength(1)
  expect(textsTo('w2')).toEqual([])
  expect(textsTo(LEAD)).toEqual([])
})

it('a queue that could not be handed back is kept, and its sender still hears once', async () => {
  await report('w1', 'DONE · one')
  gone.add(LEAD)
  failWrites = true
  await advance(10_000)
  await expectTried(1)
  failWrites = false
  await advance(HQ_LEAD_BATCH_WINDOW_MS)
  await expectOnDisk(0)
  expect(textsTo('w1')).toHaveLength(1)
  expect(notDelivered()).toHaveLength(1)
  await expectOnDisk(0)
})

const cards = () => db.listJournal({ status: 'open', source: 'lead-batch' })

/** Every try the queue makes, and the notices after them. */
async function throughAllTries(): Promise<void> {
  await advance(10_000)
  for (let window = 1; window < HQ_LEAD_BATCH_MAX_TRIES; window += 1) {
    await expectTried(window)
    await advance(HQ_LEAD_BATCH_WINDOW_MS)
  }
}

it('a closed Lead nobody continues: each open sender gets its own back once, the owner no card', async () => {
  await report('w1', 'DONE · one')
  await report('w2', 'DONE · two')
  tabs.delete(LEAD)
  tabs.delete('w2')
  await throughAllTries()
  await expectOnDisk(0)
  await advance(HOUR)
  expect(textsTo('w1')).toHaveLength(1)
  expect(textsTo('w1')[0]).toContain('DONE · one')
  expect(textsTo('w1')[0]).toContain('closed')
  expect(textsTo('w1')[0]).not.toContain('folder')
  expect(sent).toHaveLength(1)
  expect(notDelivered().map((row) => [row.status, row.needs])).toEqual([
    ['dropped', 'nobody'],
    ['dropped', 'nobody']
  ])
  expect(notDelivered().some((row) => row.body?.includes('DONE · two'))).toBe(true)
  expect(cards()).toEqual([])
})

it('a sender that handed its work on: the notice goes to the open chat that has it', async () => {
  await report('w1', 'DONE · one')
  note('w1-next', 'acme-api/one', 'w1')
  tabs.add('w1-next')
  tabs.delete(LEAD)
  await throughAllTries()
  await expectOnDisk(0)
  expect(sent.map((item) => item.sessionId)).toEqual(['w1-next'])
})

it('a Lead that handed off to a chat in another folder: that chat gets the queue in its first turn', async () => {
  await report('w1', 'DONE · one')
  // As the handoff writes it: until the new chat's first report its row still names the old folder.
  tabs.add('lead-2')
  expect(threads.handoff(LEAD, 'lead-2')).toBe(true)
  tabs.delete(LEAD)
  await advance(10_000)
  await expectOnDisk(0)
  expect(sent.map((item) => item.sessionId)).toEqual(['lead-2'])
})

it('a recorded handover to a chat with no row yet is followed', async () => {
  await report('w1', 'DONE · one')
  tabs.add('lead-2')
  db.chats.recordHandover({
    fromLead: LEAD_ADDRESS,
    toLead: 'chat/lead-beta',
    toSessionId: 'lead-2',
    at: Date.now()
  })
  tabs.delete(LEAD)
  await advance(10_000)
  await expectOnDisk(0)
  expect(sent.map((item) => item.sessionId)).toEqual(['lead-2'])
})

it('a recorded handover to a chat in another room is followed', async () => {
  await report('w2', 'DONE · two')
  tabs.add('lead-2')
  db.noteSessions([
    {
      ...db.getSession(LEAD)!,
      sessionId: 'lead-2',
      address: null,
      workspace: 'beta',
      at: Date.now()
    }
  ])
  handOverTo('chat/lead-beta', 'lead-2')
  tabs.delete(LEAD)
  await advance(10_000)
  await expectOnDisk(0)
  expect(sent.map((item) => item.sessionId)).toEqual(['lead-2'])
})

it('a chat that handed off and went on by itself, its heir closed, gets held and direct messages', async () => {
  await report('w1', 'DONE · one')
  note('lead-2', LEAD_ADDRESS, LEAD)
  await advance(10_000)
  await expectOnDisk(0)
  await threads.send({ sessionId: 'w1' }, { address: LEAD, text: 'BLOCKED · by id' })
  await threads.send({ sessionId: 'w1' }, { address: LEAD_ADDRESS, text: 'BLOCKED · by thread' })
  expect(sent.map((item) => item.sessionId)).toEqual([LEAD, LEAD, LEAD])
})

it('an open Lead that refuses while it works keeps its queue until the turn ends', async () => {
  await report('w1', 'DONE · one')
  refusing.add(LEAD)
  working.add(LEAD)
  for (let window = 0; window < HQ_LEAD_BATCH_MAX_TRIES * 3; window += 1) {
    await advance(HQ_LEAD_BATCH_WINDOW_MS)
    await new Promise((resolve) => realSetTimeout(resolve, 20))
  }
  expect(sent).toEqual([])
  await expectOnDisk(1)
  refusing.clear()
  working.clear()
  await advance(HQ_LEAD_BATCH_WINDOW_MS)
  await expectOnDisk(0)
  expect(sent.map((item) => item.sessionId)).toEqual([LEAD])
})

it('a send that failed after the Lead took it is neither repeated nor given back', async () => {
  await report('w1', 'DONE · one')
  failAfter.add(LEAD)
  await advance(10_000)
  await expectOnDisk(0)
  await advance(HOUR)
  expect(sent.map((item) => item.sessionId)).toEqual([LEAD])
  expect(notDelivered()).toEqual([])
})

it('an unreadable receipt sends nothing anywhere and asks the owner', async () => {
  await report('w1', 'DONE · one')
  failAfter.add(LEAD)
  receiptsUnreadable = true
  tabs.add('lead-2')
  for (let i = 0; i < 40; i += 1) {
    await advance(30_000)
  }
  await expectOnDisk(0)
  expect(sent).toEqual([])
  expect(cards()).toHaveLength(1)
  expect(cards()[0].body).toContain('DONE · one')
})

it('a queue a day old still goes back to its sender', async () => {
  await report('w1', 'DONE · one')
  const held = await expectOnDisk(1)
  const DAY = 24 * HOUR
  await writeFile(
    join(dir, HQ_LEAD_BATCH_FILE),
    JSON.stringify(held.map((item) => ({ ...item, since: item.since - 2 * DAY })))
  )
  tabs.delete(LEAD)
  await startOrca()
  await advance(HOUR)
  await expectOnDisk(0)
  expect(textsTo('w1')).toHaveLength(1)
  expect(cards()).toEqual([])
})

it('a restart halfway through a return keeps it a return, though a successor is there by then', async () => {
  await report('w1', 'DONE · one')
  tabs.delete(LEAD)
  failWrites = true
  await throughAllTries()
  await eventually(onDisk, (held) => held[0]?.returning === 'not-taken' && sent.length === 1)
  note('lead-2', LEAD_ADDRESS, LEAD)
  tabs.add('lead-2')
  failWrites = false
  await startOrca()
  await advance(HOUR)
  await expectOnDisk(0)
  expect(sent.map((item) => item.sessionId)).toEqual(['w1'])
  expect(notDelivered()).toHaveLength(1)
})

it('a return that failed after the sender took it is settled: no Lead gets the message later', async () => {
  await report('w1', 'DONE · one')
  tabs.delete(LEAD)
  failAfter.add('w1')
  await throughAllTries()
  await expectOnDisk(0)
  tabs.add(LEAD)
  await advance(HOUR)
  expect(sent.map((item) => item.sessionId)).toEqual(['w1'])
  expect(notDelivered()).toHaveLength(1)
})

const handOverTo = (toLead: string, toSessionId: string) =>
  db.chats.recordHandover({ fromLead: LEAD_ADDRESS, toLead, toSessionId, at: Date.now() })

it("the owner's answer to a closed Lead's question never goes to the Lead after it", async () => {
  db.recordJournal([
    {
      workspace: 'acme',
      kind: 'chat.report',
      at: Date.now(),
      project: 'chat',
      address: LEAD_ADDRESS,
      sessionId: LEAD,
      personId: null,
      title: 'Which plan?',
      body: null,
      needs: 'owner:reply',
      status: 'open',
      replyTo: null,
      refKind: 'session',
      refId: LEAD,
      source: 'report',
      dedupeKey: 'question-1'
    }
  ])
  const [question] = db.listJournal({ address: LEAD_ADDRESS })
  tabs.add('lead-2')
  handOverTo('chat/lead-beta', 'lead-2')
  tabs.delete(LEAD)
  const answer = { address: LEAD, text: 'The first', replyTo: question.id }
  await threads.send({ sessionId: null }, answer)
  expect(sent.map((item) => item.sessionId)).toEqual([LEAD])
})

it('a chat that only reuses the next Lead’s address gets nothing held for the old one', async () => {
  await report('w1', 'DONE · one')
  note('lead-2', 'chat/lead-beta')
  handOverTo('chat/lead-beta', 'lead-2')
  note('stranger', 'chat/lead-beta')
  tabs.add('stranger')
  tabs.delete(LEAD)
  await throughAllTries()
  await expectOnDisk(0)
  expect(sent.map((item) => item.sessionId)).toEqual(['w1'])
})

it('messages a sender refuses to take back never join the queue of a stranger on that address', async () => {
  await report('w1', 'DONE · one')
  tabs.delete(LEAD)
  refusing.add('w1')
  await advance(10_000)
  await expectTried(1)
  await advance(HQ_LEAD_BATCH_WINDOW_MS)
  await expectTried(2)
  // The return waits on the disk of the sender's chat; meanwhile another Lead opens on the address.
  let free: () => void = () => {}
  holdSend = new Promise((resolve) => (free = resolve))
  await advance(HQ_LEAD_BATCH_WINDOW_MS)
  await eventually(onDisk, (held) => held[0]?.returning === 'not-taken')
  note('stranger', LEAD_ADDRESS)
  db.chats.setRole({ sessionId: 'stranger', role: 'lead', at: Date.now() })
  tabs.add('stranger')
  const two = threads.send({ sessionId: 'w2' }, { address: 'stranger', text: 'DONE · two' })
  await settle()
  free()
  await two
  await advance(HOUR)
  expect(textsTo('stranger').join()).toContain('DONE · two')
  expect(textsTo('stranger').join()).not.toContain('DONE · one')
})

it('no sender is told while the queue cannot save that its messages go back', async () => {
  await report('w1', 'DONE · one')
  tabs.delete(LEAD)
  await advance(10_000)
  await expectTried(1)
  await advance(HQ_LEAD_BATCH_WINDOW_MS)
  await expectTried(2)
  const blocked = join(dir, `${HQ_LEAD_BATCH_FILE}.tmp`)
  await mkdir(blocked)
  await advance(HQ_LEAD_BATCH_WINDOW_MS)
  await new Promise((resolve) => realSetTimeout(resolve, 50))
  expect(sent).toEqual([])
  await rm(blocked, { recursive: true })
  await advance(HQ_LEAD_BATCH_WINDOW_MS)
  await expectOnDisk(0)
  expect(sent.map((item) => item.sessionId)).toEqual(['w1'])
})

it('the owner can read the whole of a long message whose receipt is unreadable', async () => {
  await report('w1', `DONE · start ${'x'.repeat(9_000)} the end`)
  receiptsUnreadable = true
  for (let i = 0; i < 40; i += 1) {
    await advance(30_000)
  }
  await expectOnDisk(0)
  expect(cards()).toHaveLength(1)
  const rows = db.listJournal({ address: LEAD_ADDRESS, source: 'lead-batch' })
  expect(rows.some((row) => row.body?.includes('the end'))).toBe(true)
  expect(
    rows.map((row) => row.body?.match(/x/g)?.length ?? 0).reduce((a, b) => a + b)
  ).toBeGreaterThan(9_000)
})

async function throughHours(hours: number): Promise<void> {
  for (let i = 0; i < hours; i += 1) {
    await advance(HOUR)
    await new Promise((resolve) => realSetTimeout(resolve, 5))
  }
}

it('nothing goes to a Lead, a sender or the journal while the HQ+ journal is off', async () => {
  await report('w1', 'DONE · one')
  tabs.delete(LEAD)
  journalOn = false
  await throughHours(27)
  expect(sent).toEqual([])
  expect((await expectOnDisk(1))[0].tries).toBe(0)
  journalOn = true
  failWrites = true
  await throughHours(2)
  await eventually(onDisk, (held) => held[0]?.returning === 'not-taken' && sent.length === 1)
  journalOn = false
  failWrites = false
  // The last write of the queue file is real disk time.
  await new Promise((resolve) => realSetTimeout(resolve, 100))
  const { tries } = (await expectOnDisk(1))[0]
  await startOrca()
  await throughHours(3)
  expect(notDelivered()).toEqual([])
  expect((await expectOnDisk(1))[0].tries).toBe(tries)
  journalOn = true
  await advance(HOUR)
  await expectOnDisk(0)
  expect(sent.map((item) => item.sessionId)).toEqual(['w1'])
  expect(notDelivered()).toHaveLength(1)
})
