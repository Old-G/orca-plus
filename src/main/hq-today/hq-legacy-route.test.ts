/* eslint-disable max-lines -- Why: every legacy-route case shares one host mock; a split would copy it */
import { waitingReplyOperationId } from '../orca-plus/waiting-replies/waiting-reply-admission'
import { earlierDelivery } from './hq-incoming-legacy'
import { incomingInput } from './hq-incoming-input'
import { noteLegacyCreation } from './hq-legacy-created-task'
import { describe, it, expect, afterEach, vi } from 'vitest'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import { hqWaitingReplyBellItems } from '../../shared/hq-waiting-reply-bell'
import { slackRequestBellItem } from '../../shared/hq-slack-request-bell'
import { composeWorktreeId } from '../../shared/worktree/id'
import { bindIncomingHold, legacyPromptHeld } from './hq-incoming-hold'
import { legacyChoice, deliverLegacyRoute, startLegacyRoute } from './hq-legacy-route'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { Store } from '../persistence/loading-store/store'

const capture = vi.hoisted(() => ({
  worktree: '',
  sent: null as null | 'accepted' | 'rejected',
  settlement: 'accepted' as
    | 'accepted'
    | 'withdrawn'
    | 'waiting'
    | 'returned'
    | 'missing'
    | 'changed'
    | 'pending'
    | 'rejected'
    | 'exception',
  drainedText: null as null | string,
  receipt: null as null | {
    fingerprint: string
    sessionId: string
    method: string
    status: string
    callerKey: string
    operationId: string
    result: { kind: string; messageId: string }
  },
  folder: 'local',
  launched: [] as unknown[],
  limited: [] as string[],
  committed: [] as string[],
  operations: [] as string[],
  sessions: [] as string[],
  refuse: false,
  closed: [] as string[],
  withdraw: 'deleted' as 'deleted' | 'dispatched' | 'fails',
  withdrawn: [] as string[],
  discarded: [] as string[],
  checkpoint: (_phase: string) => {}
}))
vi.mock('../ipc/ui', () => ({ isFullTrustUIRendererMainFrame: () => true }))
vi.mock('../window/app-window-registry', () => ({ mainWindowWebContents: () => null }))
vi.mock('./hq-background-chat', () => ({
  launchHqBackgroundChat: async (_runtime: unknown, target: unknown, options: unknown) => {
    capture.launched.push({ target, options })
    capture.checkpoint('launch')
    return { ok: true, worktreeId: capture.worktree, sessionId: 'new', tabId: 'tab' }
  },
  limitHqChatToAuto: async (session: string) => {
    capture.limited.push(session)
    capture.checkpoint('ready')
    return true
  }
}))
vi.mock('./hq-router-unused-chat', () => ({
  closeUnusedRouterChat: async (
    _runtime: unknown,
    _store: unknown,
    _worktree: string,
    id: string
  ) => {
    capture.discarded.push(id)
  }
}))
vi.mock('../orca-plus/waiting-replies/native-chat-tab-reveal', () => ({
  showNativeChatTab: async () => {}
}))
vi.mock('../native-chat/agent-session-wire/host/structured-agent-session-registry', () => {
  const settledSend = async (session: string, messageId: string) => {
    if (capture.settlement === 'exception') {
      throw new Error('lost connection')
    }
    if (capture.settlement === 'missing') {
      return null
    }
    if (capture.settlement === 'pending' || capture.settlement === 'rejected') {
      const submission = { clientMessageId: messageId, dispatchState: capture.settlement }
      return { value: { clientMessageId: messageId, submission } }
    }
    if (capture.settlement === 'accepted' || capture.settlement === 'changed') {
      const { incomingBody } = await import('./hq-incoming-receipt')
      return {
        value: {
          clientMessageId: messageId,
          submission: {
            clientMessageId: messageId,
            dispatchState: 'accepted',
            payloadFingerprint: incomingBody(
              session,
              capture.settlement === 'changed' ? 'edited' : capture.committed.at(-1)!
            )
          }
        }
      }
    }
    return {
      value: { clientMessageId: messageId, queued: { messageId, state: capture.settlement } }
    }
  }
  const host = {
    isSessionTabVisible: () => true,
    deps: {
      journalDatabase: {
        readers: {
          point: async (request: {
            sessionId: string
            operation: { kind: string; clientMessageId: string; operation?: { messageId: string } }
          }) => {
            const draft =
              capture.receipt?.result.kind === 'queued-draft'
                ? capture.receipt.result.messageId
                : null
            // Like the queue drain: a dispatched draft is sent under a new id, saved as consumedAs.
            if (request.operation.kind === 'queue') {
              const messageId = request.operation.operation!.messageId
              const card = messageId === draft ? { messageId, consumedAs: `${draft}:sent` } : null
              return { kind: 'queue', result: { kind: 'get', card } }
            }
            const id = request.operation.clientMessageId
            if (request.operation.kind === 'submission-body') {
              const text = capture.drainedText ?? capture.committed.at(-1)
              const body = { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] }
              return { kind: 'submission-body', body: id === `${draft}:sent` ? body : null }
            }
            if (id === draft) {
              return { kind: 'submission', submission: undefined }
            }
            const settled = await settledSend(request.sessionId, id)
            const value = settled?.value
            return {
              kind: 'submission',
              submission: value && 'submission' in value ? value.submission : undefined
            }
          }
        }
      },
      store: {
        isSessionExplicitlyClosed: (session: string) => capture.closed.includes(session),
        getConversation: () => ({ currentFence: 1 }),
        readCommandReceipt: async (_scope: unknown, id: string) =>
          capture.receipt?.operationId === id
            ? { verdict: 'readable', receipt: capture.receipt }
            : { verdict: 'absent' },
        getRecord: (_session: string) => ({
          lease: { runtimeFence: 1 },
          location: {
            workspaceKind: capture.worktree.startsWith('folder:') ? 'folder' : 'git-worktree',
            workspaceId: capture.worktree,
            executionHostId: 'local',
            wslDistro: null
          },
          permissionMode: 'auto'
        })
      }
    },
    queuedMessageDelete: async (_caller: unknown, request: { messageId: string }) => {
      if (capture.withdraw === 'fails') {
        throw new Error('lost connection')
      }
      capture.withdrawn.push(request.messageId)
      return capture.withdraw === 'deleted'
        ? { ok: true, value: { deleted: true, messageId: request.messageId } }
        : {
            ok: true,
            value: { deleted: false, messageId: request.messageId, disposition: 'dispatched' }
          }
    },
    // Like the real wait: a closed chat's journal is unloaded, so the call throws before any promise.
    waitForSendSettlement: (session: string, messageId: string) => {
      if (capture.closed.includes(session)) {
        throw new Error('agent session not attached')
      }
      return settledSend(session, messageId)
    },
    journalReads: () => ({
      submissionBody: () => ({
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: capture.committed.at(-1) }]
      })
    }),
    send: async (
      caller: { callerKey: string },
      request: {
        envelope: { clientOperationId: string; sessionId: string; payloadFingerprint: string }
        beforeRun?: () => void
        admitting?: () => void
        body: { blocks: { text: string }[] }
      }
    ) => {
      if (capture.refuse && request.envelope.sessionId === 'new') {
        return { ok: false, error: { code: 'outcome-unknown', message: 'receipt unreadable' } }
      }
      capture.checkpoint('beforeRun')
      request.beforeRun?.()
      capture.checkpoint('admitting')
      request.admitting?.()
      capture.committed.push(request.body.blocks[0].text)
      capture.operations.push(request.envelope.clientOperationId)
      capture.sessions.push(request.envelope.sessionId)
      capture.receipt = {
        sessionId: request.envelope.sessionId,
        fingerprint: request.envelope.payloadFingerprint,
        method: 'agentSession.send',
        status: 'accepted',
        callerKey: caller.callerKey,
        operationId: request.envelope.clientOperationId,
        result: { kind: 'queued-draft', messageId: request.envelope.clientOperationId }
      }
      capture.checkpoint('committed')
      if (capture.sent) {
        const submission = { clientMessageId: 'op', dispatchState: capture.sent }
        return { ok: true, value: { clientMessageId: 'op', submission } }
      }
      return {
        ok: true,
        value: { clientMessageId: 'op', queued: { messageId: 'op', state: 'waiting' } }
      }
    }
  }
  return { getStructuredAgentSessionHost: () => host }
})
let db: PulseDb
let manual = false
afterEach(() => {
  db?.close()
  bindIncomingHold(undefined)
  capture.launched.length = 0
  capture.limited.length = 0
  capture.committed.length = 0
  capture.operations.length = 0
  capture.sessions.length = 0
  capture.refuse = false
  capture.discarded.length = 0
  capture.checkpoint = () => {}
  capture.receipt = null
  capture.sent = null
  capture.settlement = 'accepted'
  capture.folder = 'local'
  manual = false
})

