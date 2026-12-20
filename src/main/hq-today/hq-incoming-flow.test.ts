import { AGENT_SESSION_NOT_ATTACHED } from '../native-chat/agent-session-wire/operations/structured-agent-session-mutation-refusals'
import { structuredAgentSessionMessageSendMutation } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { afterEach, expect, it, vi } from 'vitest'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import { hqWaitingReplyBellItems } from '../../shared/hq-waiting-reply-bell'
import { composeWorktreeId } from '../../shared/worktree/id'
import { hqWaitingReplyPrompt } from '../../shared/hq-waiting-replies'
import { agentSessionSendBodyFingerprint } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { waitingReplyOperationId } from '../orca-plus/waiting-replies/waiting-reply-admission'
import { bindIncomingHold } from './hq-incoming-hold'
import { incomingSlackAccount } from './hq-incoming-source-account'
import { withIncomingOrigin } from './hq-incoming-origin'
import { registerIncomingReview } from './hq-incoming-service'
import type { IncomingReviewRequest, IncomingReviewResult } from '../../shared/hq-incoming-review'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

type Receiver = (event: unknown, raw: unknown) => Promise<IncomingReviewResult>
const src = vi.hoisted(() => ({
  receiver: null as Receiver | null,
  primary: { id: 1, mainFrame: {} },
  meta: { teamId: 'T000001', user: { id: 'U000001' } },
  location: {
    workspaceId: '',
    workspaceKind: 'git-worktree',
    executionHostId: 'local',
    wslDistro: null
  },
  fence: 'lease-1',
  text: 'Ready',
  question: 'Is it ready?',
  questionEdit: '',
  calls: [] as string[],
  packets: [] as string[],
  active: true,
  dispatch: 'accepted' as 'accepted' | 'queued' | 'unknown' | 'refused' | 'rejected' | 'returned',
  observed: '' as string,
  settled: '' as string,
  original: false,
  initialBody: '',
  receiptChanged: false,
  detachment: 'none' as 'none' | 'before' | 'during' | 'receipt',
  withdrawal: 'none' as 'none' | 'exact' | 'other' | 'journal',
  bodyMissing: false,
  lost: false,
  refusedAfterDisconnect: false,
  account: 'U000002'
}))
vi.mock('electron', () => ({
  ipcMain: {
    handle: (_method: string, receiver: Receiver) => {
      src.receiver = receiver
    }
  }
}))
vi.mock('../window/app-window-registry', () => ({ mainWindowWebContents: () => src.primary }))
vi.mock('../ipc/ui', () => ({
  isFullTrustUIRendererMainFrame: (event: { sender: typeof src.primary; senderFrame: unknown }) =>
    event.senderFrame != null && event.senderFrame === event.sender.mainFrame
}))
vi.mock('./hq-incoming-policy', () => ({
  incomingPolicy: () => ({ mode: () => 'manual', warning: () => undefined })
}))
vi.mock('./hq-router-source', () => ({
  readHqRouterScope: async () => ({
    key: 'scope',
    room: 'room',
    projects: ['example'],
    repos: ['repo'],
    projectOfRepo: new Map([['repo', 'example']]),
    placeProject: 'example',
    watchedLead: null,
    dmHistory: false,
    currentSource: () => src.active
  })
}))
vi.mock('./hq-background-chat', () => ({
  launchHqBackgroundChat: () => {
    throw new Error('Unexpected launch')
  }
}))
vi.mock('./hq-router-unused-chat', () => ({}))
vi.mock('../slack/slack-reader-token-store', () => ({
  getSlackReaderMetadata: () => src.meta,
  hasSlackReaderToken: () => true
}))
vi.mock('../slack/slack-reader', () => ({
  withSlackReader: (run: (token: string, owner: string) => unknown) =>
    run('fixture', src.meta.user.id)
}))
vi.mock('../slack/slack-request', () => ({
  asSlackRecord: (v: unknown) => v ?? {},
  slackRequest: async (_access: string, method: string) => {
    src.calls.push(method)
    if (method === 'auth.test') {
      return {
        team_id: src.meta.teamId,
        user_id: src.meta.user.id,
        url: 'https://example.slack.com/'
      }
    }
    if (method === 'users.info') {
      return { user: { id: src.account, is_bot: false } }
    }
    if (method === 'conversations.history') {
      return {
        messages: [
          {
            type: 'message',
            user: src.meta.user.id,
            ts: '1799999999.000000',
            text: src.question,
            ...(src.questionEdit
              ? { edited: { ts: src.questionEdit, user: src.meta.user.id } }
              : {})
          }
        ]
      }
    }
    if (method === 'conversations.replies') {
      return {
        messages: [
          {
            type: 'message',
            text: src.text,
            user: src.account,
            ts: '1800000001.000000',
            thread_ts: '1799999999.000000'
          }
        ]
      }
    }
    throw new Error('Unexpected Slack call')
  }
}))
vi.mock('../native-chat/agent-session-wire/host/structured-agent-session-registry', () => {
  const host = {
    isSessionTabVisible: () => true,
    journalReads: async (session: string) => ({
      submissionBody: async (id: string) =>
        src.bodyMissing || id !== src.observed || session !== 'chat' ? null : message(src.settled)
    }),
    waitForSendSettlement: async (sessionId: string, operation: string) => {
      if (!src.settled || sessionId !== 'chat' || src.observed !== operation) {
        return undefined
      }
      if (src.withdrawal !== 'none') {
        return {
          value: {
            clientMessageId: operation,
            queued: {
              messageId: src.withdrawal === 'other' ? 'another' : operation,
              state: 'withdrawn',
              position: 0
            }
          }
        }
      }
      if (src.dispatch === 'returned') {
        return {
          value: {
            clientMessageId: operation,
            queued: { messageId: operation, state: 'returned', position: 1 }
          }
        }
      }
      return {
        value: {
          clientMessageId: operation,
          submission: {
            clientMessageId: 'dispatch',
            queuedMessageId: operation,
            payloadFingerprint: bodyProof(src.settled),
            dispatchState: 'accepted'
          }
        }
      }
    },
    deps: {
      store: {
        getRecord: () => ({
          location: src.location,
          permissionMode: 'auto',
          provider: 'fixture',
          lease: { runtimeFence: src.fence }
        }),
        readCommandReceipt: async (_scope: unknown, id: string) =>
          src.observed === id && !src.lost
            ? {
                verdict: 'readable',
                receipt: {
                  method: 'agentSession.send',
                  operationId: id,
                  status: src.refusedAfterDisconnect ? 'rejected' : 'accepted',
                  sessionId: 'chat',
                  callerKey: src.original
                    ? 'trusted-local:hq-waiting-replies:chat'
                    : 'trusted-local:hq-incoming-review:chat',
                  fingerprint: src.receiptChanged ? 'mismatch' : commandProof(id, src.initialBody),
                  result:
                    src.withdrawal === 'journal'
                      ? { kind: 'journal-row', epoch: 1, sequence: 1 }
                      : { kind: 'queued-draft', messageId: id }
                }
              }
            : { verdict: 'absent' }
      }
    }
  }
  return { getStructuredAgentSessionHost: () => host }
})
vi.mock('../runtime/orchestration/turn-delivery/send-agent-turn', () => ({
  sendAgentTurn: async ({
    turn
  }: {
    turn: {
      beforeRun: () => void
      admitting: () => void
      body: { blocks: { text: string }[] }
      operationId: string
    }
  }) => {
    const detached = { kind: 'refused', refusal: AGENT_SESSION_NOT_ATTACHED }
    if (src.detachment === 'before') {
      return detached
    }
    if (src.detachment === 'receipt') {
      src.observed = turn.operationId
      return detached
    }
    if (src.dispatch === 'refused') {
      return { kind: 'refused', refusal: { code: 'agent_session_operation_invalid' } }
    }
    turn.beforeRun()
    turn.admitting()
    if (src.detachment === 'during') {
      return detached
    }
    if (src.refusedAfterDisconnect) {
      src.observed = turn.operationId
      throw new Error('lost reply')
    }
    src.packets.push(turn.body.blocks[0].text)
    src.observed = turn.operationId
    if (src.dispatch === 'queued' || src.dispatch === 'returned') {
      return {
        kind: 'queued',
        clientMessageId: turn.operationId,
        queued: { messageId: turn.operationId, state: 'waiting', position: 1 }
      }
    }
    return {
      kind: 'sent',
      clientMessageId: turn.operationId,
      submission: {
        clientMessageId: turn.operationId,
        payloadFingerprint: bodyProof(turn.body.blocks[0].text),
        dispatchState: src.dispatch
      }
    }
  }
}))
function message(text: string) {
  return {
    kind: 'message' as const,
    role: 'user' as const,
    blocks: [{ type: 'text' as const, text }]
  }
}
function commandProof(id: string, text: string) {
  return structuredAgentSessionMessageSendMutation({
    sessionId: 'chat',
    clientOperationId: id,
    expectedRuntimeFence: null,
    body: message(text),
    delivery: 'queue-if-active'
  }).envelope.payloadFingerprint
}
function bodyProof(text: string) {
  return agentSessionSendBodyFingerprint('chat', {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text }]
  })
}
let db: PulseDb
afterEach(() => {
  bindIncomingHold(undefined)
  src.detachment = 'none'
  src.withdrawal = 'none'
  src.bodyMissing = false
  src.initialBody = ''
  src.receiptChanged = false
  src.receiver = null
  src.dispatch = 'accepted'
  src.original = false
  src.observed = ''
  src.settled = ''
  src.lost = false
  src.refusedAfterDisconnect = false
  src.packets.length = 0
  src.calls.length = 0
  src.fence = 'lease-1'
  src.text = 'Ready'
  src.question = 'Is it ready?'
  src.questionEdit = ''
  src.location.executionHostId = 'local'
  db?.close()
})
function fixture(legacy = false, fail = false, quoted?: string) {
  db = new PulseDb(':memory:')
  const worktreeId = composeWorktreeId('repo', '/example')
  src.location.workspaceId = worktreeId
  db.noteSessions([
    {
      sessionId: 'chat',
      address: 'team/worker',
      workspace: 'room',
      worktreeId,
      project: 'example',
      state: 'waiting',
      taskRef: 'T1',
      agent: 'fixture',
      contextPct: null,
      parentSessionId: null,
      at: 1700000000000
    }
  ])
  const host = {
    pulseIntake: () => db.intake,
    pulseRouter: () => db.router,
    pulseListWaitings: () => db.listWaitings({ status: 'open' }),
    pulseHeadquarters: (room: string) => db.works.headquarters(room),
    pulseGetSession: (id: string) => db.getSession(id)
  }
  const settings = {
    getSettings: () => ({ hqPath: '/example' }),
    getRepo: () => ({ id: 'repo', kind: 'git', path: '/example' })
  }
  if (fail) {
    vi.spyOn(db.intake.reviews, 'initialize').mockImplementation(() => {
      throw new Error('unavailable')
    })
  }
  registerIncomingReview(settings as unknown as Store, host as unknown as OrcaRuntimeService)
  const asked = db.addWaiting({
    direction: 'on-them',
    agentSessionId: 'chat',
    project: 'example',
    worktreeId,
    source: 'slack',
    sourceRef: 'slack:C000001:1799999999.000000',
    title: 'Is it ready?'
  })
  const waiting = db.recordWaitingReply(
    asked.id,
    withIncomingOrigin(
      {
        author: 'Reviewer',
        ...(quoted ? { asked: quoted } : {}),
        authorId: src.account,
        text: 'Reviewer: Ready',
        ts: '1800000001.000000',
        link: 'https://example.slack.com/archives/C000001/p1800000001000000?thread_ts=1799999999.000000&cid=C000001'
      },
      {
        sourceAccount: legacy ? undefined : incomingSlackAccount(),
        sourceAuthorId: src.account,
        ...(quoted ? { sourceQuestionTs: '1799999999.000000' } : {}),
        sourceThread: '1799999999.000000'
      }
    )
  )!
  const item = db.addInboxItem(hqWaitingReplyBellItems([waiting], () => null)[0]).record
  const call = (request: IncomingReviewRequest) =>
    src.receiver!({ sender: src.primary, senderFrame: src.primary.mainFrame }, request)
  return { call, item }
}

