import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import type { AgentJournalSnapshot } from '#shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { PulseDb } from '../../orca-plus/pulse/pulse-db'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { AgentTurnStatusRow } from '../../runtime/agent-state-rules/agent-turn-idle-verdict'
import { automationRunOperationId } from '../launch/automation-run-operation'
import { createHeldRunNotices } from './automation-run-approval-hold'
import { attachAutomationRunWaiting } from './automation-run-waiting'
import type { AutomationRunCompletionObservation } from './run-completion-watcher'
import { observeAutomationChatRun } from './runtime-chat-run-observer'
import { createRuntimeAutomationRunTerminalObserver } from './runtime-terminal-run-observer'

// A run held on an Approve card waits for the owner; the 6-hour limit is for runs that went silent.
const START = Date.parse('2026-12-01T19:30:00Z')
const HOUR = 60 * 60 * 1000
const PANE = 'tab-1:pane-1'
const CHAT = 'chat-1'

type Kind = 'terminal' | 'chat'
let db: PulseDb

function runOf(kind: Kind): AutomationRun {
  return {
    id: 'run-1',
    automationId: 'auto-1',
    title: 'Nightly',
    scheduledFor: START,
    status: 'dispatched',
    trigger: 'scheduled',
    workspaceId: 'ws-1',
    sessionKind: kind,
    chatSessionId: kind === 'chat' ? CHAT : null,
    terminalSessionId: kind === 'chat' ? null : 'tab-1',
    terminalPaneKey: kind === 'chat' ? null : PANE,
    terminalPtyId: null,
    outputSnapshot: null,
    precheckResult: null,
    usage: null,
    error: null,
    startedAt: START,
    dispatchedAt: START,
    createdAt: START
  }
}

/** What the gate stores when it holds a call of this pane or chat. */
function holdCard(link: { paneKey?: string; agentSessionId?: string }): string {
  return db.addDraft({
    kind: 'message',
    target: null,
    title: 'Slack · send a message',
    body: 'Hello Ann',
    source: 'gate',
    sourceRef: null,
    fingerprint: null,
    call: {
      agent: 'claude',
      toolName: 'Bash',
      toolInput: {},
      toolUseId: null,
      sessionId: 'provider-session',
      cwd: null,
      paneKey: link.paneKey ?? null,
      agentSessionId: link.agentSessionId ?? null,
      service: 'Slack',
      operation: 'send a message',
      editField: null
    }
  }).record.id
}
const ownCard = (kind: Kind): string =>
  holdCard(kind === 'chat' ? { agentSessionId: CHAT } : { paneKey: PANE })
const approve = (id: string): void => void db.decideHeldDraft(id, 'approved', undefined, null)

const cards = {
  pulseListDrafts: (...args: Parameters<PulseDb['listDrafts']>) => db.listDrafts(...args),
  pulseListDraftsTouching: (...args: Parameters<PulseDb['listDraftsTouching']>) =>
    db.listDraftsTouching(...args)
}

type Watched = {
  settled?: AutomationRunCompletionObservation
  failed?: unknown
  at?: number
  /** The agent finishes its turn. */
  finish: () => void
  /** Orca+ quits: the watch is dropped, the run and its card stay. */
  quit: () => void
}

function chatSnapshot(
  messageId: string,
  done: boolean,
  turnStartedAt: number | null
): AgentJournalSnapshot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields the run read uses
  return {
    sessionId: CHAT,
    cursor: { epoch: 'e', sequence: 1 },
    submissions: [
      {
        clientMessageId: messageId,
        fence: 1,
        payloadFingerprint: '',
        dispatchState: 'accepted',
        providerItemId: null,
        reason: null
      }
    ],
    items:
      turnStartedAt === null
        ? []
        : [
            {
              itemId: 'turn-1',
              observedAt: turnStartedAt,
              body: {
                kind: 'turn',
                turnId: 'turn-1',
                state: done ? 'completed' : 'running',
                outcome: done ? 'success' : undefined,
                userItemId: agentJournalSubmissionKey(messageId)
              }
            }
          ]
  } as unknown as AgentJournalSnapshot
}

