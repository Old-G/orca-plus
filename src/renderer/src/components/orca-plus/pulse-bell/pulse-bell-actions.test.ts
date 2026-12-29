import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PulseInboxItem } from '../../../../../shared/pulse-types'

type StoreState = {
  tabsByWorktree: Record<string, unknown[]>
  activeView: string
  settings: { hqChatsView?: boolean }
}

function storeState(activeView = 'terminal', settings: StoreState['settings'] = {}): StoreState {
  return { tabsByWorktree: {}, activeView, settings }
}

const mocks = vi.hoisted(() => ({
  launchClaudeHandoffOffer: vi.fn(async (): Promise<string | null> => null),
  switchClaudeAccountTo: vi.fn(async (): Promise<string | null> => null),
  activateAndRevealWorkspace: vi.fn(() => ({})),
  activateStructuredAgentSessionTab: vi.fn(() => true),
  activateTabAndFocusPane: vi.fn(),
  dismiss: vi.fn(async () => {}),
  markRead: vi.fn(async () => {}),
  markDone: vi.fn(async () => {}),
  continueOnSubscription: vi.fn(
    async (): Promise<{ ok: true } | { ok: false; reason: string }> => ({ ok: true })
  ),
  continueAuthStops: vi.fn(async () => ({ resumed: 1, waiting: 0 })),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  toastWarning: vi.fn(),
  openHqScreen: vi.fn(),
  list: vi.fn(async (): Promise<PulseInboxItem[]> => []),
  state: storeState()
}))

vi.mock('sonner', () => ({
  toast: { error: mocks.toastError, success: mocks.toastSuccess, warning: mocks.toastWarning }
}))

vi.mock('@/app-shell/use-claude-handoff-offers', () => ({
  launchClaudeHandoffOffer: mocks.launchClaudeHandoffOffer
}))
vi.mock('@/app-shell/use-claude-limit-guard', () => ({
  switchClaudeAccountTo: mocks.switchClaudeAccountTo
}))
vi.mock('@/lib/workspace/activation/worktree-activation', () => ({
  activateAndRevealWorkspace: mocks.activateAndRevealWorkspace
}))
vi.mock('@/lib/agent-session/structured-agent-session-tab-activation', () => ({
  activateStructuredAgentSessionTab: mocks.activateStructuredAgentSessionTab
}))
vi.mock('@/lib/workspace/tabs/activate-tab-and-focus-pane', () => ({
  activateTabAndFocusPane: mocks.activateTabAndFocusPane
}))
vi.mock('@/store', () => ({ useAppStore: { getState: () => mocks.state } }))
vi.mock('../hq/hq-view', () => ({ openHqScreen: mocks.openHqScreen }))
const runHqSlackRequestAction = vi.hoisted(() => vi.fn(async () => true))
vi.mock('../slack-requests/hq-slack-request-actions', () => ({ runHqSlackRequestAction }))

import { rememberedHqChat } from '../hq/hq-chat-open'
import { closeFinishedPulseBellItemsForHqChat, runPulseBellAction } from './pulse-bell-actions'

function bellItem(kind: string, refId: string | null): PulseInboxItem {
  return {
    id: 'item-1',
    kind,
    title: 't',
    body: null,
    urgency: 'normal',
    refKind: null,
    refId,
    actions: [],
    dedupeKey: null,
    createdAt: 1,
    readAt: null,
    doneAt: null,
    doneAction: null
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.state = storeState()
  vi.stubGlobal('window', {
    api: {
      claudeHandoff: { dismiss: mocks.dismiss },
      claudeLimitGuard: {
        continueOnSubscription: mocks.continueOnSubscription,
        continueAuthStops: mocks.continueAuthStops
      },
      pulseBell: { list: mocks.list, markRead: mocks.markRead, markDone: mocks.markDone }
    }
  })
})

