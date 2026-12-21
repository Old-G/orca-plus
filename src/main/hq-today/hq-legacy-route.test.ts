import { waitingReplyOperationId } from '../orca-plus/waiting-replies/waiting-reply-admission'
import { earlierDelivery } from './hq-incoming-legacy'
import { incomingInput } from './hq-incoming-input'
import { noteLegacyCreation } from './hq-legacy-created-task'
import { it, expect, vi } from 'vitest'
import { composeWorktreeId } from '../../shared/worktree/id'
import { legacyPromptHeld } from './hq-incoming-hold'
import { legacyChoice, deliverLegacyRoute, startLegacyRoute } from './hq-legacy-route'
import { capture } from './hq-legacy-route-host.test-fixture'
import { db, setup, setManual } from './hq-legacy-route-setup.test-fixture'

vi.mock('../ipc/ui', () => ({ isFullTrustUIRendererMainFrame: () => true }))
vi.mock('../window/app-window-registry', () => ({ mainWindowWebContents: () => null }))
vi.mock(
  './hq-background-chat',
  async () => (await import('./hq-legacy-route-host.test-fixture')).backgroundChatMock
)
vi.mock(
  './hq-router-unused-chat',
  async () => (await import('./hq-legacy-route-host.test-fixture')).unusedChatMock
)
vi.mock('../orca-plus/waiting-replies/native-chat-tab-reveal', () => ({
  showNativeChatTab: async () => {}
}))
vi.mock('../native-chat/agent-session-wire/host/structured-agent-session-registry', async () =>
  (await import('./hq-legacy-route-host.test-fixture')).registryMock()
)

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
    setManual(false)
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
