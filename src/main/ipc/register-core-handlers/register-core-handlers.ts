import { app } from 'electron'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { registerAppHandlers } from '../app'
import { registerBunAotRuntimeHandlers } from '../bun-aot-runtime'
import { registerWslDistroUnregisteredHandler } from '../wsl/wsl-distro-unregistered-handler'
import { canCreateWslHostService } from '../wsl/wsl-host-service-availability'
import { registerNonWindowsWslIpcStubs } from '../wsl/non-windows-wsl-ipc-stubs'
import { installProjectRuntimeGitRouter } from '../../workspaces/execution-host/project-runtime-git-router'
import type { Store } from '../../persistence/loading-store/store'
import { resolveDesktopAuthorizedPath } from '../filesystem/access/local-file-access-resolution'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { StatsCollector } from '../../stats/collector'
import { registerFilesystemHandlers } from '../filesystem/filesystem'
import type { CommitMessageAgentEnvironmentResolvers } from '../../text-generation/execution/commit-message-agent-environment'
import { registerFilesystemWatcherHandlers } from '../filesystem/watchers/filesystem-watcher-handlers'
import { registerLspHandlers } from '../lsp'
import { registerClaudeIdeIntegration } from '../../claude-ide/claude-ide-integration'
import { registerGitHubHandlers } from '../source-control/github'
import { registerLazyGitLabHandlers } from '../source-control/lazy-gitlab-handlers'
import { registerLazyLinearHandlers } from '../linear/lazy-linear-handlers'
import { registerLazyJiraHandlers } from '../jira/lazy-jira-handlers'
import { registerClickUpHandlers } from '../clickup'
import { registerSlackHandlers } from '../slack'
import { registerClaudeHandoffHandlers } from '../claude-handoff'
import { registerClaudeLimitGuardHandlers } from '../claude-limit-guard'
import { registerClaudeBackgroundPause } from '../claude-background-pause'
import { registerClaudeSubscriptionHandlers } from '../claude-subscriptions'
import { registerStrataHandlers } from '../strata'
import { registerHqRosterSync } from '../../hq-roster-sync/register-hq-roster-sync'
import { registerHqGroupChatHandlers } from '../../hq-group-chat/register-hq-group-chat'
import { registerHqProjectPagesHandlers } from '../../hq-project-pages/register-hq-project-pages'
import { startHqMorningBriefing } from '../../hq-today/hq-morning-briefing'
import { startClaudeAuxTranscriptSweep } from '../../claude/transcripts/claude-aux-transcript-sweep'
import { claudeProfileHistoryDirs } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { registerHqPulseMirror } from '../../hq-pulse-mirror/register-hq-pulse-mirror'
import { registerPulseBell } from '../../orca-plus/pulse-bell/register-pulse-bell'
import { registerThemeAuto } from '../../orca-plus/theme-auto/theme-auto'
import { registerHqJournal } from '../../hq-journal/register-hq-journal'
import { registerSecretPut } from '../../secret-put/register-secret-put'
import { setTrustedSecretPutWebContentsId } from '../../secret-put/secret-put-window-bridge'
import { registerChatCloseWorktreeSweep } from '../../orca-plus/worktree-sweep/register-chat-close-worktree-sweep'
import { registerHqRouting } from '../../hq-routing/register-hq-routing'
import { registerOutgoingApproval } from '../../orca-plus/outgoing-approval/register-outgoing-approval'
import { registerWebPush } from '../../orca-plus/web-push/register-web-push'
import { registerLazyCrashReportingHandlers } from '../crash-reporting/lazy-crash-reporting-handlers'
import { registerStatsHandlers } from '../stats'
import { registerLazyRateLimitHandlers } from '../lazy-rate-limits-handlers'
import { registerRuntimeHandlers } from '../runtime'
import { registerRuntimeHostHandlers } from './runtime-host-handler-registration'
import { registerLazyEphemeralVmHandlers } from '../ephemeral-vm/lazy-ephemeral-vm-handlers'
import { registerLazyAiVaultHandlers } from '../ai-vault/lazy-ai-vault-handlers'
import { folderWorkspacePathsFromList } from '../../ai-vault/discovery/ai-vault-session-sources-registry'
import { registerLazyNativeChatHandlers } from '../lazy-native-chat-handlers'
import { registerLazyNativeChatFrameCaptureHandler } from '../../window/capture/lazy-native-chat-frame-capture'
import { registerNotificationHandlers } from '../notifications/notifications'
import { setAgentBrowserBridgeRef, registerBrowserHandlers } from '../browser/browser'
import { setTrustedBrowserRendererWebContentsId } from '../browser/browser-renderer-trust'
import { registerSessionHandlers } from '../session'
import { registerSettingsHandlers } from '../settings/settings'
import { installFloatingWorkspaceKeybindingSync } from '../../keybindings/floating-workspace-keybinding-sync'
import {
  registerLazySkillDeleteIpcHandlers,
  registerLazySkillsHandlers
} from '../skills/lazy-skills-handlers'
import { registerLazyWorkspacePortHandlers } from '../ports/lazy-workspace-ports-handlers'
import { registerLazyAutomationHandlers } from '../lazy-automations-handlers'
import { registerLazyKeybindingHandlers } from '../lazy-keybindings-handlers'
import { registerCustomCssHandlers } from '../custom-css'
import { registerCustomAppearanceBackgroundHandlers } from '../custom-appearance-background'
import { registerVscodeThemeHandlers } from '../vscode-themes'
import { registerTelemetryHandlers } from '../telemetry'
import { registerPluginHandlers } from '../plugins/plugins'
import { registerUIHandlers, setTrustedUIRendererWebContentsId } from '../ui'
import { registerLazyEmulatorHandlers } from '../emulator/lazy-emulator-handlers'
import { registerLazySpeechHandlers } from '../lazy-speech-handlers'
import { registerOrcaProfileHandlers } from '../profiles/orca-profiles'
import { registerLazyCodexAccountHandlers } from '../accounts/lazy-codex-accounts-handlers'
import { registerAgentHookHandlers } from '../agent-hooks/agent-hooks'
import { getPtyIdForPaneKey } from '../pty/pane/key-state'
import { registerLazyClaudeAccountHandlers } from '../accounts/lazy-claude-accounts-handlers'
import { registerUpdaterHandlers } from '../../updater/lifecycle/updater-ipc-handlers'
import { registerLazyClipboardHandlers } from '../../window/clipboard/lazy-clipboard-ipc-handlers'
import { setTrustedClipboardRendererWebContentsId } from '../../window/clipboard/clipboard-ipc-sender-trust'
import { isDashboardPopoutRenderer } from '../../window/dashboard-popout-window'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import type { CodexAccountService } from '../../codex-accounts/service'
import type { ClaudeAccountService } from '../../claude-accounts/service'
import type { AutomationService } from '../../automations/automation-service'
import type { AgentAwakeService } from '../../power/agent-awake-service'
import type { CrashReportStore } from '../../crash-reporting/reports/crash-report-store'
import type { KeybindingService } from '../../keybindings/keybinding-service'
import type { PluginService } from '../../plugins/plugin-service'
import type { PluginMarketplaceHandlerServicesSource } from '../plugins/lazy-plugin-marketplaces-ipc'
import {
  closeNotificationDismissalsBeforeRelaunch,
  type CoreHandlerLifecycleOptions
} from './core-handler-lifecycle'
import { registerLazyRareIpcHandlers } from './lazy-rare-ipc-handlers'
import { registerLazyAccountAndDiagnosticIpcHandlers } from './lazy-account-and-diagnostic-ipc-handlers'
import { registerLazySecondaryIpcHandlers } from './lazy-secondary-ipc-handlers'
import { registerLazySetupIpcHandlers } from './lazy-setup-ipc-handlers'

