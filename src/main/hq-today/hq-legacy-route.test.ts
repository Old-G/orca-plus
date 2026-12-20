import { noteLegacyCreation } from './hq-legacy-created-task'
import { it, expect, afterEach, vi } from 'vitest'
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
  launched: [] as unknown[],
  limited: [] as string[],
  committed: [] as string[],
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
  const host = {
    isSessionTabVisible: () => true,
    deps: {
      store: {
        getRecord: () => ({
          lease: { runtimeFence: 1 },
          location: {
            workspaceKind: 'git-worktree',
            workspaceId: capture.worktree,
            executionHostId: 'local',
            wslDistro: null
          },
          permissionMode: 'auto'
        })
      }
    },
    send: async (
      _caller: unknown,
      request: {
        beforeRun?: () => void
        admitting?: () => void
        body: { blocks: { text: string }[] }
      }
    ) => {
      capture.checkpoint('beforeRun')
      request.beforeRun?.()
      capture.checkpoint('admitting')
      request.admitting?.()
      capture.committed.push(request.body.blocks[0].text)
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
  capture.discarded.length = 0
  capture.checkpoint = () => {}
  manual = false
})

function setup(scout = false) {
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
    agentSessionId: 'asker'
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
    pulseListWaitings: () => db.listWaitings({ status: 'open' })
  } as unknown as OrcaRuntimeService
  const store = {
    getRepo: () => ({ id: 'repo', kind: 'git', path: '/fixture' })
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
