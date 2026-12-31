import { afterEach, beforeEach, expect, it } from 'vitest'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { createHqThreads, type HqThreads } from '../../hq-journal/hq-journal-threads'
import { isHqNotDelivered } from '../../hq-journal/hq-journal-send'
import { PulseDb } from '../pulse/pulse-db'
import { deliverToNativeChat, hqChatSendDelivery } from './deliver-waiting-reply'
import { provideNativeChatTabReveal } from './native-chat-tab-reveal'

const CHAT = 'claude_api'
const WORKTREE = 'r-api::/w/api'

let db: PulseDb
let threads: HqThreads
let gone: boolean
let running: boolean
let fence: number
let sends: number
let reopened: string[]
let shown: string[]
let submission: object

beforeEach(() => {
  db = new PulseDb(':memory:')
  gone = true
  running = false
  fence = 5
  sends = 0
  reopened = []
  shown = []
  submission = { dispatchState: 'accepted' }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: serves every host read a chat send makes.
  setStructuredAgentSessionHost({
    deps: {
      store: {
        getRecord: (sessionId: string) => ({
          sessionId,
          location: { workspaceId: WORKTREE, executionHostId: 'local' },
          lease: { runtimeFence: fence }
        }),
        readCommandReceipt: async () => ({ verdict: 'absent' })
      },
      isWorkspaceGone: (workspaceId: string) => gone && workspaceId === WORKTREE
    },
    reads: { agentRunning: () => running },
    send: async () => {
      sends += 1
      return { ok: true, value: { clientMessageId: 'm1', submission } }
    }
  } as never)
  provideNativeChatTabReveal({
    tabShown: () => false,
    reveal: async (sessionId) => {
      shown.push(sessionId)
      return { sessionId, workspaceId: WORKTREE, agent: 'claude' }
    },
    publish: async () => {}
  })
  db.noteSessions([
    {
      sessionId: CHAT,
      address: 'acme-api/limits',
      agent: null,
      worktreeId: WORKTREE,
      workspace: 'acme',
      project: 'acme-api',
      state: 'done',
      contextPct: null,
      parentSessionId: null,
      taskRef: null,
      at: 1
    }
  ])
  threads = createHqThreads({
    enabled: () => true,
    scope: async () => ({ kind: 'overview', sessionId: null, worktreeId: null }),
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
    sessionName: () => null,
    sessionWorkspace: () => WORKTREE,
    deliver: hqChatSendDelivery,
    reopen: (sessionId) => {
      reopened.push(sessionId)
      return true
    },
    wait: async () => {},
    now: () => 2
  })
})

afterEach(() => {
  setStructuredAgentSessionHost(null)
  provideNativeChatTabReveal(null)
  db.close()
})

const send = (operationId?: string) =>
  threads.send(
    { sessionId: null },
    {
      address: CHAT,
      text: 'Go on.',
      onClosed: 'revive',
      ...(operationId ? { exact: true as const, operationId } : {})
    }
  )

async function expectNotDelivered(operationId?: string): Promise<void> {
  const error = await send(operationId).then(
    () => null,
    (reason: unknown) => reason
  )
  expect(isHqNotDelivered(error)).toBe(true)
  expect(String(error)).toMatch(/folder .*no longer exists.*Not delivered/)
  expect(db.listJournal({ sessionId: CHAT })).toEqual([])
  expect({ reopened, shown }).toEqual({ reopened: [], shown: [] })
}

it('a message to a chat whose folder is gone is not reported delivered', async () => {
  await expectNotDelivered()
  expect(sends).toBe(0)

  // A closed chat holds no lease: it must not be reopened either.
  fence = 0
  await expectNotDelivered()
  await expectNotDelivered('1800000000000-0123456789abcdef0123456789abcdef')

  // The folder went while the chat was starting: the host took the message, the start failed.
  fence = 5
  gone = false
  submission = { dispatchState: 'rejected', rejection: { kind: 'launchFolderMissing' } }
  await expectNotDelivered()
})

it('a notice to a chat whose folder is gone is not counted as taken and opens no tab', async () => {
  await expect(deliverToNativeChat(CHAT, 'Orca+ restarted.')).resolves.toBe(false)
  expect({ sends, shown }).toEqual({ sends: 0, shown: [] })
})

it('a chat whose folder is there, or whose agent still runs, takes the message as before', async () => {
  gone = false
  await expect(send()).resolves.toMatchObject({ sessionId: CHAT, entry: { status: 'done' } })
  gone = true
  running = true
  await expect(send()).resolves.toMatchObject({ sessionId: CHAT })
  expect(sends).toBe(2)
})
