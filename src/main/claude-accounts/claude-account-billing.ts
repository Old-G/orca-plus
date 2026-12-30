import { readFile } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { z } from 'zod'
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
import { isWindowsAbsolutePathLike } from '../../shared/file-access/cross-platform-path'
import { isFileMissing } from '../../shared/errors/errno-code'
import { parseJsonWithoutByteOrderMark } from '../../shared/text/byte-order-mark'
import { resolveClaudeGitTrustRoot } from '../claude/configuration/claude-git-trust-root'
import { claudeCustomHeadersCarryCredential } from '../claude/structured/startup/claude-structured-init-proof'
import { claudeStoppedFoldersNow } from '../claude-limit-guard/claude-stopped-folders'
import { structuredAgentConfiguredArgs } from '../native-chat/agent-launch/structured-agent-configured-args'
import {
  claudeUsesNonSubscriptionAuth,
  envUsesNonSubscriptionAuth
} from '../rate-limits/providers/claude/claude-non-subscription-auth'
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

/** Null when missing. Throws when it is there but cannot be read, for it may hold a key. */
async function textOrNone(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if (isFileMissing(error)) {
      return null
    }
    throw error
  }
}

/** The files Claude reads for a project; a worktree's local settings live at the main checkout's root. */
async function projectSettingsFiles(folder: string): Promise<string[]> {
  const roots = new Set([folder, (await resolveClaudeGitTrustRoot(folder)) ?? folder])
  return [...roots].flatMap((root) =>
    ['settings.json', 'settings.local.json'].map((name) => join(root, '.claude', name))
  )
}

/** Why not `isAbsolute` alone: Windows counts a path with no drive as absolute, on whatever drive a chat runs. */
export function isSameFileInEveryFolder(path: string, platform = process.platform): boolean {
  return platform === 'win32' ? isWindowsAbsolutePathLike(path) : posix.isAbsolute(path)
}

async function launchSettingsText(settings: ClaudeLaunchEnvSettings): Promise<string | null> {
  const arg = launchSettingsArg(settings)
  if (arg === undefined || arg.trim().startsWith('{')) {
    return arg ?? null
  }
  // Why: every chat reads such a file in its own folder, the idle ones the switch moves too.
  if (!isSameFileInEveryFolder(arg)) {
    throw new Error('The --settings file of a Claude launch cannot be told.')
  }
  return readFile(arg, 'utf8')
}

const settingsPart = z.object({
  env: z.record(z.string(), z.unknown()).optional(),
  apiKeyHelper: z.unknown().optional(),
  // Claude runs these programs to compute more settings, so their answer is unknown here.
  policyHelper: z.undefined().optional(),
  policyHelpers: z.undefined().optional()
})
// Server-managed settings nest under `settings`, macOS profiles under `Settings`.
const settingsSchema = settingsPart.extend({
  settings: settingsPart.optional(),
  Settings: settingsPart.optional()
})

async function envBills(
  env: Readonly<Record<string, unknown>>,
  childEnv: Record<string, string>
): Promise<boolean> {
  const named = new Map(
    Object.entries(env).map(([name, value]) => [
      process.platform === 'win32' ? name.toUpperCase() : name,
      String(value ?? '')
    ])
  )
  return (
    claudeCustomHeadersCarryCredential(named.get('ANTHROPIC_CUSTOM_HEADERS')) ||
    (await envUsesNonSubscriptionAuth(named, childEnv))
  )
}

/** Whether this settings text alone bills an API key. Throws when it does not say. */
async function settingsBill(text: string, childEnv: Record<string, string>): Promise<boolean> {
  const parsed = settingsSchema.parse(parseJsonWithoutByteOrderMark(text))
  const bills = await Promise.all(
    [parsed, parsed.settings, parsed.Settings].map(
      async (part) =>
        Boolean(part?.apiKeyHelper) ||
        // Why even a declined one: Orca drops it from the launch env, not from a file.
        Object.entries(part?.env ?? {}).some(
          ([name, value]) => name.toUpperCase() === 'ANTHROPIC_API_KEY' && value
        ) ||
        (await envBills(part?.env ?? {}, childEnv))
    )
  )
  return bills.includes(true)
}

/**
 * Whether Claude launched in this account's folder would bill an API key, alone or where an agent that would
 * continue on it runs; yes when it cannot tell. Why any source counts, whatever Claude lays over it: which one
 * wins depends on the policy tiers, and a wrong guess here spends money.
 */
export async function claudeHomeBillsApiKey(
  home: string,
  settings: ClaudeLaunchEnvSettings,
  /** Where the chats this switch moves run, beside the stopped agents the window knows. */
  movedIn?: () => Promise<readonly string[]>
): Promise<boolean> {
  try {
    const childEnv = claudeChildEnvIn(home, await claudeHostLaunchEnv(settings))
    const folders = [...(await claudeStoppedFoldersNow()), ...((await movedIn?.()) ?? [])]
    const files = new Set([
      ...['settings.json', 'remote-settings.json'].map((name) => join(home, name)),
      ...(await Promise.all(folders.map(projectSettingsFiles))).flat()
    ])
    const texts = await Promise.all([
      ...[...files].map(textOrNone),
      launchSettingsText(settings),
      // Why: the check of the account below reads a broken file as an empty one.
      textOrNone(join(home, '.claude.json'))
    ])
    const sources = [...texts, ...(await readClaudeManagedPolicyTexts(childEnv))]
    const bills = await Promise.all([
      claudeUsesNonSubscriptionAuth(home, childEnv),
      envBills(childEnv, childEnv),
      ...sources.map(async (text) => text !== null && settingsBill(text, childEnv))
    ])
    return bills.includes(true)
  } catch (error) {
    console.warn('[claude-accounts] Could not tell how an account pays:', error)
    return true
  }
}