function setup(scout = false, noAsker = false) {
  db = new PulseDb(':memory:')
  bindIncomingHold({
    active: () => manual,
    held: db.intake.reviews.held,
    item: db.intake.reviews.item
  })
  capture.worktree = composeWorktreeId('repo', '/fixture')
  const asked = db.addWaiting({
    direction: 'on-them',
    title: 'Ready?',
    source: 'slack',
    sourceRef: 'slack:C000001:1799999999.000000',
    ...(!noAsker ? { agentSessionId: 'asker' } : {})
  })
  const wait = db.recordWaitingReply(asked.id, {
    text: 'Reviewer: Ready',
    author: 'Reviewer',
    authorId: 'U000002',
    ts: '1800000001.000000',
    link: 'https://example.slack.com/archives/C000001/p1800000001000000?thread_ts=1799999999.000000'
  })!
  const input = scout
    ? slackRequestBellItem(
        {
          id: 'D000002:1800000001.000000',
          channelName: 'dm',
          author: 'Reviewer',
          permalink: 'https://example.slack.com/archives/D000002/p1800000001000000',
          quote: 'Ready',
          title: 'Task',
          description: '',
          foundAt: ''
        },
        null
      )
    : hqWaitingReplyBellItems([wait], () => null)[0]
  const item = db.addInboxItem(input).record
  const runtime = {
    pulseIntake: () => db.intake,
    pulseRouter: () => db.router,
    resolveManagedFolderWorkspace: () => ({
      hostId: capture.folder,
      connectionId: null,
      workspace: { id: 'root', folderPath: '/workspace', projectGroupId: 'group' }
    }),
    pulseListWaitings: () => db.listWaitings({ status: 'open' })
  } as unknown as OrcaRuntimeService
  const store = {
    getRepo: () => ({ id: 'repo', kind: 'git', path: '/fixture' }),
    getSettings: () => ({ nativeChatSessionOptions: { claude: { model: 'sonnet' } } })
  } as unknown as Store
  const current = legacyChoice(runtime, { id: item.id, refId: item.refId })
  if (!current || !current()) {
    throw new Error('Expected an available legacy card')
  }
  const enable = () => {
    manual = true
    db.intake.reviews.initialize()
  }
  return { runtime, store, current, item, enable }
}