it('refuses another full-trust window and subframes even when storage is unavailable', async () => {
  const { call } = fixture()
  const secondary = { id: 2, mainFrame: {} }
  const check = async () => {
    expect((await call({ type: 'mode' })).kind).toBe('mode')
    for (const event of [
      { sender: secondary, senderFrame: secondary.mainFrame },
      { sender: src.primary, senderFrame: {} }
    ]) {
      expect((await src.receiver!(event, { type: 'mode' })).kind).toBe('denied')
      expect((await src.receiver!(event, { type: 'setMode', mode: 'legacy' })).kind).toBe('denied')
    }
  }
  await check()
  registerIncomingReview({} as Store, {} as OrcaRuntimeService)
  await check()
  expect(src.packets).toHaveLength(0)
  expect(src.calls).toHaveLength(0)
})

it.each(['approved', 'edit', 'fence', 'remote'])(
  'runs a synthetic waiting through the actual desktop review and durable admission: %s',
  async (change) => {
    const { call, item } = fixture()
    const seen = await call({ type: 'inspect', itemId: item.id })
    expect(seen.kind).toBe('review')
    if (seen.kind !== 'review') {
      return
    }
    const { review } = seen
    expect(src.calls).toEqual([])
    expect(review.blockers).toEqual([])
    expect(review.suggested).toBeTruthy()
    const target = review.targets.find((r) => r.id === review.suggested)!
    const preview = await call({
      type: 'preview',
      itemId: item.id,
      revision: review.revision,
      target: target.id,
      workId: target.workId,
      body: 'Check only',
      note: 'No changes'
    })
    expect(preview.kind).toBe('preview')
    if (preview.kind !== 'preview') {
      return
    }
    expect(src.packets).toEqual([])
    if (change === 'edit') {
      src.text = 'Stop'
    }
    if (change === 'fence') {
      src.fence = 'lease-2'
    }
    if (change === 'remote') {
      src.location.executionHostId = 'ssh:fixture'
    }
    const request = { type: 'confirm' as const, token: preview.token }
    const result = await call(request)
    expect((await call(request)).kind).toBe('changed')
    if (change !== 'approved') {
      expect(result.kind).toBe('changed')
      expect(src.packets).toEqual([])
      expect(db.listInbox()).toHaveLength(1)
      return
    }
    expect(result.kind).toBe('accepted')
    expect(src.packets).toEqual([preview.packet])
    expect(db.listInbox()).toHaveLength(0)
    expect(db.listWaitings()[0].replyDeliveredTo).toBe('chat')
    expect(src.calls).toEqual([
      'auth.test',
      'users.info',
      'conversations.history',
      'conversations.replies',
      'auth.test',
      'users.info',
      'conversations.history',
      'conversations.replies'
    ])
  }
)

