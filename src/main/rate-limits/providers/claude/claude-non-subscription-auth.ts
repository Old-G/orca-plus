import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  CLAUDE_NON_SUBSCRIPTION_ENV,
  isNonSubscriptionEnvInUse
} from '../../../claude/structured/lifecycle/claude-structured-acquisition-message'
import { readClaudeGlobalConfig } from '../../../claude/configuration/claude-global-config'
import { claudeManagedSettingsFile } from '../../../claude/configuration/claude-managed-settings-file'
import { withoutRejectedClaudeApiKey } from '../../../claude/configuration/claude-rejected-api-key'
import { readUserClaudeConfigDir } from '../../../claude-accounts/profiles/claude-profile-paths'
import { getClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { hostShellEnvironment } from '../../../runtime/agent-session/environment/structured-agent-shell-environment'
import { readClaudeSettingsFile, type ClaudeSettingsFile } from './claude-settings-proxy'

// An OAuth token is a subscription login, which the fetch handles before this check.
const BILLING_ENV = CLAUDE_NON_SUBSCRIPTION_ENV.filter((name) => name !== 'CLAUDE_CODE_OAUTH_TOKEN')

export async function readClaudeAuthSources(
  configDir?: string,
  launchEnv?: Record<string, string>
) {
  // The router resolves CLAUDE_CONFIG_DIR from the login shell, as the Keychain lookup does.
  const userDir = launchEnv
    ? readUserClaudeConfigDir(launchEnv)
    : (getClaudeProfileRouter()?.userConfigDir() ?? readUserClaudeConfigDir(process.env))
  const configEnv = launchEnv ?? (userDir ? { CLAUDE_CONFIG_DIR: userDir } : {})
  const [shellEnv, user, managed, globalConfig] = await Promise.all([
    // Cached only: a usage poll never starts shell work.
    launchEnv ?? hostShellEnvironment(true).catch(() => ({})),
    readClaudeSettingsFile(
      join(configDir || userDir || join(homedir(), '.claude'), 'settings.json')
    ),
    readClaudeSettingsFile(claudeManagedSettingsFile(launchEnv)),
    readClaudeGlobalConfig(configEnv)
  ])
  const hasKey =
    [user, managed, globalConfig ?? {}].some((settings) => isSet(settings.apiKeyHelper)) ||
    isSet(globalConfig?.primaryApiKey)
  return { configEnv, shellEnv, user, managed, hasKey }
}

/** True when Claude is set up to bill an API key or other endpoint, which has no subscription windows. */
export async function claudeUsesNonSubscriptionAuth(
  configDir?: string,
  launchEnv?: Record<string, string>,
  /** The project's settings and the launch's own, weakest first. */
  launchSettings: readonly ClaudeSettingsFile[] = [],
  /** Administrator sources, in no known order: any that bills on its own counts. */
  managedSources: readonly ClaudeSettingsFile[] = []
): Promise<boolean> {
  const { configEnv, shellEnv, user, managed, hasKey } = await readClaudeAuthSources(
    configDir,
    launchEnv
  )
  if (
    hasKey ||
    [...launchSettings, ...managedSources].some((settings) => isSet(settings.apiKeyHelper))
  ) {
    return true
  }
  // Claude layers settings env over its launch env, managed settings last.
  const effective = layered([
    launchEnv ? {} : process.env,
    shellEnv,
    user.env,
    ...launchSettings.map((settings) => settings.env),
    managed.env
  ])
  for (const env of [effective, ...managedSources.map((settings) => layered([settings.env]))]) {
    for (const name of BILLING_ENV) {
      const value = env.get(name)
      if (typeof value === 'string' && (await inUse(name, value))) {
        return true
      }
    }
  }
  return false

  async function inUse(name: string, value: string): Promise<boolean> {
    if (name !== 'ANTHROPIC_API_KEY') {
      return isNonSubscriptionEnvInUse(name, value)
    }
    // Claude skips an env API key the user declined; Orca's launches apply the same rule.
    const env = await withoutRejectedClaudeApiKey({ ...configEnv, ANTHROPIC_API_KEY: value })
    return isSet(env.ANTHROPIC_API_KEY)
  }
}

function layered(envs: readonly object[]): Map<string, unknown> {
  const layers = new Map<string, unknown>()
  for (const env of envs) {
    for (const [key, value] of Object.entries(env)) {
      // Windows env names ignore case.
      layers.set(process.platform === 'win32' ? key.toUpperCase() : key, value)
    }
  }
  return layers
}

function isSet(value: unknown): boolean {
  return typeof value === 'string' && value.trim() !== ''
}