it.each(['launch', 'ready', 'beforeRun', 'admitting'])(
  'never sends a legacy answer into a new chat when review starts at %s',
  async (phase) => {
    const { runtime, store, current, enable, item } = setup()
    capture.checkpoint = (point) => {
      if (point === phase) {
        enable()
      }
    }
    expect(
      await startLegacyRoute(runtime, store, capture.worktree, 'selected text', current)
    ).toBeNull()
    expect(capture.launched).toEqual([
      {
        target: { kind: 'existing', worktreeId: capture.worktree },
        options: { role: 'worker' }
      }
    ])
    expect(capture.committed).toEqual([])
    expect(capture.discarded).toEqual(['new'])
    manual = false
    expect(current()).toBe(false)
    expect(db.listInbox()[0].id).toBe(item.id)
    expect(db.listWaitings()[0].replyDeliveredAt).toBeNull()
  }
)

it.each(['waiting', 'scout', 'fallback'])(
  'blocks a legacy %s at existing-chat admission',
  async (kind) => {
    const { current, enable } = setup(kind === 'scout')
    capture.checkpoint = (phase) => {
      if (phase === 'admitting') {
        enable()
      }
    }
    const validate =
      kind === 'fallback' ? () => !legacyPromptHeld('incoming', db.listInbox()) : current
    expect(await deliverLegacyRoute('chat', 'incoming', validate)).toEqual({
      ok: false,
      reason: 'gone'
    })
    expect(capture.committed).toHaveLength(0)
    expect(db.listInbox()).toHaveLength(1)
  }
)

