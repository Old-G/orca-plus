// Custom build (claude-limit-guard): remembers Claude agents that stopped on a usage limit — terminals
// through the StopFailure hook, native chats through their stream frames — and nudges only those
// (Esc + a continue prompt) once another account is active or the limit lifted.
import { join } from 'node:path'
import { app, BrowserWindow, ipcMain } from 'electron'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { RateLimitService } from '../rate-limits/service/rate-limit-service'
import { agentHookServer } from '../agent-hooks/server/agent-hook-server'
import { normalizeClaudeRuntimeSelection } from '../claude-accounts/selection/runtime-selection'
import type { ClaudeHandoffOffers } from '../claude-handoff/claude-handoff-offers'
import {
  hasClaudeTranscript,
  nativeChatOnOtherAccount,
  nativeChatWorktreeId,
  resumeNativeChat,
  resumeNativeChatOnRoutedAccount,
  routedClaudeConfigDir
} from '../claude-limit-guard/claude-chat-resume'
import { createClaudeLimitStops } from '../claude-limit-guard/claude-limit-stops'
import { probeClaudeNetworkLink } from '../claude-limit-guard/claude-network-link-probe'
import { resumeTerminal } from '../claude-limit-guard/claude-terminal-nudge'
import {
  claudeTerminalAccountId,
  moveClaudeTerminalToActiveAccount
} from '../claude-limit-guard/claude-terminal-account-follow'
import {
  createClaudeRejectedSignIns,
  createClaudeRejectedSignInsFile
} from '../claude-limit-guard/claude-rejected-sign-ins'
import { createClaudeNetworkStopsFile } from '../claude-limit-guard/claude-network-stops-file'
import { setClaudeNativeFrameListener } from '../claude-limit-guard/claude-native-frame-tap'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { mainProcessState } from '../startup/main-process-state'
import {
  claudeLimitStopIsAuth,
  claudeLimitStopTabId,
  claudeLimitsAccountId,
  describeClaudeAccount,
  type ClaudeLimitStoppedAgent
} from '../../shared/claude-limit-guard'
import { claudeAuthStopBellItems, PULSE_BELL_KIND } from '../../shared/pulse-bell'
import {
  claudeChatSubscriptionIdOf,
  continueChatOnSubscription,
  limitStoppedChatItems,
  type ClaudeChatLimitContinueDeps
} from '../claude-limit-guard/claude-chat-limit-continue'
import { prepareClaudeSubscriptionHome } from '../claude-subscriptions/claude-subscription-home'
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

let stoppedNow: () => ClaudeLimitStoppedAgent[] = () => []

/** Custom build (hq-handoff-auto): the agents stopped on a limit or a rejected sign-in now. */
export function claudeLimitStoppedNow(): ClaudeLimitStoppedAgent[] {
  return stoppedNow()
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
  const syncChatBell = (current: ClaudeLimitStoppedAgent[]): void => {
    const authStops = current.filter(claudeLimitStopIsAuth)
    try {
      runtime.pulseSyncInboxKind(
        PULSE_BELL_KIND.claudeChatLimit,
        limitStoppedChatItems(chats, current)
      )
      runtime.pulseSyncInboxKind(
        PULSE_BELL_KIND.claudeAuthStop,
        claudeAuthStopBellItems(authStops, signIns.list(), accountName)
      )
    } catch (error) {
      console.warn('[claude-limit-guard] chat limit bell sync failed:', error)
    }
  }
  const accountName = (accountId: string | null): string => {
    const accounts = store.getSettings().claudeManagedAccounts
    const account = accounts.find((entry) => entry.id === accountId)
    return account ? describeClaudeAccount(accounts, account) : 'System default'
  }
  const signIns = createClaudeRejectedSignIns({
    signedInAt: (accountId) =>
      accountId === null
        ? null
        : store.getSettings().claudeManagedAccounts.find((entry) => entry.id === accountId)
            ?.lastAuthenticatedAt,
    file: createClaudeRejectedSignInsFile(
      join(app.getPath('userData'), 'claude-rejected-sign-ins.json')
    ),
    onChanged: () => {
      broadcast('claudeLimitGuard:rejectedSignInsChanged', signIns.list())
      syncChatBell(stops.list())
    }
  })
  const stops = createClaudeLimitStops({
    now: Date.now,
    activeAccountId,
    resumeTerminal: (paneKey, prompt) => resumeTerminal(runtime, paneKey, prompt),
    terminalAccountId: (paneKey) => claudeTerminalAccountId(runtime, paneKey, activeAccountId()),
    terminalIsOpen: (paneKey) => runtime.getTerminalHandleForPaneKey(paneKey) !== null,
    scheduleLateFollow: (step) => runStepAfter(LATE_FOLLOW_DELAY_MS, step),
    onSignInRejected: (accountId, at) => signIns.reject(accountId, at, activeAccountId()),
    onSignInAnswered: (accountId) => signIns.answered(accountId, Date.now()),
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
    signIns.switchedTo(next)
    void (async () => {
      await delay(SWITCH_SETTLE_MS)
      await mainProcessState.core.claudeRuntimeAuth?.syncForCurrentSelection()
      if (activeAccountId() === next) {
        console.log('[claude-limit-guard]', `active account → ${next ?? 'system default'}`)
        await stops.onAccountChanged(next)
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
  ipcMain.handle('claudeLimitGuard:continueAuthStops', async () => {
    signIns.clear()
    // Why: rewrites the CLI sign-in from the selected account, in case it was the stale one.
    await mainProcessState.core.claudeRuntimeAuth
      ?.syncForCurrentSelection()
      .catch((error: unknown) => console.warn('[claude-limit-guard] re-sync failed:', error))
    const resumed = await stops.resumeAuthStops()
    console.log('[claude-limit-guard]', `continue after sign-in fix: ${resumed} agent(s)`)
    return { resumed }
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