it('requires a new review after a question edit and displays its entire verified replacement', async () => {
  const long = `${'Which release? '.repeat(70)}End of the owner question.`
  src.question = long
  const { call, item } = fixture(false, false, long)
  const inspect = async () => {
    const result = await call({ type: 'inspect', itemId: item.id })
    if (result.kind !== 'review') {
      throw new Error(result.kind)
    }
    return result.review
  }
  const before = await inspect()
  expect(before.question).toBe(long)
  const target = before.targets.find((candidate) => candidate.id === before.suggested)!
  const preview = async (revision: string) =>
    await call({
      type: 'preview',
      itemId: item.id,
      revision,
      body: 'Use the current answer only',
      note: '',
      target: target.id,
      workId: target.workId
    })
  const packet = await preview(before.revision)
  if (packet.kind !== 'preview') {
    throw new Error(packet.kind)
  }
  expect(packet.packet).toContain(long)
  src.question = 'Which deployment?'
  src.questionEdit = '1800000004.000000'
  expect((await call({ type: 'confirm', token: packet.token })).kind).toBe('changed')
  expect(src.packets).toHaveLength(0)
  expect((await preview(before.revision)).kind).toBe('changed')
  const after = await inspect()
  expect(after.question).toBe(src.question)
  expect(after.revision).not.toBe(before.revision)
  expect(after.doubts?.join(' ')).toContain('измен')
  const next = await preview(after.revision)
  if (next.kind !== 'preview') {
    throw new Error(next.kind)
  }
  expect(next.packet).toContain(src.question)
  expect(next.packet).not.toContain(long.slice(0, 200))
  expect(src.packets).toHaveLength(0)
  src.questionEdit = '1800000005.000000'
  expect((await call({ type: 'confirm', token: next.token })).kind).toBe('changed')
  expect(src.packets).toHaveLength(0)
})