it('keeps ordinary legacy delivery and rejects an outdated card before launch', async () => {
  const { runtime, current, item } = setup()
  expect(await deliverLegacyRoute('chat', 'chosen text', current)).toEqual({ ok: true })
  expect(capture.committed).toEqual(['chosen text'])
  expect(legacyChoice(runtime, { id: item.id, refId: 'stale' })).toBeNull()
  db.markInboxDone(item.id, 'done')
  expect(current()).toBe(false)
  expect(await deliverLegacyRoute('chat', 'stale', current)).toEqual({ ok: false, reason: 'gone' })
  expect(capture.committed).toEqual(['chosen text'])
})

it('admits only the one worktree handoff for the exact newly created task', () => {
  const { runtime, item, enable } = setup(true)
  db.markInboxDone(item.id, 'gone')
  const selection = { id: item.id, refId: item.refId, createdTaskId: 'created' }
  expect(legacyChoice(runtime, selection, true)?.()).toBe(false)
  noteLegacyCreation('D000002:1800000001.000000', 'created')
  expect(legacyChoice(runtime, { ...selection, createdTaskId: 'other' }, true)?.()).toBe(false)
  const granted = legacyChoice(runtime, selection, true)
  expect(granted?.()).toBe(true)
  expect(legacyChoice(runtime, selection, true)?.()).toBe(false)
  enable()
  expect(granted?.()).toBe(false)
})

it.each(['chat', 'new'])(
  'binds native admission to the waiting when manual starts before the %s picker acknowledgement',
  async (destination) => {
    const { runtime, store, current, enable, item } = setup()
    capture.checkpoint = (phase) => {
      if (phase === 'committed') {
        enable()
      }
    }
    await (destination === 'chat'
      ? deliverLegacyRoute('chat', 'text', current)
      : startLegacyRoute(runtime, store, capture.worktree, 'text', current))
    const operation = waitingReplyOperationId(db.listWaitings()[0])
    expect(capture.receipt?.operationId).toBe(operation)
    expect(capture.receipt?.sessionId).toBe(destination)
    expect(capture.receipt?.callerKey).toBe(`trusted-local:hq-waiting-replies:${destination}`)
    const input = incomingInput(runtime, item.id)!
    expect(await earlierDelivery(runtime, input, false)).toMatchObject({ kind: 'unknown' })
    expect(capture.committed).toEqual(['text'])
  }
)

it('allows an unambiguous local folder and refuses a remote or rebound folder', async () => {
  const { runtime, store, current } = setup()
  capture.worktree = 'folder:root'
  capture.folder = 'ssh:other'
  expect(await startLegacyRoute(runtime, store, capture.worktree, 'blocked', current)).toEqual({
    status: 'remote'
  })
  expect(capture.launched).toHaveLength(0)
  capture.folder = 'local'
  capture.checkpoint = (phase) => {
    if (phase === 'ready') {
      capture.folder = 'ssh:other'
    }
  }
  expect(await startLegacyRoute(runtime, store, capture.worktree, 'changed', current)).toBeNull()
  expect(capture.committed).toEqual([])
  capture.folder = 'local'
  capture.checkpoint = () => {}
  expect(
    await startLegacyRoute(runtime, store, capture.worktree, 'accepted', current)
  ).toMatchObject({ sessionId: 'new' })
  expect(capture.committed).toEqual(['accepted'])
})

it('resolves a covered scout request only for its exact message or original thread', async () => {
  const { runtime, store, item, enable } = setup()
  const selection = {
    id: item.id,
    refId: item.refId,
    scoutId: 'C000001:1799999999.000000',
    scoutTake: true as const
  }
  const selected = legacyChoice(runtime, selection, true)!
  expect(selected()).toBe(true)
  const wrong = legacyChoice(runtime, { ...selection, scoutId: 'C000002:1799999999.000000' }, true)
  expect(wrong?.() ?? false).toBe(false)
  await startLegacyRoute(runtime, store, capture.worktree, 'take', selected)
  expect(capture.launched[0]).toMatchObject({
    options: { role: 'worker', take: { model: 'sonnet', effort: 'high' } }
  })
  expect(capture.receipt?.callerKey).toBe('trusted-local:hq-slack-intake:new')
  enable()
  expect(selected()).toBe(false)
})

