import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import { hqChatSendDelivery } from '../orca-plus/waiting-replies/deliver-waiting-reply'
import { createHqThreads, type HqThreads } from './hq-journal-threads'
import { isHqNotDelivered } from './hq-journal-send'
import { HQ_LEAD_BATCH_FILE, HQ_LEAD_BATCH_WINDOW_MS, parseHqLeadHeld } from './hq-lead-batch'
import type { HqLeadHeld } from './hq-lead-batch'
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
  vi.clearAllTimers()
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
    deliverySession: (id: string) => db.chats.deliverySession(id)
  }
  const delivery = {
    pulse,
    sessionWorkspace: workspaceOf,
    deliver: hqChatSendDelivery,
    reopen: () => false,
    wait: async () => {},
    openTabs: () => tabs,
    enabled: () => true
  }
  const leadBatch = registerHqLeadBatch(dir, {
    ...delivery,
    successor: (id) => db.chats.supervisorSuccessor(id)
  })
  threads = createHqThreads({
    ...delivery,
    scope: async ({ sessionId }) => ({
      kind: 'room',
      room: 'acme',
      project: 'acme-api',
      sessionId: sessionId ?? null,
      worktreeId: null
    }),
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
    readStatusSummary: () => null,
    send: async (
      caller: { callerKey: string },
      message: {
        envelope: { sessionId: string; clientOperationId: string }
        body: { blocks: { text: string }[] }
        beforeRun?: () => void
        admitting?: () => void
      }
    ) => {
      message.beforeRun?.()
      message.admitting?.()
      const { sessionId, clientOperationId } = message.envelope
      if (refusing.has(sessionId)) {
        return { ok: false, refusal: { code: 'agent_session_busy' } }
      }
      if (!receipts.has(clientOperationId)) {
        receipts.set(clientOperationId, { sessionId, callerKey: caller.callerKey })
        sent.push({ sessionId, text: message.body.blocks[0].text })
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
  const [left] = await expectTried(1)
  expect(textsTo('w2')).toHaveLength(1)
  expect(left.senders).toEqual(['w1'])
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

it('a sender that never takes its message back leaves it on the owner card', async () => {
  await report('w2', `DONE · two ${'x'.repeat(5_000)}`)
  await report('w1', 'DONE · one')
  gone.add(LEAD)
  refusing.add('w1')
  await advance(10_000)
  await expectTried(1)
  await advance(HQ_LEAD_BATCH_WINDOW_MS)
  await expectTried(2)
  await advance(HQ_LEAD_BATCH_WINDOW_MS)
  await expectOnDisk(0)
  const cards = db.listJournal({ status: 'open', source: 'lead-batch' })
  expect(cards).toHaveLength(1)
  expect(cards[0].body).toContain('DONE · one')
  expect(cards[0].body).not.toContain('DONE · two')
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