function watchChat(signal: AbortSignal, source: object, turnStartedAt: number | null = START) {
  const run = runOf('chat')
  const messageId = automationRunOperationId(run, 'run-message')
  let done = false
  let publish = (_hint: unknown): void => {}
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the host reads the observer calls
  setStructuredAgentSessionHost({
    reads: {
      automationRun: async () => {
        await new Promise((resolve) => setTimeout(resolve, 1_000))
        return chatSnapshot(messageId, done, turnStartedAt)
      },
      queuedSendAnswer: async () => null
    },
    journalReads: async () => ({ requestFailure: async () => ({ submissions: [], items: [] }) }),
    currentWork: async () => ({ working: () => !done, hasActionablePrompt: () => false }),
    subscribeTurnCompletions: () => () => {},
    observeConversationPublications: (_id: string, observer: { next: (hint: unknown) => void }) => {
      publish = (hint) => observer.next({ journal: null, source: 'local', ...Object(hint) })
      queueMicrotask(() => publish({ kind: 'snapshot' }))
      return () => {}
    }
  } as never)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the runtime calls the observer makes
  const runtime = {
    ...source,
    parts: {
      bots: { records: { list: () => [] } },
      host: {
        openAgentSessionRecordStore: async () => ({
          getConversation: () => ({ provider: 'claude' })
        }),
        requireStore: () => ({ listAutomations: () => [] })
      },
      chatHost: { ensureStructuredAgentSessionHost: async () => {} }
    }
  } as unknown as OrcaRuntimeService
  return {
    observation: observeAutomationChatRun(runtime, run, signal, true),
    finish: () => {
      done = true
      publish({ kind: 'reset', cursor: { epoch: 'e', sequence: 2 } })
    }
  }
}

function watchTerminal(signal: AbortSignal, source: object) {
  const rows: AgentTurnStatusRow[] = []
  const observer = createRuntimeAutomationRunTerminalObserver(
    {
      ...source,
      parts: {
        records: { getTerminalHandleForPaneKey: () => 'term-1' },
        window: { canOpenRunTerminals: () => true },
        queries: { readTerminal: async () => ({ tail: ['screen'] }) },
        input: {
          waitForTerminal: (_handle, options) =>
            rows.length > 0
              ? Promise.resolve({ satisfied: true })
              : new Promise((_resolve, reject) => {
                  const timer = setTimeout(() => reject(new Error('timeout')), 30_000)
                  options?.signal?.addEventListener('abort', () => {
                    clearTimeout(timer)
                    reject(new Error('request_aborted'))
                  })
                })
        }
      }
    },
    {
      getAgentStatusRowsForPane: () => rows,
      getAcceptedReply: () => undefined,
      subscribeStatusChanges: () => () => {},
      agentCommandsForRun: () => ['claude']
    }
  )
  return {
    observation: observer.observeCompletion('term-1', { signal, run: runOf('terminal') }),
    finish: () => void rows.push({ state: 'done', stateStartedAt: Date.now() })
  }
}

function watch(kind: Kind, source: object = cards, turnStartedAt?: number | null): Watched {
  const controller = new AbortController()
  const { observation, finish } = (kind === 'chat' ? watchChat : watchTerminal)(
    controller.signal,
    source,
    turnStartedAt
  )
  const seen: Watched = { finish, quit: () => controller.abort() }
  observation.then(
    (value) => {
      seen.settled = value
      seen.at = Date.now()
    },
    (error: unknown) => (seen.failed = error)
  )
  return seen
}

const until = async (hours: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(START + hours * HOUR - Date.now())
}