it('recovers a picked destination without opening a second chat, including a manually recorded question', async () => {
  const { runtime, store, item, current, enable } = setup(false, true)
  expect(await deliverLegacyRoute('chosen', 'first', current)).toEqual({ ok: true })
  expect(await startLegacyRoute(runtime, store, capture.worktree, 'second', current)).toEqual({
    sessionId: 'chosen',
    recovered: true
  })
  expect(capture.launched).toHaveLength(0)
  expect(capture.committed).toEqual(['first'])
  enable()
  expect(await earlierDelivery(runtime, incomingInput(runtime, item.id)!, false)).toMatchObject({
    kind: 'unknown'
  })
})

it.each(['withdrawn', 'waiting', 'returned', 'missing', 'changed', 'exception'] as const)(
  'does not acknowledge or repeat an admitted picker draft with %s settlement',
  async (state) => {
    const { runtime, store, current } = setup()
    capture.settlement = state
    const first = await startLegacyRoute(runtime, store, capture.worktree, 'held', current)
    expect(first).toMatchObject({ status: state === 'withdrawn' ? 'rejected' : 'pending' })
    expect((await deliverLegacyRoute('other', 'second', current)).ok).toBe(false)
    expect(await startLegacyRoute(runtime, store, capture.worktree, 'third', current)).toEqual(
      first
    )
    expect(db.listInbox()).toHaveLength(1)
    expect(db.listWaitings()[0].replyDeliveredAt).toBeNull()
    expect(capture.launched).toHaveLength(1)
    expect(capture.committed).toEqual(['held'])
    expect(capture.discarded).toEqual([])
  }
)

it('a withdrawal after initial admission stays unacknowledged on both picker paths', async () => {
  const { runtime, store, current } = setup()
  capture.settlement = 'waiting'
  expect(await startLegacyRoute(runtime, store, capture.worktree, 'queued', current)).toMatchObject(
    {
      status: 'pending'
    }
  )
  capture.settlement = 'withdrawn'
  expect(await deliverLegacyRoute('other', 'new choice', current)).toMatchObject({
    ok: false,
    intakeStatus: 'rejected'
  })
  expect(await startLegacyRoute(runtime, store, capture.worktree, 'new choice', current)).toEqual({
    status: 'rejected'
  })
  expect(capture.committed).toEqual(['queued'])
  expect(capture.launched).toHaveLength(1)
  expect(capture.discarded).toHaveLength(0)
  expect(db.listWaitings()[0].replyDeliveredAt).toBeNull()
})

it('does not discard a potentially used chat when native admission loses its result', async () => {
  const { runtime, store, current } = setup()
  capture.checkpoint = (phase) => {
    if (phase === 'committed') {
      throw new Error('native result lost')
    }
  }
  expect(
    await startLegacyRoute(runtime, store, capture.worktree, 'uncertain', current)
  ).toMatchObject({
    status: 'pending'
  })
  capture.checkpoint = () => {}
  expect(await startLegacyRoute(runtime, store, capture.worktree, 'retry', current)).toEqual({
    sessionId: 'new',
    recovered: true
  })
  expect(capture.committed).toEqual(['uncertain'])
  expect(capture.launched).toHaveLength(1)
  expect(capture.discarded).toHaveLength(0)
})

it('keeps a request card open when a new chat rejects its first turn', async () => {
  const { runtime, store, current } = setup(true)
  capture.sent = 'rejected'
  expect(await startLegacyRoute(runtime, store, capture.worktree, 'task', current)).toEqual({
    status: 'rejected'
  })
  expect(await deliverLegacyRoute('chat', 'again', current)).toMatchObject({
    ok: false,
    intakeStatus: 'rejected'
  })
  capture.sent = 'accepted'
  expect(await deliverLegacyRoute('chat', 'taken', current)).toEqual({ ok: true })
})

it('keeps a queued legacy request open and retries it under the same operation id', async () => {
  const { current } = setup(true)
  capture.settlement = 'waiting'
  expect(await deliverLegacyRoute('chat', 'queued text', current)).toMatchObject({
    ok: false,
    reason: 'no-chat',
    intakeStatus: 'pending'
  })
  capture.settlement = 'accepted'
  expect(await deliverLegacyRoute('chat', 'queued text', current)).toEqual({ ok: true })
  expect(capture.operations).toHaveLength(2)
  expect(capture.operations[1]).toBe(capture.operations[0])
})

