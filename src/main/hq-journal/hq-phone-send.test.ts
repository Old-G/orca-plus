import { afterEach, expect, it, vi } from 'vitest'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { HOST_TEST_SESSION as CHAT } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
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
import { HQ_PHONE_UNSENT_SOURCE } from './hq-phone-send'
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

async function setUp(over: Partial<HqThreadsDeps> = {}) {
  rig = await createQueuedMessageTestRig()
  setStructuredAgentSessionHost(rig.host)
  db = new PulseDb(':memory:')
  paired = true
  timers = []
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
      caller.sessionId
        ? {
            kind: 'room',
            room: 'acme',
            project: 'acme-api',
            sessionId: caller.sessionId,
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
      setRole: (input) => db.chats.setRole(input)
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
      wait: () => new Promise((resolve) => setTimeout(resolve, 5))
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
  await vi.waitFor(() =>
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
  expect(heard()).not.toContain(PHONE.text)
})

it('the same words from the Mac go, and do not carry the unpaired phone’s', async () => {
  const threads = await setUp()
  const running = await rig!.workingSend()
  await threads.send({}, phone)
  await threads.send({}, PHONE)
  paired = false
  await rig!.settleAccepted(running, 'running')
  await vi.waitFor(() => expect(unsent()).toHaveLength(1))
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

it('a worker’s report that went to the Lead with a phone’s message still arrives', async () => {
  const threads = await setUp()
  db.chats.setRole({ sessionId: CHAT, role: 'lead', at: 1 })
  const running = await rig!.workingSend()
  const report = await threads.send(
    { sessionId: 'claude_worker' },
    { address: CHAT, text: 'DONE: payouts report' }
  )
  expect(report.heldUntil).toBeDefined()
  await threads.send({}, phone)
  expect(timers).toHaveLength(0)
  paired = false
  await rig!.settleAccepted(running, 'running')
  await vi.waitFor(() => expect(timers).toHaveLength(1))
  timers[0]()
  await eventually(() => expect(heard()).toContain('DONE: payouts report'))
  expect(heard()).not.toContain(PHONE.text)
})
