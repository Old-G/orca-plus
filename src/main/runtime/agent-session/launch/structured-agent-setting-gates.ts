import { readAgentHookAdmissionPhase } from '../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { isAgentStatusHooksEnabledForAgent } from '../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { pendingAgentHookBirthProof } from '../../../agent-hooks/installation/agent-hook-birth-proof'
import { preModeChatGetsFullAccess } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import type { StructuredAgentSessionRuntimeDeps } from '../installation/structured-agent-session-runtime-contract'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { leanMcpDenyRules } from '../../../../shared/agent-lean-mcp'
import { hqIntakeStart } from '../../../../shared/hq-intake-light'
import { isIntakeChat } from '../../../orca-plus/chat-roles/chat-role-env'
import {
  nativeChatShowsPromptSuggestions,
  nativeChatUsesSidecarPromptSuggestions
} from '../../../../shared/native-chat/settings/native-chat-appearance-settings'
import { sharedCodexServersEnabled } from '../../../codex/app-server/shared-servers/codex-shared-server-rollout'

/** Per-agent chat gates read from this host's current settings. */
export function structuredAgentSettingGates(
  getSettings: () => ReturnType<RuntimeStore['getSettings']>,
  options?: {
    onSettingsChanged?: NonNullable<
      StructuredAgentSessionRuntimeDeps['sidecarPromptSuggestions']
    >['onSettingsChanged']
    getAgentEnvResolvers?: NonNullable<
      StructuredAgentSessionRuntimeDeps['sidecarPromptSuggestions']
    >['getAgentEnvResolvers']
  }
): Pick<
  StructuredAgentSessionRuntimeDeps,
  | 'resolveAgentFullAccess'
  | 'nativeChatClaudeArtifactTool'
  | 'nativeChatBackgroundCompaction'
  | 'piExtensionPolicy'
  | 'nativeChatPromptSuggestions'
  | 'sidecarPromptSuggestions'
  | 'leanMcpDenied'
  | 'intakeLight'
  | 'sharedCodexServers'
> {
  return {
    resolveAgentFullAccess: (agent) =>
      isTuiAgent(agent) && preModeChatGetsFullAccess(agent, getSettings(), process.platform),
    nativeChatClaudeArtifactTool: () => getSettings().nativeChatClaudeArtifactTool === true,
    nativeChatBackgroundCompaction: () => getSettings().nativeChatBackgroundCompaction === true,
    piExtensionPolicy: () => {
      if (pendingAgentHookBirthProof()) {
        return { managed: false, rosterFallback: true }
      }
      const settings = getSettings()
      const phase = readAgentHookAdmissionPhase(settings)
      return {
        managed: phase !== 'waiting' && isAgentStatusHooksEnabledForAgent(settings, 'pi'),
        rosterFallback: phase !== null
      }
    },
    nativeChatPromptSuggestions: () => nativeChatShowsPromptSuggestions(getSettings()),
    sidecarPromptSuggestions: {
      isEnabled: () => nativeChatUsesSidecarPromptSuggestions(getSettings()),
      getSettings: () => getSettings(),
      ...(options?.onSettingsChanged ? { onSettingsChanged: options.onSettingsChanged } : {}),
      ...(options?.getAgentEnvResolvers
        ? { getAgentEnvResolvers: options.getAgentEnvResolvers }
        : {})
    },
    // Custom build (lean-mcp): read at each start, so the switch applies to the next chat.
    leanMcpDenied: (role) => leanMcpDenyRules(getSettings(), role),
    // Custom build (hq-intake-light): both, so switching it off frees chats marked earlier.
    intakeLight: (sessionId) => hqIntakeStart(getSettings()) === 'light' && isIntakeChat(sessionId),
    // Offered for this computer's chats only: a remote or WSL server runs plain Node, not Electron.
    sharedCodexServers: () =>
      process.versions.electron !== undefined && sharedCodexServersEnabled(getSettings())
  }
}