it('reports a withdrawn queued legacy request as rejected and resends it under a new id', async () => {
  const { current } = setup(true)
  capture.settlement = 'withdrawn'
  expect(await deliverLegacyRoute('chat', 'queued text', current)).toEqual({
    ok: false,
    reason: 'no-chat',
    intakeStatus: 'rejected'
  })
  capture.settlement = 'accepted'
  expect(await deliverLegacyRoute('chat', 'queued text', current)).toEqual({ ok: true })
  expect(capture.operations[1]).not.toBe(capture.operations[0])
})

it('retries a pending first turn in its own new chat instead of launching a second one', async () => {
  const { runtime, store, current } = setup(true)
  capture.settlement = 'waiting'
  expect(await startLegacyRoute(runtime, store, capture.worktree, 'first', current)).toMatchObject({
    status: 'pending'
  })
  capture.settlement = 'accepted'
  expect(await startLegacyRoute(runtime, store, capture.worktree, 'first', current)).toEqual({
    sessionId: 'new',
    tabId: 'tab'
  })
  expect(capture.launched).toHaveLength(1)
  expect(capture.operations).toHaveLength(2)
  expect(capture.operations[1]).toBe(capture.operations[0])
})

it('settles a pending first turn before an edited draft goes out in the same chat', async () => {
  const { runtime, store, current } = setup(true)
  capture.settlement = 'waiting'
  await startLegacyRoute(runtime, store, capture.worktree, 'first', current)
  capture.settlement = 'accepted'
  expect(await startLegacyRoute(runtime, store, capture.worktree, 'first edited', current)).toEqual(
    { sessionId: 'new', tabId: 'tab' }
  )
  expect(capture.launched).toHaveLength(1)
  expect(capture.committed).toEqual(['first', 'first', 'first edited'])
  expect(capture.operations[1]).toBe(capture.operations[0])
  expect(capture.operations[2]).not.toBe(capture.operations[0])
})

it('settles a pending first turn in its own chat before the picker switches to an existing chat', async () => {
  const { runtime, store, current } = setup(true)
  capture.settlement = 'waiting'
  await startLegacyRoute(runtime, store, capture.worktree, 'first', current)
  expect(await deliverLegacyRoute('other', 'first', current)).toMatchObject({
    ok: false,
    reason: 'no-chat',
    intakeStatus: 'pending'
  })
  expect(capture.sessions).toEqual(['new', 'new'])
  capture.settlement = 'accepted'
  expect(await deliverLegacyRoute('other', 'first', current)).toEqual({
    ok: true,
    deliveredTo: 'new'
  })
  expect(capture.sessions).toEqual(['new', 'new', 'new'])
  expect(new Set(capture.operations).size).toBe(1)
})

it('a turn left pending in an existing chat is settled there before a new chat is launched', async () => {
  const { runtime, store, current } = setup(true)
  capture.settlement = 'waiting'
  await deliverLegacyRoute('other', 'first', current)
  capture.settlement = 'accepted'
  expect(await startLegacyRoute(runtime, store, capture.worktree, 'first', current)).toEqual({
    sessionId: 'other',
    recovered: true
  })
  expect(capture.launched).toHaveLength(0)
  expect(capture.sessions).toEqual(['other', 'other'])
})

it('never sends an edited draft to the old project chat after the project changes', async () => {
  const { runtime, store, current } = setup(true)
  capture.settlement = 'waiting'
  await startLegacyRoute(runtime, store, capture.worktree, 'first', current)
  const moved = composeWorktreeId('repo', '/fixture-moved')
  expect(await startLegacyRoute(runtime, store, moved, 'first edited', current)).toMatchObject({
    status: 'pending'
  })
  capture.settlement = 'accepted'
  expect(await startLegacyRoute(runtime, store, moved, 'first edited', current)).toEqual({
    sessionId: 'new',
    recovered: true
  })
  expect(capture.launched).toHaveLength(1)
  expect(capture.committed).toEqual(['first', 'first', 'first'])
})

