// Custom build (claude-limit-guard): remembers Claude agents that stopped on a usage limit — terminals
// through the StopFailure hook, native chats through their stream frames — and nudges only those
// (Esc + a continue prompt) once another account is active or the limit lifted.
import { join } from 'node:path'
import { app, BrowserWindow, ipcMain } from 'electron'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { RateLimitService } from '../rate-limits/service/rate-limit-service'
import { agentHookServer } from '../agent-hooks/server/agent-hook-server'
import { claudeSelectionRunsWithoutOwner } from '../claude-accounts/selection/claude-account-selection'
import { normalizeClaudeRuntimeSelection } from '../claude-accounts/selection/runtime-selection'
import type { ClaudeHandoffOffers } from '../claude-handoff/claude-handoff-offers'
import { createClaudeLimitStops } from '../claude-limit-guard/claude-limit-stops'
import { probeClaudeNetworkLink } from '../claude-limit-guard/claude-network-link-probe'
import { resumeTerminal } from '../claude-limit-guard/claude-terminal-nudge'
import {
  claudeTerminalAccountId,
  claudeTerminalHoldsDraft,
  moveClaudeTerminalToActiveAccount
} from '../claude-limit-guard/claude-terminal-account-follow'
import {
  createClaudeRejectedSignIns,
  createClaudeRejectedSignInsFile,
  publishClaudeRejectedSignIns
} from '../claude-limit-guard/claude-rejected-sign-ins'
import { publishClaudeStoppedFolders } from '../claude-limit-guard/claude-stopped-folders'
import { createClaudeAuthStopCard } from '../claude-limit-guard/claude-auth-stop-card'
import { createClaudeNetworkStopsFile } from '../claude-limit-guard/claude-network-stops-file'
import { setClaudeNativeFrameListener } from '../claude-limit-guard/claude-native-frame-tap'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { readStructuredSessionGateFacts } from '../runtime/orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host'
import { mintAgentSessionOperationId } from '../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { sendAgentTurn } from '../runtime/orchestration/turn-delivery/send-agent-turn'
import { mainProcessState } from '../startup/main-process-state'
import {
  CLAUDE_LIMIT_CONTINUE_PROMPT,
  claudeLimitStopIsAuth,
  claudeLimitStopOnBaseSignIn,
  claudeLimitStopTabId,
  claudeLimitsAccountId,
  describeClaudeAccount,
  type ClaudeLimitStoppedAgent
} from '../../shared/claude-limit-guard'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { PULSE_BELL_KIND } from '../../shared/pulse-bell'
import {
  claudeChatSubscriptionIdOf,
  continueChatOnSubscription,
  limitStoppedChatItems,
  type ClaudeChatLimitContinueDeps
} from '../claude-limit-guard/claude-chat-limit-continue'
import { prepareClaudeSubscriptionHome } from '../claude-subscriptions/claude-subscription-home'
import { resolveSessionFilePath } from '../native-chat/session-file-resolver'
import { moveClaudeChatToRoutedAccount } from '../claude-limit-guard/claude-chat-account-follow'
import { claudeSessionIdOf } from '../claude-handoff/claude-handoff-profile-files'
import { claudeChatLaunchHome } from '../claude-limit-guard/claude-chat-launch-homes'
import { claudeAccountIdOfHome } from '../claude-limit-guard/claude-chat-home-account'
import { checkConnectorGapAfterSwitch } from '../claude-accounts/claude-connector-gap'

// Why: a switch republishes the account pointer; a nudge sent first would run on the old account.
const SWITCH_SETTLE_MS = 3_000
// Custom build (network auto-continue): a timer that fires a hair late still finds its stop due.
const NETWORK_TICK_SLACK_MS = 1_000
// Why: the refused turn must end first; a chat still in it takes no prompt.
const LATE_FOLLOW_DELAY_MS = 5_000

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function runStepAfter(delayMs: number, step: () => Promise<void>): void {
  setTimeout(() => {
    step().catch((error: unknown) =>
      console.warn('[claude-limit-guard] delayed nudge failed:', error)
    )
  }, delayMs).unref()
}

function broadcast(
  channel: 'claudeLimitGuard:stopsChanged' | 'claudeLimitGuard:rejectedSignInsChanged',
  payload: unknown
): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      window.webContents.send(channel, payload)
    }
  }
}