it('withholds an oversized owner question instead of silently shortening the approved packet', async () => {
  src.question = `${'Full question '.repeat(1800)}final words`
  const { call, item } = fixture(false, false, src.question)
  const result = await call({ type: 'inspect', itemId: item.id })
  if (result.kind !== 'review') {
    throw new Error(result.kind)
  }
  expect(result.review.question).toBe(src.question)
  const target = result.review.targets.find((row) => row.id === result.review.suggested)!
  expect(
    await call({
      type: 'preview',
      itemId: item.id,
      revision: result.review.revision,
      body: 'Check',
      note: '',
      target: target.id,
      workId: target.workId
    })
  ).toMatchObject({ kind: 'unavailable', message: expect.stringContaining('длинный') })
  expect(src.packets).toHaveLength(0)
  expect(db.listInbox()).toHaveLength(1)
})

it('keeps an older answer without account proof inspectable and locally skippable', async () => {
  const { call, item } = fixture(true)
  const result = await call({ type: 'inspect', itemId: item.id })
  expect(result.kind).toBe('review')
  if (result.kind !== 'review') {
    return
  }
  expect(result.review.blockers.length).toBeGreaterThan(0)
  expect(result.review.targets).toHaveLength(0)
  expect(result.review.link).toContain('example.slack.com')
  expect(result.review.canSkip).toBe(true)
  expect(
    (await call({ type: 'skip', revision: result.review.revision, itemId: item.id })).kind
  ).toBe('skipped')
  expect(src.packets).toHaveLength(0)
})
it('keeps the host review barrier and diagnostics when initial inbox reconciliation fails', async () => {
  const { call, item } = fixture(false, true)
  expect(await call({ type: 'mode' })).toMatchObject({
    kind: 'mode',
    mode: 'manual',
    warning: expect.any(String)
  })
  expect((await call({ type: 'inspect', itemId: item.id })).kind).toBe('review')
  expect((await call({ type: 'setMode', mode: 'legacy' })).kind).toBe('denied')
  expect(src.packets).toHaveLength(0)
})
it('releases preparation after a failed launch and requires a fresh review even to skip', async () => {
  const { call, item } = fixture()
  const seen = await call({ type: 'inspect', itemId: item.id })
  if (seen.kind !== 'review') {
    throw new Error('Missing review')
  }
  const { review } = seen
  const target = review.targets.find((r) => r.kind === 'new')
  if (!target) {
    throw new Error('Missing scoped project')
  }
  const preview = await call({
    type: 'preview',
    itemId: item.id,
    revision: review.revision,
    target: target.id,
    workId: target.workId,
    body: 'Review',
    note: ''
  })
  if (preview.kind !== 'preview') {
    throw new Error(preview.kind)
  }
  expect((await call({ type: 'confirm', token: preview.token })).kind).toBe('rejected')
  expect((await call({ type: 'skip', itemId: item.id, revision: review.revision })).kind).toBe(
    'changed'
  )
  const next = await call({ type: 'inspect', itemId: item.id })
  if (next.kind !== 'review') {
    throw new Error('Missing retry')
  }
  expect(next.review.canSkip).toBe(true)
  expect(next.review.targets.length).toBeGreaterThan(0)
  expect((await call({ type: 'skip', itemId: item.id, revision: next.review.revision })).kind).toBe(
    'skipped'
  )
  expect(src.packets).toHaveLength(0)
})

