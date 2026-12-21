import { describe, it, expect, afterEach, vi } from 'vitest'
import { composeWorktreeId } from '../../shared/worktree/id'
import { deliverLegacyRoute, startLegacyRoute } from './hq-legacy-route'
import { capture } from './hq-legacy-route-host.test-fixture'
import { setup } from './hq-legacy-route-setup.test-fixture'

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

describe('a card whose earlier turn waits on another chat', () => {
  afterEach(() => {
    capture.closed = []
    capture.withdraw = 'deleted'
    capture.withdrawn = []
    capture.drainedText = null
    capture.draftReturned = false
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

  // Why (Codex 21.12 r4 P2): a rejected drained draft returns to the queue and can still run on reopen.
  it('takes back a drained draft the rejection returned before it resends', async () => {
    const { runtime, store, current } = setup(true)
    capture.settlement = 'waiting'
    await startLegacyRoute(runtime, store, capture.worktree, 'first', current)
    capture.closed = ['new']
    capture.withdraw = 'dispatched-once'
    capture.settlement = 'rejected'
    capture.draftReturned = true
    expect(await deliverLegacyRoute('lead', 'first', current)).not.toHaveProperty('waitingFor')
    expect(capture.withdrawn).toEqual([capture.operations[0], capture.operations[0]])
    expect(capture.sessions).toEqual(['new', 'lead'])
  })

  it('leaves a returned draft the person edited and resends the request', async () => {
    const { runtime, store, current } = setup(true)
    capture.settlement = 'waiting'
    await startLegacyRoute(runtime, store, capture.worktree, 'first', current)
    capture.closed = ['new']
    capture.withdraw = 'dispatched-once'
    capture.settlement = 'rejected'
    capture.draftReturned = true
    capture.drainedText = 'something else'
    expect(await deliverLegacyRoute('lead', 'first', current)).not.toHaveProperty('waitingFor')
    expect(capture.withdrawn).toEqual([capture.operations[0]])
    expect(capture.sessions).toEqual(['new', 'lead'])
  })

  it('keeps waiting when a returned draft still cannot be taken back', async () => {
    const { runtime, store, current } = setup(true)
    capture.settlement = 'waiting'
    await startLegacyRoute(runtime, store, capture.worktree, 'first', current)
    capture.closed = ['new']
    capture.withdraw = 'dispatched'
    capture.settlement = 'rejected'
    capture.draftReturned = true
    expect(await deliverLegacyRoute('lead', 'first', current)).toMatchObject({
      intakeStatus: 'pending',
      waitingFor: 'new'
    })
    expect(capture.sessions).toEqual(['new'])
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