it('launches in the new project once the old chat rejected the pending first turn', async () => {
  const { runtime, store, current } = setup(true)
  capture.settlement = 'waiting'
  await startLegacyRoute(runtime, store, capture.worktree, 'first', current)
  capture.settlement = 'withdrawn'
  const moved = composeWorktreeId('repo', '/fixture-moved')
  capture.worktree = moved
  expect(await startLegacyRoute(runtime, store, moved, 'first edited', current)).toEqual({
    status: 'rejected'
  })
  expect(capture.sessions.slice(0, 3)).toEqual(['new', 'new', 'new'])
  capture.settlement = 'accepted'
  expect(await startLegacyRoute(runtime, store, moved, 'first edited', current)).toEqual({
    sessionId: 'new',
    tabId: 'tab'
  })
  expect(capture.launched).toHaveLength(3)
  expect(capture.committed.at(-1)).toBe('first edited')
})

it('an unverifiable replay keeps the pending turn and never reroutes the card', async () => {
  const { runtime, store, current } = setup(true)
  capture.settlement = 'waiting'
  await startLegacyRoute(runtime, store, capture.worktree, 'first', current)
  capture.refuse = true
  expect(await deliverLegacyRoute('other', 'first', current)).toMatchObject({
    ok: false,
    reason: 'no-chat',
    intakeStatus: 'pending'
  })
  expect(
    await startLegacyRoute(runtime, store, composeWorktreeId('repo', '/moved'), 'x', current)
  ).toMatchObject({
    status: 'pending'
  })
  capture.refuse = false
  capture.settlement = 'accepted'
  expect(await deliverLegacyRoute('other', 'first', current)).toEqual({
    ok: true,
    deliveredTo: 'new'
  })
  expect(capture.sessions).toEqual(['new', 'new'])
  expect(capture.launched).toHaveLength(1)
})

it("keeps the new chat's project when the same pending chat is picked again", async () => {
  const { runtime, store, current } = setup(true)
  capture.settlement = 'waiting'
  await startLegacyRoute(runtime, store, capture.worktree, 'first', current)
  await deliverLegacyRoute('new', 'first', current)
  capture.settlement = 'accepted'
  expect(await startLegacyRoute(runtime, store, capture.worktree, 'first edited', current)).toEqual(
    { sessionId: 'new', tabId: 'tab' }
  )
  expect(capture.committed.at(-1)).toBe('first edited')
  expect(capture.launched).toHaveLength(1)
})