async function sendOnce() {
  const { call, item } = fixture()
  const seen = await call({ type: 'inspect', itemId: item.id })
  if (seen.kind !== 'review') {
    throw new Error('Missing card')
  }
  const { review } = seen
  const target = review.targets.find((t) => t.id === review.suggested)!
  const preview = await call({
    type: 'preview',
    itemId: item.id,
    revision: review.revision,
    workId: target.workId,
    target: target.id,
    body: review.body,
    note: review.next
  })
  if (preview.kind !== 'preview') {
    throw new Error(preview.kind)
  }
  const request = { type: 'confirm' as const, token: preview.token }
  const result = await call(request)
  expect((await call(request)).kind).toBe('changed')
  return { call, item, result, preview, review }
}

it.each(['refused', 'rejected'] as const)(
  'enables a fresh decision only after a definitive %s',
  async (state) => {
    src.dispatch = state
    const { call, item, result, review } = await sendOnce()
    expect(result.kind).toBe('rejected')
    expect((await call({ type: 'skip', itemId: item.id, revision: review.revision })).kind).toBe(
      'changed'
    )
    const next = await call({ type: 'inspect', itemId: item.id })
    if (next.kind !== 'review') {
      throw new Error('Missing updated card')
    }
    expect(next.review.canSkip).toBe(true)
    expect(next.review.targets.length).toBeGreaterThan(0)
    expect(
      (await call({ type: 'skip', itemId: item.id, revision: next.review.revision })).kind
    ).toBe('skipped')
    expect(db.intake.reviews.stats()).toMatchObject({ skipped: 1, accepted: 0, pending: 0 })
  }
)
it.each(['queued', 'unknown', 'returned'] as const)(
  'keeps %s blocked until the exact original dispatch is proven',
  async (state) => {
    src.dispatch = state
    const { call, item, result, preview } = await sendOnce()
    expect(result.kind).toBe(state === 'unknown' ? 'unknown' : 'queued')
    const request = { type: 'status' as const, itemId: item.id }
    src.settled = `${preview.packet} edited`
    expect((await call(request)).kind).toBe(state === 'returned' ? 'queued' : 'unknown')
    expect(db.listInbox()).toHaveLength(1)
    const next = await call({ type: 'inspect', itemId: item.id })
    if (next.kind !== 'review') {
      throw new Error('Missing pending review')
    }
    expect(next.review.canSkip).toBe(false)
    expect(next.review.targets).toHaveLength(0)
    src.lost = true
    expect((await call(request)).kind).not.toBe('accepted')
    src.lost = false
    src.dispatch = 'queued'
    src.settled = preview.packet
    expect((await call(request)).kind).toBe('accepted')
    expect((await call(request)).kind).toBe('accepted')
    expect(src.packets).toEqual([preview.packet])
    expect(db.listInbox()).toHaveLength(0)
    expect(db.intake.reviews.stats().accepted).toBe(1)
  }
)
it('reconciles the old queue after activation without resending, skipping or approving an edited body', async () => {
  const { call, item } = fixture(true)
  const waiting = db.listWaitings()[0]
  src.observed = waitingReplyOperationId(waiting)
  src.original = true
  src.initialBody = hqWaitingReplyPrompt(waiting, { forwarded: true })
  const check = { type: 'status' as const, itemId: item.id }
  const seen = await call({ type: 'inspect', itemId: item.id })
  if (seen.kind !== 'review') {
    throw new Error('Missing review')
  }
  expect(seen.review.canSkip).toBe(false)
  expect(seen.review.state).toBe('unknown')
  src.lost = true
  expect((await call(check)).kind).toBe('unknown')
  src.lost = false
  src.settled = 'edited in the queue'
  expect((await call(check)).kind).toBe('unknown')
  expect(db.listInbox()).toHaveLength(1)
  src.settled = hqWaitingReplyPrompt(waiting, { forwarded: true })
  expect((await call(check)).kind).toBe('accepted')
  expect(db.listInbox()).toHaveLength(0)
  expect(db.listWaitings()[0].replyDeliveredTo).toBe('chat')
  expect(src.packets).toHaveLength(0)
  expect(src.calls).toEqual([])
  expect(db.intake.reviews.stats().accepted).toBe(0)
})
it('requires a matching durable refusal after a disconnect and keeps an earlier queue reserved', async () => {
  src.refusedAfterDisconnect = true
  const { call, item, result } = await sendOnce()
  expect(result.kind).toBe('unknown')
  const status = { type: 'status' as const, itemId: item.id }
  src.lost = true
  expect((await call(status)).kind).toBe('unknown')
  src.lost = false
  src.original = true
  expect((await call(status)).kind).toBe('unknown')
  src.original = false
  expect((await call(status)).kind).toBe('rejected')
  const reopened = await call({ type: 'inspect', itemId: item.id })
  expect(reopened).toMatchObject({ kind: 'review', review: { canSkip: true, state: 'open' } })
  expect(src.packets).toEqual([])
})
it('does not release a queued message on a contradictory refusal', async () => {
  src.dispatch = 'queued'
  const { call, item } = await sendOnce()
  src.refusedAfterDisconnect = true
  expect((await call({ type: 'status', itemId: item.id })).kind).toBe('unknown')
  expect(await call({ type: 'inspect', itemId: item.id })).toMatchObject({
    kind: 'review',
    review: { canSkip: false, state: 'queued' }
  })
  expect(src.packets).toHaveLength(1)
})