async function resumeNativeChat(
  sessionId: string,
  prompt: string = CLAUDE_LIMIT_CONTINUE_PROMPT
): Promise<boolean> {
  const host = getStructuredAgentSessionHost()
  const fence = host?.deps.store.getRecord(sessionId)?.lease.runtimeFence
  const gate = await readStructuredSessionGateFacts(sessionId)
  // Why: a running turn means someone already resumed it; an unattached session cannot take input.
  if (!host || !fence || !gate || gate.turnRunning) {
    return false
  }
  const body: AgentJournalMessageItem = {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: prompt }]
  }
  const outcome = await sendAgentTurn({
    kind: 'structured-session',
    host,
    sessionId,
    callerKey: `trusted-local:claude-limit-guard:${sessionId}`,
    turn: {
      body,
      operationId: mintAgentSessionOperationId(Date.now()),
      expectedRuntimeFence: fence,
      delivery: 'now'
    }
  })
  return outcome.kind !== 'refused'
}

async function hasClaudeTranscript(input: {
  providerSessionId: string
  claudeProjectsDir: string
}): Promise<boolean> {
  return (
    (await resolveSessionFilePath('claude', input.providerSessionId, {
      claudeProjectsDir: input.claudeProjectsDir
    })) !== null
  )
}

async function routedClaudeConfigDir(): Promise<string | null> {
  return (
    (await mainProcessState.core.claudeRuntimeAuth?.prepareForClaudeLaunch())?.configDir ?? null
  )
}

async function nativeChatOnOtherAccount(sessionId: string): Promise<boolean> {
  const live = claudeChatLaunchHome(sessionId)
  const routed = live === undefined ? null : await routedClaudeConfigDir()
  return routed !== null && live !== routed
}

/** Moves the chat to the account launches run in now, then sends the continue prompt. */
async function resumeNativeChatOnRoutedAccount(
  sessionId: string,
  prompt?: string
): Promise<boolean> {
  const host = getStructuredAgentSessionHost()
  if (host) {
    await moveClaudeChatToRoutedAccount(
      {
        getRecord: (id) => host.deps.store.getRecord(id),
        routedConfigDir: routedClaudeConfigDir,
        launchHome: claudeChatLaunchHome,
        switchAccountHome: host.lifetime.switchAccountHome,
        hasTranscript: hasClaudeTranscript,
        log: (message) => console.log('[claude-limit-guard]', message)
      },
      sessionId
    )
  }
  return resumeNativeChat(sessionId, prompt)
}

function nativeChatWorktreeId(sessionId: string): string | null {
  const tabs = getStructuredAgentSessionHost()?.tabs.listSessionTabs() ?? []
  return tabs.find((tab) => tab.sessionId === sessionId)?.workspaceId ?? null
}

function createAccountSignIns(store: Store, onChanged: () => void) {
  const accounts = () => store.getSettings().claudeManagedAccounts
  const find = (accountId: string | null) => accounts().find((entry) => entry.id === accountId)
  return {
    accountName: (accountId: string | null): string => {
      const account = find(accountId)
      return account ? describeClaudeAccount(accounts(), account) : 'System default'
    },
    signIns: createClaudeRejectedSignIns({
      signedInAt: (accountId) => (accountId === null ? null : find(accountId)?.lastAuthenticatedAt),
      file: createClaudeRejectedSignInsFile(
        join(app.getPath('userData'), 'claude-rejected-sign-ins.json')
      ),
      onChanged
    })
  }
}

let stoppedNow: () => ClaudeLimitStoppedAgent[] = () => []

/** Custom build (hq-handoff-auto): the agents stopped on a limit or a rejected sign-in now. */
export function claudeLimitStoppedNow(): ClaudeLimitStoppedAgent[] {
  return stoppedNow()
}

/** Folders of this machine that a switch without the owner would continue agents in. */
async function stoppedClaudeFolders(
  runtime: OrcaRuntimeService,
  stops: readonly ClaudeLimitStoppedAgent[]
): Promise<string[]> {
  const folders = await Promise.all(
    stops
      .filter((stop) => claudeLimitStopOnBaseSignIn(stop) && !stop.denied)
      .map(async (stop) => {
        const chat =
          stop.kind === 'native-chat'
            ? getStructuredAgentSessionHost()?.deps.store.getRecord(stop.key)
            : null
        if (chat?.launchDirectory) {
          return chat.launchDirectory
        }
        const workspaceId = chat?.location.workspaceId ?? stop.worktreeId
        // Why null: an agent whose workspace is gone, or on another host, does not continue here.
        const target = workspaceId
          ? await runtime.parts.commands
              .resolveRuntimeFileTarget(`id:${workspaceId}`)
              .catch(() => null)
          : null
        return target?.executionHostId === LOCAL_EXECUTION_HOST_ID ? target.worktree.path : null
      })
  )
  return [...new Set(folders.filter((folder) => folder !== null))]
}

