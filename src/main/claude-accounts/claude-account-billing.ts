import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { nativeChatShellEnvironmentPolicy } from '../../shared/native-chat/settings/native-chat-shell-environment'
import { overlayEnvironmentVariables } from '../../shared/shell/launch/environment-overlay'
import { buildClaudeChildProcessEnv } from '../claude/child-process/claude-child-process-environment'
import {
  withClaudeConfigDirEnv,
  withoutInheritedClaudeConfigDir
} from '../claude/structured/launch/claude-config-dir-pin'
import { claudeUsesNonSubscriptionAuth } from '../rate-limits/providers/claude/claude-non-subscription-auth'
import {
  structuredAgentSettingsEnv,
  type StructuredAgentLaunchEnvSettings
} from '../runtime/agent-session/environment/structured-agent-launch-env'
import { createStructuredAgentEnvironmentResolvers } from '../runtime/agent-session/environment/structured-agent-shell-environment'

export type ClaudeLaunchEnvSettings = StructuredAgentLaunchEnvSettings &
  Pick<GlobalSettings, 'nativeChatInheritShellEnvironment' | 'nativeChatShellEnvironmentVariables'>

/** What a Claude launch on this host starts from, before an account's folder is pinned. */
export async function claudeHostLaunchEnv(
  settings: ClaudeLaunchEnvSettings
): Promise<Record<string, string>> {
  const inherited = await createStructuredAgentEnvironmentResolvers({
    prewarm: false,
    resolveShellEnvironmentPolicy: () => nativeChatShellEnvironmentPolicy(settings)
  }).resolveBaseEnvironment(true)
  return overlayEnvironmentVariables(
    withoutInheritedClaudeConfigDir(inherited),
    structuredAgentSettingsEnv('claude', settings),
    process.platform
  )
}

/** The env Claude itself would get in `home`; without one, on the user's own sign-in. */
export function claudeChildEnvIn(home: string | null | undefined, env: Record<string, string>) {
  return buildClaudeChildProcessEnv(home ? withClaudeConfigDirEnv(env, home) : env, {
    inheritedEnv: withoutInheritedClaudeConfigDir(process.env)
  })
}

/** Whether Claude launched in this account's folder would bill an API key; yes when it cannot tell. */
export async function claudeHomeBillsApiKey(
  home: string,
  settings: ClaudeLaunchEnvSettings
): Promise<boolean> {
  try {
    const env = await claudeHostLaunchEnv(settings)
    return await claudeUsesNonSubscriptionAuth(home, claudeChildEnvIn(home, env))
  } catch (error) {
    console.warn('[claude-accounts] Could not tell how an account pays:', error)
    return true
  }
}