it.each(['before', 'during', 'receipt'] as const)(
  'distinguishes loss of the session %s admission from uncertain delivery',
  async (phase) => {
    src.detachment = phase
    const { call, item, result } = await sendOnce()
    expect(result.kind).toBe(phase === 'before' ? 'rejected' : 'unknown')
    const next = await call({ type: 'inspect', itemId: item.id })
    expect(next).toMatchObject({ kind: 'review', review: { canSkip: phase === 'before' } })
    expect(src.packets).toHaveLength(0)
  }
)
it('authenticates the historical checkpoint instead of regenerating it with the current work', async () => {
  const { call, item } = fixture(true)
  const waiting = db.listWaitings()[0]
  src.observed = waitingReplyOperationId(waiting)
  src.original = true
  src.initialBody = `Old checkpoint\n${hqWaitingReplyPrompt(waiting, { forwarded: true })}`
  src.settled = src.initialBody
  const status = { type: 'status' as const, itemId: item.id }
  src.bodyMissing = true
  expect((await call(status)).kind).toBe('unknown')
  src.bodyMissing = false
  src.receiptChanged = true
  expect((await call(status)).kind).toBe('unknown')
  src.receiptChanged = false
  expect((await call(status)).kind).toBe('accepted')
  expect(db.listInbox()).toHaveLength(0)
  expect(src.calls).toEqual([])
  expect(src.packets).toEqual([])
})
it('pins an authenticated old withdrawal and keeps it resolved if the native receipt later goes away', async () => {
  const { call, item } = fixture(true)
  src.original = true
  src.observed = waitingReplyOperationId(db.listWaitings()[0])
  src.settled = 'draft'
  const status = { type: 'status' as const, itemId: item.id }
  src.dispatch = 'returned'
  expect((await call(status)).kind).toBe('queued')
  src.withdrawal = 'other'
  expect((await call(status)).kind).toBe('unknown')
  src.withdrawal = 'journal'
  expect((await call(status)).kind).toBe('unknown')
  src.withdrawal = 'exact'
  expect((await call(status)).kind).toBe('rejected')
  src.lost = true
  const next = await call({ type: 'inspect', itemId: item.id })
  if (next.kind !== 'review') {
    throw new Error('No review')
  }
  expect(next.review.canSkip).toBe(true)
  expect((await call({ type: 'skip', itemId: item.id, revision: next.review.revision })).kind).toBe(
    'skipped'
  )
  expect(src.packets).toEqual([])
})
it('requires an exact queue withdrawal even when the old Board never stored a body hash', async () => {
  src.dispatch = 'queued'
  const { call, item, preview } = await sendOnce()
  vi.spyOn(db.intake.reviews, 'fingerprint').mockReturnValue(null)
  src.settled = preview.packet
  const status = { type: 'status' as const, itemId: item.id }
  expect((await call(status)).kind).toBe('unknown')
  src.withdrawal = 'other'
  expect((await call(status)).kind).toBe('unknown')
  src.withdrawal = 'journal'
  expect((await call(status)).kind).toBe('unknown')
  src.withdrawal = 'exact'
  expect((await call(status)).kind).toBe('rejected')
  expect(await call({ type: 'inspect', itemId: item.id })).toMatchObject({
    kind: 'review',
    review: { canSkip: true }
  })
  expect(src.packets).toHaveLength(1)
})
