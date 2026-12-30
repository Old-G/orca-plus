import { afterEach, expect, it, vi } from 'vitest'
import { HQ_PHONE_UNSENT_SOURCE } from '#shared/hq-journal'
import type { AgentJournalTypedBy } from '#shared/agent-session/journal/agent-journal-typed-by'
import { textOfBlocks } from '../native-chat/auto-effort/launch-briefs'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  HOST_TEST_SESSION as CHAT,
  hostTestOperationId
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  QUEUED_RIG_CALLER,
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  hqChatSendDelivery,
  hqPhoneSendDelivery
} from '../orca-plus/waiting-replies/deliver-waiting-reply'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import { createHqThreads, type HqThreadsDeps } from './hq-journal-threads'
import { createHqLeadBatch, type HqLeadBatch } from './hq-lead-batch'
import { ownerTextInChat } from './register-hq-owner-words'

// Custom build (hq-phone-press): a chat takes a phone's message minutes after the press; one from a phone
// unpaired by then must not reach its agent, and nobody's words may be lost with it.

const NEW_CHAT = 'claude_new'
const PHONE = { address: CHAT, text: 'Ship it from the phone' }

let rig: QueuedMessageTestRig | undefined
let db: PulseDb
let paired: boolean
let batch: HqLeadBatch
let timers: (() => void)[]
/** The next looks at where a phone's message stands. */
let looks: (() => void)[]

async function setUp(over: Partial<HqThreadsDeps> = {}) {
  rig = await createQueuedMessageTestRig()
  setStructuredAgentSessionHost(rig.host)
  db = new PulseDb(':memory:')
  paired = true
  timers = []
  looks = []
  batch = createHqLeadBatch({
    busy: () => false,
    flush: async (_held, prompt) => hqChatSendDelivery(CHAT, prompt),
    giveUp: () => {},
    load: async () => [],
    save: async () => {},
    now: Date.now,
    schedule: (run) => {
      timers.push(run)
      return () => void timers.splice(timers.indexOf(run), 1)
    },
    log: () => {}
  })
  await batch.start()
  db.noteSessions([
    {
      sessionId: CHAT,
      address: 'acme-api/payouts',
      agent: 'claude',
      worktreeId: 'r-api::/w/api',
      workspace: 'acme',
      project: 'acme-api',
      state: 'working',
      contextPct: null,
      parentSessionId: null,
      taskRef: null,
      at: 1
    }
  ])
  return createHqThreads({
    enabled: () => true,
    scope: async (caller) =>
      caller.sessionId || caller.cwd
        ? {
            kind: 'room',
            room: 'acme',
            project: 'acme-api',
            sessionId: caller.sessionId ?? null,
            worktreeId: null
          }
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
      roleOf: (id) => db.chats.roleOf(id),
      setRole: (input) => db.chats.setRole(input),
      deliverySession: (id) => db.chats.deliverySession(id)
    },
    sessionName: () => null,
    sessionWorkspace: () => 'r-api::/w/api',
    deliver: hqChatSendDelivery,
    reopen: () => false,
    wait: async () => {},
    now: Date.now,
    leadBatch: batch,
    phoneSend: {
      ...ownerTextInChat,
      deliver: hqPhoneSendDelivery,
      wait: () => new Promise((resolve) => void looks.push(resolve))
    },
    ...over
  })
}

afterEach(async () => {
  paired = false
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  rig = undefined
  db.close()
})

const phone = { ...PHONE, phonePaired: () => paired }
const heard = (): string => JSON.stringify(rig!.dispatch.mock.calls)
const unsent = () => db.listJournal({ source: HQ_PHONE_UNSENT_SOURCE })
const lookUntil = (seen: () => void) =>
  vi.waitFor(() => {
    looks.splice(0).forEach((look) => look())
    seen()
  })