describe('runPulseBellAction', () => {
  it('opens Approve from Headquarters without resolving a held card', async () => {
    mocks.state = storeState('hq')
    const item = bellItem('hq-intake', null)
    item.actions = [{ id: 'hq-incoming-review', label: 'Review' }]
    expect(await runPulseBellAction(item, 'hq-incoming-review')).toBe(false)
    expect(mocks.openHqScreen).toHaveBeenCalledExactlyOnceWith('approve', {
      inbox: expect.any(Function)
    })
    expect(mocks.markDone).not.toHaveBeenCalled()
    expect(mocks.markRead).not.toHaveBeenCalled()
  })

  it('opens the morning briefing on HQ’s Today tab and closes the item', async () => {
    await runPulseBellAction(bellItem('hq-briefing', null), 'open')
    expect(mocks.openHqScreen).toHaveBeenCalledWith('today')
    expect(mocks.markDone).toHaveBeenCalledWith('item-1', 'open')
  })

  it('opens the deferred sessions on HQ’s Agents tab', async () => {
    await runPulseBellAction(bellItem('hq-deferred', null), 'open')
    expect(mocks.openHqScreen).toHaveBeenCalledWith('agents')
  })

  it('launches or dismisses a handoff through its offer, which closes the item itself', async () => {
    await runPulseBellAction(bellItem('handoff', 'offer-1'), 'launch')
    expect(mocks.launchClaudeHandoffOffer).toHaveBeenCalledWith('offer-1')
    await runPulseBellAction(bellItem('handoff', 'offer-1'), 'dismiss')
    expect(mocks.dismiss).toHaveBeenCalledWith('offer-1')
    expect(mocks.markDone).not.toHaveBeenCalled()
    // Why: the ref now carries the project and chat beside the offer id.
    const ref = JSON.stringify({ offerId: 'offer-2', project: 'app', sessionId: 'claude_s1' })
    await runPulseBellAction(bellItem('handoff', ref), 'launch')
    expect(mocks.launchClaudeHandoffOffer).toHaveBeenLastCalledWith('offer-2')
    await runPulseBellAction(bellItem('handoff', ref), 'dismiss')
    expect(mocks.dismiss).toHaveBeenLastCalledWith('offer-2')
  })

  it('opens a waiting agent and only marks the item read', async () => {
    const ref = JSON.stringify({ paneKey: 'tab-1:leaf-1', tabId: 'tab-1', worktreeId: 'wt-1' })
    await runPulseBellAction(bellItem('agent-waiting', ref), 'open')
    expect(mocks.activateAndRevealWorkspace).toHaveBeenCalledWith('wt-1', {
      revealInSidebar: false
    })
    expect(mocks.activateStructuredAgentSessionTab).toHaveBeenCalledWith({
      worktreeId: 'wt-1',
      tabId: 'tab-1'
    })
    expect(mocks.markRead).toHaveBeenCalledWith(['item-1'])
    expect(mocks.markDone).not.toHaveBeenCalled()
  })

  it('opens the agent that finished and closes its item', async () => {
    const ref = JSON.stringify({
      paneKey: 'structured-agent-session-claude_ab:leaf-1',
      tabId: 'structured-agent-session-claude_ab',
      worktreeId: 'wt-2'
    })
    await runPulseBellAction(bellItem('agent-finished', ref), 'open')
    expect(mocks.activateStructuredAgentSessionTab).toHaveBeenCalledWith({
      worktreeId: 'wt-2',
      tabId: 'structured-agent-session-claude_ab'
    })
    expect(mocks.markDone).toHaveBeenCalledWith('item-1', 'open')
  })

  it('opens a finished agent inside HQ when HQ is on screen, without leaving it', async () => {
    mocks.state = storeState('hq')
    const ref = JSON.stringify({
      paneKey: 'structured-agent-session-claude_ab:leaf-1',
      tabId: 'structured-agent-session-claude_ab',
      worktreeId: 'wt-2'
    })
    await runPulseBellAction(bellItem('agent-finished', ref), 'open')
    expect(rememberedHqChat()).toBe('wt-2\u0000structured-agent-session-claude_ab')
    expect(mocks.openHqScreen).toHaveBeenCalledWith('chats')
    expect(mocks.activateAndRevealWorkspace).not.toHaveBeenCalled()
    expect(mocks.markDone).toHaveBeenCalledWith('item-1', 'open')
  })

  it('leaves HQ for the project when the old HQ view is on', async () => {
    mocks.state = storeState('hq', { hqChatsView: false })
    const ref = JSON.stringify({ paneKey: 'tab-9:leaf-1', tabId: 'tab-9', worktreeId: 'wt-2' })
    await runPulseBellAction(bellItem('agent-finished', ref), 'open')
    expect(mocks.openHqScreen).not.toHaveBeenCalled()
    expect(mocks.activateAndRevealWorkspace).toHaveBeenCalled()
  })

  it('closes the finish of a chat opened in HQ as its Open would, and nothing else', async () => {
    const finish = (id: string, tabId: string, kind = 'agent-finished'): PulseInboxItem => ({
      ...bellItem(kind, JSON.stringify({ paneKey: `${tabId}:leaf-1`, tabId, worktreeId: 'wt-2' })),
      id
    })
    mocks.list.mockResolvedValueOnce([
      finish('shown', 'tab-1'),
      finish('other', 'tab-2'),
      finish('asking', 'tab-1', 'agent-waiting')
    ])
    await closeFinishedPulseBellItemsForHqChat('wt-2', 'tab-1')
    expect(mocks.markDone).toHaveBeenCalledTimes(1)
    expect(mocks.markDone).toHaveBeenCalledWith('shown', 'open')
  })

  it('switches the Claude account for a limit card, then closes it with the pressed button', async () => {
    await runPulseBellAction(bellItem('claude-limit', 'acc-b'), 'switch')
    expect(mocks.switchClaudeAccountTo).toHaveBeenCalledWith('acc-b')
    expect(mocks.markDone).toHaveBeenCalledWith('item-1', 'switch')
  })

  it('continues a limit-stopped chat on the picked subscription, then closes its item', async () => {
    const ref = JSON.stringify({ paneKey: 'p', tabId: 't', worktreeId: 'wt', sessionId: 'chat-1' })
    await runPulseBellAction(bellItem('claude-chat-limit', ref), 'continue-on:work')
    expect(mocks.continueOnSubscription).toHaveBeenCalledWith({
      sessionId: 'chat-1',
      subscriptionId: 'work'
    })
    expect(mocks.markDone).toHaveBeenCalledWith('item-1', 'continue-on:work')
  })

  it('keeps a chat-limit item open and says why when the move is refused', async () => {
    mocks.continueOnSubscription.mockResolvedValueOnce({ ok: false, reason: 'busy' })
    const ref = JSON.stringify({ paneKey: 'p', tabId: 't', worktreeId: 'wt', sessionId: 'chat-1' })
    await runPulseBellAction(bellItem('claude-chat-limit', ref), 'continue-on:work')
    expect(mocks.toastError).toHaveBeenCalledWith(expect.any(String), { description: 'busy' })
    expect(mocks.markDone).not.toHaveBeenCalled()
  })

  it('keeps the sign-in card while an agent still waits, and never says it was sent', async () => {
    const say = vi.fn()
    const item = bellItem('claude-auth-stop', null)
    mocks.continueAuthStops.mockResolvedValueOnce({ resumed: 0, waiting: 1 })
    expect(await runPulseBellAction(item, 'continue', { say })).toBe(false)
    expect(say).toHaveBeenCalledTimes(1)
    expect(mocks.toastSuccess).not.toHaveBeenCalled()
    expect(mocks.markDone).not.toHaveBeenCalled()

    // An agent refused meanwhile lives in the same row: only main, which knows the stops, closes it.
    expect(await runPulseBellAction(item, 'continue', { say })).toBe(true)
    expect(mocks.markDone).not.toHaveBeenCalled()
  })

  it('only closes an item of an unknown kind', async () => {
    await runPulseBellAction(bellItem('review', null), 'done')
    expect(mocks.markDone).toHaveBeenCalledWith('item-1', 'done')
    expect(mocks.launchClaudeHandoffOffer).not.toHaveBeenCalled()
    expect(mocks.switchClaudeAccountTo).not.toHaveBeenCalled()
  })
})

describe('Slack request bell items', () => {
  it('runs the answer on the request and leaves closing to main', async () => {
    await runPulseBellAction(
      bellItem('slack-request', JSON.stringify({ id: 'D1:2', kind: 'do' })),
      'slack-skip'
    )
    expect(runHqSlackRequestAction).toHaveBeenCalledWith('D1:2', 'slack-skip')
    expect(mocks.markRead).toHaveBeenCalledWith(['item-1'])
    expect(mocks.markDone).not.toHaveBeenCalled()
  })
})

it('an action that failed says why and leaves its item', async () => {
  const say = vi.fn()
  mocks.markDone.mockClear()
  mocks.switchClaudeAccountTo.mockResolvedValueOnce('signed out')
  expect(await runPulseBellAction(bellItem('claude-limit', 'a-2'), 'switch', { say })).toBe(false)
  mocks.launchClaudeHandoffOffer.mockResolvedValueOnce('no workspace')
  const offer = bellItem('handoff', 'offer-1')
  expect(await runPulseBellAction(offer, 'launch', { say })).toBe(false)
  expect(say.mock.calls).toEqual([['signed out'], ['no workspace']])
  expect(mocks.markDone).not.toHaveBeenCalled()
})
