import { readFile } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { nativeChatShellEnvironmentPolicy } from '../../shared/native-chat/settings/native-chat-shell-environment'
import type { AgentLaunchProfileSettings } from '../../shared/agent-launch/choices/tui-agent-launch-defaults'
import { structuredAgentCommandPlan } from '../../shared/agent-launch/startup/tui-agent-launch-command-override'
import { overlayEnvironmentVariables } from '../../shared/shell/launch/environment-overlay'
import { buildClaudeChildProcessEnv } from '../claude/child-process/claude-child-process-environment'
import {
  withClaudeConfigDirEnv,
  withoutInheritedClaudeConfigDir
} from '../claude/structured/launch/claude-config-dir-pin'
import { readClaudeManagedPolicyTexts } from '../claude/configuration/claude-managed-policy-sources'
import { isFileMissing } from '../../shared/errors/errno-code'
import { claudeStoppedFoldersNow } from '../claude-limit-guard/claude-stopped-folders'
import { structuredAgentConfiguredArgs } from '../native-chat/agent-launch/structured-agent-configured-args'
import { claudeUsesNonSubscriptionAuth } from '../rate-limits/providers/claude/claude-non-subscription-auth'
import {
  parseClaudeSettings,
  type ClaudeSettingsFile
} from '../rate-limits/providers/claude/claude-settings-proxy'
import {
  structuredAgentSettingsEnv,
  type StructuredAgentLaunchEnvSettings
} from '../runtime/agent-session/environment/structured-agent-launch-env'
import { createStructuredAgentEnvironmentResolvers } from '../runtime/agent-session/environment/structured-agent-shell-environment'

export type ClaudeLaunchEnvSettings = StructuredAgentLaunchEnvSettings &
  Pick<
    GlobalSettings,
    'nativeChatInheritShellEnvironment' | 'nativeChatShellEnvironmentVariables'
  > &
  AgentLaunchProfileSettings &
  Partial<Pick<GlobalSettings, 'agentCmdOverrides'>>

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

/** The `--settings` Claude is launched with: Claude keeps the last. Throws when it cannot be read. */
function launchSettingsArg(settings: ClaudeLaunchEnvSettings): string | undefined {
  const command = settings.agentCmdOverrides?.claude?.trim()
  const plan = command ? structuredAgentCommandPlan(command, process.platform) : undefined
  if (plan === null) {
    throw new Error('The configured Claude command cannot be read.')
  }
  const args = [...(plan?.prefixArgs ?? []), ...structuredAgentConfiguredArgs('claude', settings)]
  let value: string | undefined
  for (const [index, arg] of args.entries()) {
    if (arg === '--settings') {
      value = args[index + 1] ?? ''
    } else if (arg.startsWith('--settings=')) {
      value = arg.slice('--settings='.length)
    }
  }
  return value
}

/** Empty when missing. Throws when it is there but cannot be read, for it may hold a key. */
async function settingsFileOrNone(path: string): Promise<ClaudeSettingsFile> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    if (isFileMissing(error)) {
      return { env: {} }
    }
    throw error
  }
  return parseClaudeSettings(text)
}

/** Every administrator source, the policy the account's organization sent to `home` too. */
async function managedSourcesOf(
  home: string,
  childEnv: Record<string, string>
): Promise<ClaudeSettingsFile[]> {
  const remote = join(home, 'remote-settings.json')
  const [texts, sent] = await Promise.all([
    readClaudeManagedPolicyTexts(childEnv),
    settingsFileOrNone(remote)
  ])
  return [...texts.map(parseClaudeSettings), sent]
}

const isInlineSettings = (arg: string): boolean => arg.trim().startsWith('{')

/** What a launch in `folder` lays over the account's own settings, weakest first. */
async function launchSettingsIn(
  folder: string | null,
  arg: string | undefined
): Promise<ClaudeSettingsFile[]> {
  const layers = folder
    ? await Promise.all(
        ['settings.json', 'settings.local.json'].map((name) =>
          settingsFileOrNone(join(folder, '.claude', name))
        )
      )
    : []
  if (arg !== undefined) {
    const inline = isInlineSettings(arg)
    // Why: `~` is the launched process's home and a relative path its folder, neither known here.
    if (!inline && (arg.startsWith('~') || (!folder && !isAbsolute(arg)))) {
      throw new Error('The --settings file of a Claude launch cannot be told.')
    }
    layers.push(
      parseClaudeSettings(inline ? arg : await readFile(resolve(folder ?? '/', arg), 'utf8'))
    )
  }
  return layers
}

/** Whether Claude launched in this account's folder would bill an API key, alone or where an agent
 *  that would continue on it runs; yes when it cannot tell. */
export async function claudeHomeBillsApiKey(
  home: string,
  settings: ClaudeLaunchEnvSettings,
  /** Where the chats this switch moves run, beside the stopped agents the window knows. */
  movedIn?: () => Promise<readonly string[]>
): Promise<boolean> {
  try {
    const env = await claudeHostLaunchEnv(settings)
    const childEnv = claudeChildEnvIn(home, env)
    // Why: the check below reads a broken file as an empty one.
    await Promise.all(
      [join(home, 'settings.json'), join(home, '.claude.json')].map(settingsFileOrNone)
    )
    const managed = await managedSourcesOf(home, childEnv)
    const arg = launchSettingsArg(settings)
    const folders = new Set([...(await claudeStoppedFoldersNow()), ...((await movedIn?.()) ?? [])])
    // Why: a file named from the project is read in the folders known; without one it cannot be told.
    const readInFolders =
      arg !== undefined && !isInlineSettings(arg) && !isAbsolute(arg) && folders.size > 0
    const bills = await Promise.all(
      // Why null too: later chats start on this account in any folder, not only where the stopped ones ran.
      [null, ...folders].map(async (folder) =>
        claudeUsesNonSubscriptionAuth(
          home,
          childEnv,
          await launchSettingsIn(folder, folder === null && readInFolders ? undefined : arg),
          managed
        )
      )
    )
    return bills.includes(true)
  } catch (error) {
    console.warn('[claude-accounts] Could not tell how an account pays:', error)
    return true
  }
}