it.each([false, true])('a busy chat queued it, the phone still paired: %s', async (still) => {
  const threads = await setUp()
  const running = await rig!.workingSend()
  await threads.send({}, phone)
  expect(await rig!.drafts()).toMatchObject([{ state: 'waiting' }])
  paired = still
  await rig!.settleAccepted(running, 'running')
  await eventually(async () => expect(await rig!.drafts()).toEqual([]))
  if (still) {
    await eventually(() => expect(heard()).toContain(PHONE.text))
    expect(unsent()).toEqual([])
    return
  }
  expect(heard()).not.toContain(PHONE.text)
  await lookUntil(() =>
    expect(unsent()).toMatchObject([
      {
        title: `Not sent, the phone was unpaired: ${PHONE.text}`,
        body: PHONE.text,
        needs: 'owner:reply',
        status: 'open',
        sessionId: CHAT
      }
    ])
  )
})

it('a chat still busy gives the message back at the next look', async () => {
  const threads = await setUp()
  await rig!.workingSend()
  await threads.send({}, phone)
  paired = false
  await lookUntil(() => expect(unsent()).toHaveLength(1))
  expect(await rig!.drafts()).toEqual([])
})

it('the chat’s next reports close its older report, never the card with words that did not go', async () => {
  const threads = await setUp()
  await rig!.workingSend()
  await threads.send({}, phone)
  paired = false
  await lookUntil(() => expect(unsent()).toHaveLength(1))
  await threads.report({ sessionId: CHAT }, { done: 'First turn' })
  await threads.report({ sessionId: CHAT }, { done: 'Second turn', ask: 'Ship it?' })
  await threads.report({ sessionId: CHAT }, { done: 'Third turn' })
  expect(unsent()).toMatchObject([{ status: 'open', body: PHONE.text }])
  const open = db.listJournal({ sessionId: CHAT, kind: 'chat.report', status: 'open' })
  expect(open.filter((row) => row.source !== HQ_PHONE_UNSENT_SOURCE)).toEqual([])
  const [card] = unsent()
  await threads.send({}, { ...PHONE, replyTo: card.id })
  expect(unsent()).toMatchObject([{ status: 'done' }])
})

it('nobody reading a thread finds the card or the words taken back; the journal keeps both', async () => {
  const threads = await setUp()
  await rig!.workingSend()
  await threads.send({}, { ...PHONE, text: 'From the Mac' })
  await threads.send({}, phone)
  paired = false
  await lookUntil(() => expect(unsent()).toHaveLength(1))
  await threads.report({ sessionId: CHAT }, { done: 'First turn' })
  const read = async (sessionId?: string) =>
    JSON.stringify((await threads.thread({ sessionId }, 'acme-api/payouts')).entries)
  expect(await read(CHAT)).toContain('From the Mac')
  expect(await read(CHAT)).toContain('First turn')
  expect(await read(CHAT)).not.toContain(PHONE.text)
  threads.handoff(CHAT, NEW_CHAT)
  expect(await read(NEW_CHAT)).not.toContain(PHONE.text)
  // Why: a chat in the HQ repo, or a job there, reads with no room of its own.
  expect(await read()).not.toContain(PHONE.text)
  expect(JSON.stringify(db.listJournal({ kind: 'chat.message' }))).toContain(PHONE.text)
  expect(unsent()).toMatchObject([{ status: 'open' }, { status: 'done' }])
})

it('a chat that takes over takes the card along, and its reports leave it open too', async () => {
  const threads = await setUp()
  await rig!.workingSend()
  await threads.send({}, phone)
  paired = false
  await lookUntil(() => expect(unsent()).toHaveLength(1))
  threads.handoff(CHAT, NEW_CHAT)
  await threads.report({ sessionId: NEW_CHAT }, { done: 'Went on' })
  const open = db.listJournal({ needs: 'owner', status: 'open' })
  expect(open).toMatchObject([{ sessionId: NEW_CHAT, body: PHONE.text }])
})

it('the same words from the Mac go, and do not carry the unpaired phone’s', async () => {
  const threads = await setUp()
  const running = await rig!.workingSend()
  await threads.send({}, phone)
  await threads.send({}, PHONE)
  paired = false
  await rig!.settleAccepted(running, 'running')
  await lookUntil(() => expect(unsent()).toHaveLength(1))
  await eventually(() => expect(heard().split(PHONE.text)).toHaveLength(2))
})