let registration: Promise<void> | null = null

export async function registerCoreHandlers(
  store: Store,
  runtime: OrcaRuntimeService,
  stats: StatsCollector,
  codexAccounts: CodexAccountService,
  claudeAccounts: ClaudeAccountService,
  rateLimits: RateLimitService,
  mainWindowWebContentsId: number | null = null,
  automations?: AutomationService,
  commitMessageAgentEnv?: CommitMessageAgentEnvironmentResolvers,
  agentAwakeService?: AgentAwakeService,
  crashReports?: CrashReportStore,
  keybindings?: KeybindingService,
  lifecycleOptions: CoreHandlerLifecycleOptions = {},
  pluginService?: PluginService,
  marketplaceServices?: PluginMarketplaceHandlerServicesSource
): Promise<void> {
  // macOS activation can replace the window without ending the app; refresh trusted IDs but register IPC once.
  setTrustedBrowserRendererWebContentsId(mainWindowWebContentsId)
  setTrustedClipboardRendererWebContentsId(mainWindowWebContentsId)
  setTrustedUIRendererWebContentsId(mainWindowWebContentsId)
  registerClaudeIdeIntegration(mainWindowWebContentsId)
  // Custom build (secret-put, C6): only the main window may answer a secret prompt.
  setTrustedSecretPutWebContentsId(mainWindowWebContentsId)
  setAgentBrowserBridgeRef(runtime.getAgentBrowserBridge())
  const { rendererCheckpoint } = lifecycleOptions
  if (!rendererCheckpoint) {
    throw new Error('Renderer shutdown checkpoint must be composed before core handlers')
  }
  return (registration ??= (async () => {
    registerAppHandlers(store, {
      rendererCheckpoint,
      onBeforeRelaunch: lifecycleOptions.onBeforeRelaunch,
      onRelaunchCommitted: lifecycleOptions.onRelaunchCommitted,
      onQuit: lifecycleOptions.onQuit,
      // Restart/profile switching closes these through will-quit; this callback covers relaunch exit.
      onBeforeRelaunchExit: async () => {
        // Settle both first: a failed dismissal close must not cut the cookie save short.
        const [dismissals] = await Promise.allSettled([
          closeNotificationDismissalsBeforeRelaunch(runtime),
          import('../../browser/cookies/session-restore/browser-session-cookie-save-now').then(
            ({ flushBrowserSessionCookiesBeforeExit }) => flushBrowserSessionCookiesBeforeExit()
          )
        ])
        if (dismissals.status === 'rejected') {
          throw dismissals.reason
        }
      }
    })
    registerBunAotRuntimeHandlers(store)
    registerWslDistroUnregisteredHandler()
    registerLazyRareIpcHandlers(store)
    registerLazySetupIpcHandlers(store, codexAccounts, keybindings)
    registerLazyCodexAccountHandlers(codexAccounts, () => store.getSettings())
    registerAgentHookHandlers(runtime, { getPtyIdForPaneKey })
    registerLazyClaudeAccountHandlers(claudeAccounts, (change, held) =>
      runtime.moveRunningClaudePanes(change, held)
    )
    registerLazyAccountAndDiagnosticIpcHandlers(rateLimits)
    registerLazyRateLimitHandlers(rateLimits, codexAccounts, () => store.getSettings())
    registerGitHubHandlers(store, stats, runtime)
    registerLazyGitLabHandlers(store)
    registerLazySecondaryIpcHandlers(store, stats, runtime, keybindings)
    registerLazyLinearHandlers()
    registerLazyJiraHandlers(store, commitMessageAgentEnv)
    registerClickUpHandlers()
    registerSlackHandlers(store, runtime)
    registerClaudeLimitGuardHandlers(
      store,
      runtime,
      rateLimits,
      registerClaudeHandoffHandlers(store, runtime)
    )
    // Custom build (claude-background-pause): background work holds off at 95% of the weekly limit.
    registerClaudeBackgroundPause(store, rateLimits)
    registerClaudeSubscriptionHandlers(store)
    registerStrataHandlers(store, runtime)
    registerHqGroupChatHandlers(store, registerHqRosterSync(store))
    registerHqProjectPagesHandlers(store, () => runtime.getCommitMessageAgentEnvironmentResolvers())
    registerHqPulseMirror(store)
    registerPulseBell(store, runtime, rateLimits)
    // Custom build (paper-theme): the theme's Auto modes — on battery, at low brightness.
    registerThemeAuto(store)
    registerHqJournal(store, runtime)
    // Custom build (secret-put, C6): `orca secret put` asks the owner and writes the project's .env.
    registerSecretPut(store)
    // Custom build (worktree-sweep): a closed chat's merged worktree is removed with it.
    registerChatCloseWorktreeSweep(store)
    registerHqRouting(store, runtime, rateLimits)
    startHqMorningBriefing({
      now: Date.now,
      listInbox: () => runtime.pulseListInbox(true),
      addInboxItem: (input) => void runtime.pulseAddInboxItem(input),
      markInboxDone: (id, action) => void runtime.pulseMarkInboxDone(id, action)
    })
    // Custom build (aux-transcripts): transcripts of Orca+'s own `claude -p` runs are removed daily.
    startClaudeAuxTranscriptSweep({
      roots: () => [
        join(homedir(), '.claude', 'projects'),
        ...claudeProfileHistoryDirs('projects')
      ],
      statePath: () => join(app.getPath('userData'), 'claude-aux-transcript-sweep.json')
    })
    registerOutgoingApproval(runtime)
    registerWebPush(runtime, () => store.getSettings())
    if (crashReports) {
      registerLazyCrashReportingHandlers(crashReports)
    }
    registerStatsHandlers(stats)
    registerNotificationHandlers(store, runtime)
    registerSettingsHandlers(store, agentAwakeService)
    registerLazySkillsHandlers(store, runtime)
    registerLazySkillDeleteIpcHandlers(store, runtime)
    if (automations) {
      registerLazyAutomationHandlers(store, automations)
    }
    if (keybindings) {
      registerLazyKeybindingHandlers(keybindings, () => {
        void pluginService?.reconcileActivationState()
      })
      // Registration runs once per app; quitting stops the listener with the store it watches.
      app.once(
        'will-quit',
        installFloatingWorkspaceKeybindingSync({
          store,
          keybindings,
          onChanged: () => pluginService?.reconcileActivationState()
        })
      )
    }
    registerCustomCssHandlers()
    registerCustomAppearanceBackgroundHandlers()
    registerVscodeThemeHandlers()
    if (pluginService) {
      registerPluginHandlers(store, pluginService, marketplaceServices)
    }
    registerTelemetryHandlers(store)
    const orcaAccount = lifecycleOptions.orcaAccount
    if (!orcaAccount) {
      throw new Error('Orca account service must be initialized before core handlers')
    }
    registerOrcaProfileHandlers(store, orcaAccount, {
      onBeforeRelaunch: lifecycleOptions.onBeforeRelaunch,
      onRelaunchCommitted: lifecycleOptions.onRelaunchCommitted
    })
    registerBrowserHandlers(store)
    registerSessionHandlers(store, runtime)
    registerUIHandlers(store, { isDashboardPopoutRenderer })
    registerLazyEmulatorHandlers((id) => runtime.getEmulatorBridge()?.getIosVideoStreamUrl(id))
    registerLazyWorkspacePortHandlers(store)
    registerFilesystemHandlers(store, commitMessageAgentEnv, (path) =>
      runtime.beforeEditorSave(path)
    )
    registerFilesystemWatcherHandlers()
    registerLspHandlers(store)
    registerRuntimeHandlers(runtime)
    const hostsReady = registerRuntimeHostHandlers(
      store,
      () => runtime.getConnectorCloud()?.knownAccount() ?? null,
      lifecycleOptions.hostInitialization
    )
    if (process.platform === 'win32' || canCreateWslHostService()) {
      const [{ registerWslMoveWiring }, { registerWslDriveProjectHandlers }] = await Promise.all([
        import('../wsl/wsl-move-driver-wiring'),
        import('../wsl/wsl-drive-project-handlers')
      ])
      registerWslMoveWiring(store, runtime)
      registerWslDriveProjectHandlers(store, runtime)
    } else {
      registerNonWindowsWslIpcStubs()
    }
    installProjectRuntimeGitRouter(store)
    registerLazyEphemeralVmHandlers(store, pluginService)
    // Session history and terminal resume are not chats; skip booting an empty chat journal host.
    const ensureStructuredSessionOwnership = async () => {
      const { ensurePersistedStructuredAgentSessionHostUnlessRefused } =
        await import('../../runtime/agent-session/installation/structured-agent-session-host-refusal')
      return ensurePersistedStructuredAgentSessionHostUnlessRefused(() =>
        runtime.ensureStructuredAgentSessionHost()
      )
    }
    registerLazyAiVaultHandlers({
      ensureStructuredSessionOwnership,
      getAdditionalCodexHomePaths: lifecycleOptions.getAdditionalAiVaultCodexHomePaths,
      getFolderWorkspacePathsById: () => folderWorkspacePathsFromList(store.getFolderWorkspaces()),
      prepareSessionResume: lifecycleOptions.prepareAiVaultSessionResume
    })
    registerLazyNativeChatHandlers()
    registerLazyNativeChatFrameCaptureHandler()
    registerLazyClipboardHandlers((path) => resolveDesktopAuthorizedPath(path, store), {
      localChatAttachmentStore: async () => {
        const [
          { ensureStructuredAgentSessionHostUnlessRefused },
          { getAgentSessionAttachmentStore }
        ] = await Promise.all([
          import('../../runtime/agent-session/installation/structured-agent-session-host-refusal'),
          import('../../native-chat/agent-session-attachments/agent-session-attachment-store-registry')
        ])
        await ensureStructuredAgentSessionHostUnlessRefused(() =>
          runtime.ensureStructuredAgentSessionHost()
        )
        return getAgentSessionAttachmentStore()
      }
    })
    registerUpdaterHandlers()
    registerLazySpeechHandlers(store, commitMessageAgentEnv)
    void hostsReady.catch((error: unknown) =>
      console.warn('[startup] Host initialization failed:', error)
    )
    if (!lifecycleOptions.deferHostInitialization) {
      await hostsReady
    }
  })())
}