describe('a card whose earlier turn waits on another chat', () => {
  afterEach(() => {
    capture.closed = []
    capture.withdraw = 'deleted'
    capture.withdrawn = []
    capture.drainedText = null
  })

  it('resends once when the original chat is closed', async () => {
    const { runtime, store, current } = setup(true)
    capture.settlement = 'waiting'
    await startLegacyRoute(runtime, store, capture.worktree, 'first', current)
    capture.closed = ['new']
    capture.settlement = 'accepted'
    expect(await deliverLegacyRoute('lead', 'first', current)).toEqual({ ok: true })
    expect(capture.sessions).toEqual(['new', 'lead'])
    expect(capture.withdrawn).toEqual([capture.operations[0]])
  })

  it('keeps waiting when the closed chat draft cannot be taken back', async () => {
    const { runtime, store, current } = setup(true)
    capture.settlement = 'waiting'
    await startLegacyRoute(runtime, store, capture.worktree, 'first', current)
    capture.closed = ['new']
    capture.withdraw = 'fails'
    expect(await deliverLegacyRoute('lead', 'first', current)).toMatchObject({
      intakeStatus: 'pending',
      waitingFor: 'new'
    })
    expect(capture.sessions).toEqual(['new'])
  })

  it('closes as delivered when the closed chat already ran its queued draft', async () => {
    const { runtime, store, current } = setup(true)
    capture.settlement = 'waiting'
    await startLegacyRoute(runtime, store, capture.worktree, 'first', current)
    capture.closed = ['new']
    capture.withdraw = 'dispatched'
    capture.settlement = 'accepted'
    expect(await deliverLegacyRoute('lead', 'first', current)).toEqual({
      ok: true,
      deliveredTo: 'new'
    })
    expect(capture.sessions).toEqual(['new'])
  })

  // Why (Codex 21.12 P1): the native writer records the dispatch before the provider accepts it.
  it.each(['queued-draft', 'journal-row'] as const)(
    'keeps waiting when the closed chat dispatched a %s the provider has not accepted',
    async (kind) => {
      const { runtime, store, current } = setup(true)
      capture.settlement = 'waiting'
      await startLegacyRoute(runtime, store, capture.worktree, 'first', current)
      if (kind === 'journal-row') {
        capture.receipt!.result = { kind, messageId: capture.operations[0] }
      }
      capture.closed = ['new']
      capture.withdraw = 'dispatched'
      capture.settlement = 'pending'
      expect(await deliverLegacyRoute('lead', 'first', current)).toMatchObject({
        intakeStatus: 'pending',
        waitingFor: 'new'
      })
      expect(capture.sessions).toEqual(['new'])
    }
  )

  // Why (Codex 21.12 r3 P2): an edited draft keeps its id but sent the person's text, not the request.
  it('resends when the closed chat ran its queued draft only after the text was edited', async () => {
    const { runtime, store, current } = setup(true)
    capture.settlement = 'waiting'
    await startLegacyRoute(runtime, store, capture.worktree, 'first', current)
    capture.closed = ['new']
    capture.withdraw = 'dispatched'
    capture.settlement = 'accepted'
    capture.drainedText = 'something else'
    expect(await deliverLegacyRoute('lead', 'first', current)).toEqual({ ok: true })
    expect(capture.sessions).toEqual(['new', 'lead'])
  })

  // Why (Codex 21.12 r3 P2): a rejection that kept no draft cannot run on reopen, so the card moves on.
  it('resends when the closed chat rejected the turn and kept no draft', async () => {
    const { runtime, store, current } = setup(true)
    capture.settlement = 'waiting'
    await startLegacyRoute(runtime, store, capture.worktree, 'first', current)
    capture.receipt!.result = { kind: 'journal-row', messageId: capture.operations[0] }
    capture.closed = ['new']
    capture.settlement = 'rejected'
    // The mock rejects every send now, the lead's too; what matters is the card left the closed chat.
    expect(await deliverLegacyRoute('lead', 'first', current)).not.toHaveProperty('waitingFor')
    expect(capture.sessions).toEqual(['new', 'lead'])
  })

  it('a double click on a closed original chat sends to the new chat once', async () => {
    const { runtime, store, current } = setup(true)
    capture.settlement = 'waiting'
    await startLegacyRoute(runtime, store, capture.worktree, 'first', current)
    capture.closed = ['new']
    capture.settlement = 'accepted'
    const both = await Promise.all([
      deliverLegacyRoute('lead', 'first', current),
      deliverLegacyRoute('lead', 'first', current)
    ])
    expect(both).toContainEqual({ ok: true })
    expect(capture.sessions.filter((session) => session === 'lead')).toHaveLength(1)
  })

  it('closes as delivered when the closed original chat took the turn', async () => {
    const { runtime, store, current } = setup(true)
    capture.settlement = 'waiting'
    await startLegacyRoute(runtime, store, capture.worktree, 'first', current)
    capture.receipt!.result = { kind: 'journal-row', messageId: capture.operations[0] }
    capture.closed = ['new']
    capture.settlement = 'accepted'
    expect(await deliverLegacyRoute('lead', 'first', current)).toEqual({
      ok: true,
      deliveredTo: 'new'
    })
    expect(capture.sessions).toEqual(['new'])
  })

  it('names the live busy chat it still waits on and sends nothing elsewhere', async () => {
    const { runtime, store, current } = setup(true)
    capture.settlement = 'waiting'
    await startLegacyRoute(runtime, store, capture.worktree, 'first', current)
    expect(await deliverLegacyRoute('lead', 'first', current)).toEqual({
      ok: false,
      reason: 'no-chat',
      intakeStatus: 'pending',
      waitingFor: 'new'
    })
    expect(
      await startLegacyRoute(runtime, store, composeWorktreeId('repo', '/moved'), 'x', current)
    ).toEqual({ status: 'pending', waitingFor: 'new' })
    expect(capture.sessions).toEqual(['new', 'new', 'new'])
  })

  it('a new chat in the same project replaces a closed pending one', async () => {
    const { runtime, store, current } = setup(true)
    capture.settlement = 'waiting'
    await startLegacyRoute(runtime, store, capture.worktree, 'first', current)
    capture.closed = ['new']
    capture.settlement = 'accepted'
    const launched = capture.launched.length
    capture.closed = ['new']
    const result = await startLegacyRoute(runtime, store, capture.worktree, 'first', current)
    expect(capture.launched).toHaveLength(launched + 1)
    expect(result).not.toEqual({ status: 'pending' })
  })
})
