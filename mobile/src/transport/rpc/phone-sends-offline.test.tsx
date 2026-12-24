// The taps whose own code could still let a send out late, call it lost, or drop its reason.
import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 }
}))
vi.mock('../../platform/clipboard/clipboard', () => ({ useClipboardWriter: () => ({}) }))
vi.mock('../../platform/external-links/external-link', () => ({
  canOpenExternalLink: () => true,
  openExternalLink: async () => true
}))
vi.mock('../../worktree/execution-hosts/use-route-capability', () => ({
  useRouteCapability: () => true
}))
vi.mock('../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
}))

import {
  AGENT_LAUNCH_REPLAY_REQUIRED_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_RUNTIME_CAPABILITY
} from '../../../../src/shared/agent-launch/contracts/agent-launch-runtime-capability'
import { agentSessionFailureWords } from '../../../../src/shared/agent-session/failures/agent-session-failure-words'
import type { AgentJournalRenderItem } from '../../../../src/shared/agent-session/journal/agent-session-journal-types'
import { publishHostBots } from '../../bots/core/host-bot-store'
import { phoneBotSchema } from '../../bots/core/host-bots-operations'
import { useMobileBrowserPagePrompts } from '../../browser/page-interaction/use-mobile-browser-page-prompts'
import { createWorktreeWithNameRetry } from '../../new-workspace/creation/worktree-create-retry'
import { launchAgentInExistingWorkspace } from '../../session/agent-launch/mobile-existing-agent-launch'
import { useMobileNativeChatUsageLimit } from '../../session/native-chat/status/use-mobile-native-chat-usage-limit'
import {
  MobileBotCardHostContext,
  MobileBotCardSendContext
} from '../../session/native-chat/transcript/bot-cards/mobile-bot-card-host'
import { useMobileBotOfferAnswer } from '../../session/native-chat/transcript/bot-cards/use-mobile-bot-offer-answer'
import { createOfflineRpcClient } from '../../test-support/offline-rpc-client'
import { SEND_OFFLINE } from './phone-send-policy'

const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)))

let tree: ReactTestRenderer | null = null
/** Runs `use` inside a mounted component; the returned reader gives its latest result. */
async function mount<T>(
  use: () => T,
  wrap: (child: ReturnType<typeof createElement>) => ReturnType<typeof createElement> = (child) =>
    child
): Promise<() => T> {
  const seen: T[] = []
  const Harness = () => {
    seen.push(use())
    return null
  }
  await act(async () => {
    tree = create(wrap(createElement(Harness)))
  })
  return () => seen.at(-1)!
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'log').mockImplementation(() => {})
})
afterEach(() => {
  act(() => tree?.unmount())
  tree = null
  vi.useRealTimers()
})

const launch = (client: Parameters<typeof launchAgentInExistingWorkspace>[0]['client']) =>
  launchAgentInExistingWorkspace({
    client,
    hostCapabilities: [
      AGENT_LAUNCH_RUNTIME_CAPABILITY,
      AGENT_LAUNCH_REPLAY_REQUIRED_RUNTIME_CAPABILITY
    ],
    agent: 'claude',
    worktreeId: 'wt-1'
  } as Parameters<typeof launchAgentInExistingWorkspace>[0])

it('an agent launched without a link says nothing started, and never starts later', async () => {
  const { client, sent, reconnect } = createOfflineRpcClient()
  const outcome = launch(client)
  await settle()
  reconnect()
  expect(await outcome).toEqual({ kind: 'failed', message: SEND_OFFLINE })
  await settle()
  expect(sent).toEqual([])
})

it('a launch whose answer was lost stays unconfirmed, though the link is still down', async () => {
  const { client, sent, reconnect, drop } = createOfflineRpcClient()
  reconnect()
  const outcome = launch(client)
  await settle()
  drop()
  await vi.advanceTimersByTimeAsync(30_000)
  expect((await outcome).kind).toBe('unknown')
  expect(sent).toHaveLength(1)
})

it('a workspace asked for without a link is refused before it waits for the host', async () => {
  const { client, sent, reconnect } = createOfflineRpcClient()
  const support = Promise.withResolvers<{ dedupeTtlMs: number }>()
  const outcome = createWorktreeWithNameRetry({
    client,
    baseName: 'feature',
    buildParams: (name) => ({ repo: 'id:repo-1', name }),
    worktreeCreateIdempotency: support.promise
  })
  reconnect()
  support.resolve({ dedupeTtlMs: 60_000 })
  await settle()
  expect(sent).toEqual([])
  expect(await outcome).toEqual({ error: SEND_OFFLINE })
})