beforeEach(() => {
  vi.useFakeTimers({ now: START, toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  db = new PulseDb(':memory:')
})
afterEach(() => {
  vi.useRealTimers()
  setStructuredAgentSessionHost(null)
  db.close()
})

for (const kind of ['terminal', 'chat'] as const) {
  it(`${kind}: a run on a pending card outlives 6h and ends with its real result`, async () => {
    const seen = watch(kind)
    await until(0.1)
    const card = ownCard(kind)
    await until(14)
    expect(seen.settled).toBeUndefined()

    approve(card)
    await until(15)
    expect(seen.settled).toBeUndefined()
    seen.finish()
    await until(15.1)
    expect(seen.settled).toMatchObject({ status: 'completed', error: null })
  })

  it(`${kind}: an agent silent after the decision is given 6h more, not forever`, async () => {
    const seen = watch(kind)
    const card = ownCard(kind)
    await until(14)
    approve(card)
    await until(19.9)
    expect(seen.settled).toBeUndefined()
    await until(20.1)
    expect(seen.settled?.status).toBe('dispatch_failed')
  })

  it(`${kind}: without a card of its own still waiting, 6h ends the watch`, async () => {
    const decided = ownCard(kind)
    holdCard({ paneKey: 'tab-9:pane-9', agentSessionId: 'chat-9' })
    const seen = watch(kind)
    await until(1)
    approve(decided)
    await until(5.9)
    expect(seen.settled).toBeUndefined()
    await until(6.1)
    expect(seen.settled?.status).toBe('dispatch_failed')
  })

  it(`${kind}: cards that cannot be read leave the 6h limit as it was`, async () => {
    const broken = (): never => {
      throw new Error('database is closed')
    }
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const seen = watch(kind, { pulseListDrafts: broken, pulseListDraftsTouching: broken })
    await until(6.1)
    expect(seen.settled?.status).toBe('dispatch_failed')
  })

  it(`${kind}: a restart while the card waits, or right after the decision, keeps the run`, async () => {
    const first = watch(kind)
    const card = ownCard(kind)
    await until(10)
    first.quit()
    await until(10.1)
    expect(first.settled).toBeUndefined()

    const second = watch(kind)
    await until(14)
    expect(second.settled).toBeUndefined()
    approve(card)
    second.quit()
    await until(14.1)

    const third = watch(kind)
    await until(16)
    expect(third.settled).toBeUndefined()
    third.finish()
    await until(16.1)
    expect(third.settled?.status).toBe('completed')
  })

  it(`${kind}: the run says it waits for Approve until the card is decided`, async () => {
    const waitingOf = async (run: AutomationRun) =>
      (await attachAutomationRunWaiting(run, { approvals: cards, getChatHost: () => null })).waiting
    holdCard({ paneKey: 'tab-9:pane-9', agentSessionId: 'chat-9' })
    expect(await waitingOf(runOf(kind))).toBeUndefined()

    const card = ownCard(kind)
    expect(await waitingOf(runOf(kind))).toEqual({
      on: 'permission',
      since: START,
      what: 'Slack · send a message',
      approveCard: true
    })
    expect(await waitingOf({ ...runOf(kind), status: 'completed' })).toBeUndefined()
    approve(card)
    expect(await waitingOf(runOf(kind))).toBeUndefined()
  })
}

it('open run lists are told when a card starts and stops holding a live run, once each', () => {
  let runs = [runOf('chat')]
  const told: string[] = []
  const sync = createHeldRunNotices(
    () => runs,
    (automationId) => told.push(automationId)
  )
  holdCard({ agentSessionId: 'chat-9' })
  sync(db.listDrafts('pending'))
  expect(told).toEqual([])

  const card = ownCard('chat')
  sync(db.listDrafts('pending'))
  sync(db.listDrafts('pending'))
  expect(told).toEqual(['auto-1'])

  approve(card)
  sync(db.listDrafts('pending'))
  expect(told).toEqual(['auto-1', 'auto-1'])

  runs = [{ ...runOf('chat'), status: 'completed' }]
  ownCard('chat')
  sync(db.listDrafts('pending'))
  expect(told).toHaveLength(2)
})

it('of two cards, the later decision sets the limit, not the later card', async () => {
  const seen = watch('chat')
  const slow = ownCard('chat')
  await until(1)
  const quick = ownCard('chat')
  await until(7)
  approve(quick)
  await until(14)
  approve(slow)
  await until(19.9)
  expect(seen.settled).toBeUndefined()
  await until(20.1)
  expect(seen.settled?.status).toBe('dispatch_failed')
})

it("a run queued in the same chat is not held by another run's card", async () => {
  const queued = watch('chat', cards, null)
  const next = watch('chat', cards, START + 2 * HOUR)
  await until(1)
  const card = ownCard('chat')
  await until(6.1)
  expect(queued.settled?.status).toBe('dispatch_failed')
  expect(next.settled?.status).toBe('dispatch_failed')

  approve(card)
  const later = watch('chat', cards, START + 6.2 * HOUR)
  await until(6.2)
  expect(later.settled?.status).toBe('dispatch_failed')
})