export function registerClaudeLimitGuardHandlers(
  store: Store,
  runtime: OrcaRuntimeService,
  rateLimits: RateLimitService,
  handoffs: Pick<ClaudeHandoffOffers, 'checkStoppedSession'>
): void {
  const activeAccountId = (): string | null =>
    normalizeClaudeRuntimeSelection(store.getSettings()).host
  // Custom build (claude-subscriptions): a stopped chat can continue on another subscription.
  const chats: ClaudeChatLimitContinueDeps = {
    settings: () => store.getSettings(),
    baseConfigDir: () =>
      mainProcessState.core.claudeAccounts?.getRuntimeConfigDir({ runtime: 'host' }) ?? null,
    getRecord: (sessionId) =>
      getStructuredAgentSessionHost()?.deps.store.getRecord(sessionId) ?? null
  }
  const { signIns, accountName } = createAccountSignIns(store, () => {
    broadcast('claudeLimitGuard:rejectedSignInsChanged', signIns.list())
    syncChatBell(stops.list())
  })
  publishClaudeRejectedSignIns(() => signIns.list())
  const authStopCard = createClaudeAuthStopCard({
    isOpen: () =>
      runtime.pulseListInbox(false, { kind: PULSE_BELL_KIND.claudeAuthStop }).length > 0,
    accountName
  })
  const syncChatBell = (current: ClaudeLimitStoppedAgent[]): void => {
    const authStops = current.filter(claudeLimitStopIsAuth)
    try {
      runtime.pulseSyncInboxKind(
        PULSE_BELL_KIND.claudeChatLimit,
        limitStoppedChatItems(chats, current)
      )
      runtime.pulseSyncInboxKind(
        PULSE_BELL_KIND.claudeAuthStop,
        authStopCard(authStops, signIns.list())
      )
    } catch (error) {
      console.warn('[claude-limit-guard] chat limit bell sync failed:', error)
    }
  }
  const stops = createClaudeLimitStops({
    now: Date.now,
    activeAccountId,
    resumeTerminal: (paneKey, prompt, inputIsFree) =>
      resumeTerminal(runtime, paneKey, prompt, inputIsFree),
    terminalAccountId: (paneKey) => claudeTerminalAccountId(runtime, paneKey, activeAccountId()),
    terminalHoldsDraft: (paneKey) => claudeTerminalHoldsDraft(runtime, paneKey),
    terminalIsOpen: (paneKey) =>
      runtime.parts.records.getTerminalHandleForPaneKey(paneKey) !== null,
    onSignInRejected: (accountId, at) => signIns.reject(accountId, at, activeAccountId()),
    onSignInAnswered: (accountId) => signIns.answered(accountId, Date.now()),
    scheduleLateFollow: (step) => runStepAfter(LATE_FOLLOW_DELAY_MS, step),
    moveTerminal: (paneKey) =>
      moveClaudeTerminalToActiveAccount(
        runtime,
        paneKey,
        store.getSettings().claudeAccountSwitchRunningSessions !== 'keep',
        (message) => console.log('[claude-limit-guard]', message)
      ),
    resumeNativeChat: resumeNativeChatOnRoutedAccount,
    nativeChatSubscription: (sessionId) => claudeChatSubscriptionIdOf(chats, sessionId),
    nativeChatOnOtherAccount,
    nativeChatAccountId: (sessionId) => {
      const home = claudeChatLaunchHome(sessionId)
      return home === undefined ? undefined : claudeAccountIdOfHome(home, chats.baseConfigDir())
    },
    onChanged: (current) => {
      broadcast('claudeLimitGuard:stopsChanged', current)
      syncChatBell(current)
    },
    checkHandoff: async (stop) => {
      const sessionId = stop.kind === 'native-chat' ? stop.key : stop.sessionId
      // Why: a native chat's tab may have been unknown at the stop and restored since.
      const worktreeId = stop.worktreeId ?? (sessionId ? nativeChatWorktreeId(sessionId) : null)
      // Why: a native stop carries Orca's chat id; the handoff is named by Claude's.
      const claudeSessionId =
        stop.kind === 'native-chat' ? claudeSessionIdOf(chats.getRecord(stop.key)) : sessionId
      return claudeSessionId && worktreeId
        ? handoffs.checkStoppedSession(
            worktreeId,
            claudeSessionId,
            stop.stoppedAt,
            claudeLimitStopTabId(stop)
          )
        : false
    },
    networkContinueEnabled: () => store.getSettings().claudeNetworkAutoContinue !== false,
    scheduleNetworkTick: (delayMs) =>
      runStepAfter(delayMs + NETWORK_TICK_SLACK_MS, () => stops.onNetworkTick()),
    networkLink: {
      probe: () => probeClaudeNetworkLink(),
      scheduleProbe: (delayMs) => runStepAfter(delayMs, () => stops.onNetworkProbe())
    },
    networkStopsFile: createClaudeNetworkStopsFile(
      join(app.getPath('userData'), 'claude-network-stops.json')
    ),
    log: (message) => console.log('[claude-limit-guard]', message)
  })

  stoppedNow = () => stops.list()
  publishClaudeStoppedFolders(() => stoppedClaudeFolders(runtime, stops.list()))
  agentHookServer.subscribeEnrichedStatus((event) => stops.onHookStatus(event))
  setClaudeNativeFrameListener((sessionId, frame) =>
    stops.onNativeFrame(sessionId, nativeChatWorktreeId(sessionId), frame)
  )

  let lastActive = activeAccountId()
  // Custom build (claude-connector-gap): the folder chats ran in before a switch.
  let lastDir: string | null = null
  void routedClaudeConfigDir().then((dir) => (lastDir = dir))
  store.onSettingsChanged((_updates, settings) => {
    signIns.refresh()
    const next = normalizeClaudeRuntimeSelection(settings).host
    if (next === lastActive) {
      return
    }
    lastActive = next
    // Why here: true only while the selection is being saved.
    const withoutOwner = claudeSelectionRunsWithoutOwner()
    signIns.switchedTo(next, Date.now())
    void (async () => {
      await delay(SWITCH_SETTLE_MS)
      await mainProcessState.core.claudeRuntimeAuth?.syncForCurrentSelection()
      if (activeAccountId() === next) {
        console.log('[claude-limit-guard]', `active account → ${next ?? 'system default'}`)
        await stops.onAccountChanged(next, { withoutOwner })
        const [previousDir, nextDir] = [lastDir, await routedClaudeConfigDir()]
        lastDir = nextDir
        if (previousDir && nextDir) {
          // Why: the selection, not lastDir — a newer switch changes it at once (Codex P2, 04.11).
          await checkConnectorGapAfterSwitch(
            runtime,
            previousDir,
            nextDir,
            () => activeAccountId() === next
          )
        }
      }
    })().catch((error: unknown) => console.warn('[claude-limit-guard] resume failed:', error))
  })

  // Why: upstream (#55193) publishes the reading with its revision; the state is under rateLimits.
  rateLimits.onStateChange(({ rateLimits: state }) => {
    const accountId = state.claude ? claudeLimitsAccountId(state.claude) : undefined
    // Why: only a reading that names the account it came from may lift that account's stops.
    if (!state.claude || accountId === undefined || accountId !== activeAccountId()) {
      return
    }
    void stops.onActiveUsage(accountId, state.claude)
  })

  ipcMain.handle('claudeLimitGuard:list', () => stops.list())
  ipcMain.handle('claudeLimitGuard:rejectedSignIns', () => signIns.list())
  ipcMain.handle(
    'claudeLimitGuard:switchTargets',
    async () => (await mainProcessState.core.claudeAccounts?.automaticSwitchTargets()) ?? {}
  )
  ipcMain.handle('claudeLimitGuard:continueAuthStops', async () => {
    signIns.clear()
    // Why: rewrites the CLI sign-in from the selected account, in case it was the stale one.
    await mainProcessState.core.claudeRuntimeAuth
      ?.syncForCurrentSelection()
      .catch((error: unknown) => console.warn('[claude-limit-guard] re-sync failed:', error))
    const outcome = await stops.resumeAuthStops()
    console.log(
      '[claude-limit-guard]',
      `continue after sign-in fix: ${outcome.resumed} agent(s), ${outcome.waiting} still waiting`
    )
    syncChatBell(stops.list())
    return outcome
  })
  signIns.refresh()
  // Why: limit stops live in memory, so items the last run left open are stale.
  syncChatBell([])
  ipcMain.handle(
    'claudeLimitGuard:continueOnSubscription',
    async (_event, args: { sessionId?: unknown; subscriptionId?: unknown }) => {
      const host = getStructuredAgentSessionHost()
      if (!host || typeof args?.sessionId !== 'string' || typeof args.subscriptionId !== 'string') {
        return { ok: false, reason: 'missing' }
      }
      return continueChatOnSubscription(
        {
          ...chats,
          switchAccountHome: host.lifetime.switchAccountHome,
          prepareHome: prepareClaudeSubscriptionHome,
          hasTranscript: hasClaudeTranscript,
          forgetStop: (sessionId) => stops.forgetNativeChat(sessionId),
          resume: resumeNativeChat
        },
        args.sessionId,
        args.subscriptionId
      )
    }
  )
}