it('unpaired while a closed chat was opening: refused, and the words stay with the owner', async () => {
  const threads = await setUp({
    deliver: async () => false,
    phoneSend: { ...ownerTextInChat, deliver: async () => false },
    reopen: () => true,
    wait: async () => {
      paired = false
    }
  })
  await expect(threads.send({}, phone)).rejects.toThrow(/no longer paired.*Nothing was sent/)
  await vi.waitFor(() => expect(unsent()).toMatchObject([{ body: PHONE.text }]))
})

it('a new chat opened for a cold one does not take an unpaired phone’s words', async () => {
  const took: boolean[] = []
  const threads = await setUp({
    coldHandoff: async ({ work, deliver }) => {
      paired = false
      took.push(await deliver!(CHAT, work))
      return took[0] ? NEW_CHAT : null
    }
  })
  await expect(threads.send({}, phone)).rejects.toThrow(/no longer paired/)
  expect(took).toEqual([false])
  expect(heard()).not.toContain(PHONE.text)
})

it('a worker’s held report does not go with a phone’s message, so taking that back leaves it alone', async () => {
  const threads = await setUp()
  db.chats.setRole({ sessionId: CHAT, role: 'lead', at: 1 })
  const running = await rig!.workingSend()
  const report = await threads.send(
    { sessionId: 'claude_worker' },
    { address: CHAT, text: 'DONE: payouts report' }
  )
  expect(report.heldUntil).toBeDefined()
  await threads.send({}, phone)
  const [{ messageId }] = await rig!.drafts()
  const queued = await rig!.journal().queuedMessages.get(messageId)
  expect(JSON.stringify(queued)).not.toContain('DONE: payouts report')
  expect(batch.undelivered()).toMatchObject([{ sessionId: CHAT }])
  paired = false
  await rig!.settleAccepted(running, 'running')
  await lookUntil(() => expect(unsent()).toHaveLength(1))
  timers[0]()
  await eventually(() => expect(heard()).toContain('DONE: payouts report'))
  expect(heard()).not.toContain(PHONE.text)
})

/** Saves an edit of the one queued message, as the Mac's window or a phone would. */
async function edit(
  by: AgentJournalTypedBy,
  change: { text?: string; images?: { type: 'image-ref'; path: string }[] }
) {
  const [{ messageId }] = await rig!.drafts()
  const card = (await rig!.journal().queuedMessages.get(messageId))!
  const fields = {
    messageId,
    expectedBodyFingerprint: card.fingerprint,
    text: textOfBlocks(card.body),
    ...change
  }
  const saved = await rig!.host.queued.queuedMessageUpdate(QUEUED_RIG_CALLER, {
    ...fields,
    typedBy: by,
    envelope: rig!.envelope(fields, 'agentSession.queuedMessageUpdate', hostTestOperationId())
  })
  return saved.ok ? saved.value.status : saved.refusal
}
const MAC = { by: 'host' } as const
const OTHER_PHONE = { by: 'device', deviceId: 'phone-2' } as const
const PICTURE = { type: 'image-ref', path: '/tmp/plan.png' } as const

it.each([
  ['a picture instead of the words', { text: '', images: [PICTURE] }, PICTURE.path],
  ['words added', { text: `${PHONE.text}, on Monday` }, 'on Monday'],
  ['taken before the next look', { text: `${PHONE.text}, on Monday` }, 'on Monday']
])('changed on the Mac, it is the Mac’s message and goes: %s', async (what, change, seen) => {
  const threads = await setUp()
  const running = await rig!.workingSend()
  await threads.send({}, phone)
  expect(await edit(MAC, change)).toBe('updated')
  paired = false
  if (what !== 'taken before the next look') {
    looks.splice(0).forEach((look) => look())
  }
  await rig!.settleAccepted(running, 'running')
  await eventually(() => expect(heard()).toContain(seen))
  expect(unsent()).toEqual([])
})

it('opened on the Mac and saved unchanged, it is still the phone’s', async () => {
  const threads = await setUp()
  await rig!.workingSend()
  await threads.send({}, phone)
  expect(await edit(MAC, {})).toBe('unchanged')
  paired = false
  await lookUntil(() => expect(unsent()).toMatchObject([{ body: PHONE.text }]))
  expect(await rig!.drafts()).toEqual([])
})