it('a card whose answer never left says why at once and reopens when the link is back', async () => {
  const bot = phoneBotSchema.parse({
    id: 'bot-1',
    name: 'Helper',
    folder: 'helper',
    folderWorkspaceId: 'folder-1',
    avatar: null,
    paused: false,
    agent: 'claude',
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null
  })
  const link = createOfflineRpcClient((method) => {
    if (method === 'bots.update') {
      // The claim lands, then the link goes before the answer itself.
      queueMicrotask(() => queueMicrotask(link.drop))
    }
    return { bot }
  })
  link.reconnect()
  publishHostBots('host-1', { bots: [bot], hideBotCreated: false })
  const card = await mount(
    () => useMobileBotOfferAnswer(bot.id, 'card-1'),
    (child) =>
      createElement(
        MobileBotCardHostContext.Provider,
        { value: { client: link.client, hostKey: 'host-1' } as never },
        createElement(
          MobileBotCardSendContext.Provider,
          { value: { typed: async () => false, sessionId: 'session-1' } },
          child
        )
      )
  )
  await act(async () => card().send('Add it', ['one']))
  await settle()
  expect(card().error).toBe(SEND_OFFLINE)
  expect(link.sent.map(({ method }) => method)).toEqual(['bots.update'])

  link.reconnect()
  await settle()
  expect(link.sent.slice(1)).toEqual([
    {
      method: 'bots.update',
      params: { botId: bot.id, updates: { offerAnswer: { cardId: 'card-1', release: 'sent' } } }
    }
  ])
})

it('a page prompt declined without a link stays open with its reason', async () => {
  const { client, sent, reconnect } = createOfflineRpcClient(() => ({ result: 'answered' }))
  const onToast = vi.fn()
  const prompts = await mount(() => useMobileBrowserPagePrompts({ client, onToast }))
  const request = { requestId: 'ask-1', kind: 'site-permission', details: {} }
  act(() => void prompts().handlePageEvent({ type: 'pagePrompt', request }))
  await act(async () => prompts().answer('deny'))
  expect(prompts().prompt).toMatchObject({ pending: false, error: SEND_OFFLINE })

  reconnect()
  await settle()
  expect(sent).toEqual([])
  await act(async () => prompts().answer('deny'))
  expect(sent.map(({ method }) => method)).toEqual(['browser.pagePromptAnswer'])
  expect(prompts().prompt).toBeNull()
})

it('Continue after a usage limit says why without a link and does not continue the chat later', async () => {
  const turnScope = { kind: 'turn', turnItemId: 'turn-1' } as const
  const items: AgentJournalRenderItem[] = [
    {
      itemId: 'usage-limit',
      revision: 1,
      sequence: 2,
      observedAt: 1500,
      turnScope,
      body: {
        kind: 'status',
        tone: 'warning',
        ...agentSessionFailureWords(
          { kind: 'usageLimitReached', usageLimit: { window: 'session', resetsAt: 9000 } },
          { surface: 'row', agentName: 'Claude' }
        )
      }
    }
  ]
  const { client, reconnect } = createOfflineRpcClient()
  const send = vi.fn(async () => ({}) as never)
  const onSendError = vi.fn()
  const journal = {
    items,
    submissions: [],
    latestTurn: {
      itemId: 'turn-1',
      observedAt: 1000,
      turn: { turnId: 'turn-1', state: 'completed', outcome: 'failure', completedAt: 1500 }
    } as const
  }
  const turn = { busy: false, send }
  const chat = {
    client,
    sessionId: 'session-1',
    enabled: true,
    connected: true,
    hostSupport: null,
    onSendError
  }
  const limit = await mount(() => useMobileNativeChatUsageLimit(chat, journal, turn))
  act(() => limit()!.continueNow())
  expect(onSendError).toHaveBeenCalledExactlyOnceWith(SEND_OFFLINE)
  reconnect()
  await settle()
  expect(send).not.toHaveBeenCalled()
  act(() => limit()!.continueNow())
  expect(send).toHaveBeenCalledOnce()
})