it.each([
  [{ text: 'Ship it on Monday' }, 'Ship it on Monday'],
  [{ text: '', images: [PICTURE] }, PHONE.text]
])(
  'changed on a phone, it is still taken back, with words on its card: %j',
  async (change, body) => {
    const threads = await setUp()
    await rig!.workingSend()
    await threads.send({}, phone)
    expect(await edit(OTHER_PHONE, change)).toBe('updated')
    paired = false
    await lookUntil(() => expect(unsent()).toMatchObject([{ body }]))
    expect(await rig!.drafts()).toEqual([])
  }
)

it('a long message comes back whole, on as many cards as it takes', async () => {
  const threads = await setUp()
  await rig!.workingSend()
  const text = `${'a'.repeat(5_000)}the end`
  await threads.send({}, { ...phone, text })
  paired = false
  await lookUntil(() => expect(unsent()).toHaveLength(2))
  const byPart = unsent().sort((a, b) => a.title.localeCompare(b.title))
  expect(byPart.map((card) => card.body).join('')).toBe(text)
})

it('a phone that names no HQ folder is not held with other chats’ messages', async () => {
  const threads = await setUp()
  db.chats.setRole({ sessionId: CHAT, role: 'lead', at: 1 })
  await rig!.workingSend()
  const sent = await threads.send({ cwd: '/elsewhere' }, phone)
  expect(sent.heldUntil).toBeUndefined()
  expect(await rig!.drafts()).toMatchObject([{ state: 'waiting' }])
})

const questions = () =>
  db
    .listJournal({ sessionId: CHAT, needs: 'owner', status: 'open' })
    .filter((row) => !unsentRow(row))
const unsentRow = (row: { source: string | null }) => row.source === HQ_PHONE_UNSENT_SOURCE

it('the phone’s answer closes the question; taken back unsent, the question is asked again', async () => {
  const threads = await setUp()
  const { entry } = await threads.report({ sessionId: CHAT }, { done: 'Built', ask: 'Ship it?' })
  await rig!.workingSend()
  const answer = { ...phone, replyTo: entry.id }
  await threads.send({}, answer)
  expect(questions()).toEqual([])
  await expect(threads.send({}, { ...answer, text: 'Again' })).rejects.toThrow('question')
  paired = false
  await lookUntil(() => expect(unsent()).toHaveLength(1))
  const { title, body, needs } = entry
  expect(questions()).toMatchObject([{ title, body, needs, replyTo: entry.id }])
  await threads.send({}, { ...PHONE, replyTo: questions()[0].id })
  expect(questions()).toEqual([])
})

it.each(['the chat took it', 'changed on the Mac', 'the chat reported again', 'handed off'])(
  'a question answered from a phone stays closed: %s',
  async (what) => {
    const threads = await setUp()
    const { entry } = await threads.report({ sessionId: CHAT }, { done: 'Built', ask: 'Ship it?' })
    const running = await rig!.workingSend()
    await threads.send({}, { ...phone, replyTo: entry.id })
    if (what === 'the chat took it') {
      await rig!.settleAccepted(running, 'running')
      await eventually(() => expect(heard()).toContain(PHONE.text))
    } else if (what === 'changed on the Mac') {
      expect(await edit(MAC, { text: `${PHONE.text}, on Monday` })).toBe('updated')
    } else if (what === 'handed off') {
      threads.handoff(CHAT, NEW_CHAT)
    } else {
      await threads.report({ sessionId: CHAT }, { done: 'Went on' })
    }
    paired = false
    const lost = what === 'handed off' || what === 'the chat reported again'
    await lookUntil(() => expect(unsent()).toHaveLength(lost ? 1 : 0))
    await new Promise((resolve) => setTimeout(resolve, 20))
    looks.splice(0).forEach((look) => look())
    expect(questions()).toEqual([])
    expect(db.getJournalEntry(entry.id)?.status).toBe('done')
  }
)
