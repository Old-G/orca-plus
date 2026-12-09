import { access } from 'node:fs/promises'
import { userInfo } from 'node:os'
import { dirname, join } from 'node:path'
import { readEnvironmentVariable } from '#shared/shell/launch/environment-overlay'

/** Claude's machine-wide managed settings folder (honoring `CLAUDE_CODE_MANAGED_SETTINGS_PATH`). */
export function claudeManagedSettingsDir(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): string {
  const override = readEnvironmentVariable(
    env,
    'CLAUDE_CODE_MANAGED_SETTINGS_PATH',
    platform
  )?.trim()
  if (override) {
    return override.toLowerCase().endsWith('.json') ? dirname(override) : override
  }
  return claudeSystemManagedDir(env, platform)
}

/** The fixed per-OS folder Claude reads machine-wide policy from, ignoring any override. */
function claudeSystemManagedDir(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string {
  const programFiles = readEnvironmentVariable(env, 'PROGRAMFILES', platform) || 'C:\\Program Files'
  return platform === 'darwin'
    ? '/Library/Application Support/ClaudeCode'
    : platform === 'win32'
      ? join(programFiles, 'ClaudeCode')
      : '/etc/claude-code'
}

/** Claude's machine-wide managed-settings.json, which wins over the user's settings.json. */
export function claudeManagedSettingsFile(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): string {
  const override = readEnvironmentVariable(
    env,
    'CLAUDE_CODE_MANAGED_SETTINGS_PATH',
    platform
  )?.trim()
  if (override && override.toLowerCase().endsWith('.json')) {
    return override
  }
  return join(claudeManagedSettingsDir(env, platform), 'managed-settings.json')
}

/** Claude's machine-wide managed-mcp.json; while it exists Claude refuses `--strict-mcp-config`.
 *  Claude only looks in the per-OS folder here, so `CLAUDE_CODE_MANAGED_SETTINGS_PATH` does not
 *  move it. */
export function claudeManagedMcpFile(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): string {
  return join(claudeSystemManagedDir(env, platform), 'managed-mcp.json')
}

export async function claudeManagedMcpPresent(file = claudeManagedMcpFile()): Promise<boolean> {
  return access(file).then(
    () => true,
    () => false
  )
}

/** Custom build (hq-chats-full-access, ship review 09.12): every local place Claude reads managed settings
 *  from — the file, the drop-in folder merged after it, and on macOS the device and per-user profiles. */
export type ClaudeManagedSettingsSources = {
  file: string
  /** managed-settings.d: its *.json are merged onto the file. */
  dropIns: string | null
  /** Configuration profiles (binary plists) Claude also reads. */
  profiles: readonly string[]
}

export function claudeManagedSettingsSources(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  user: () => string = () => userInfo().username
): ClaudeManagedSettingsSources {
  const folder = claudeManagedSettingsDir(env, platform)
  const profiles: string[] = []
  if (platform === 'darwin') {
    const domain = 'com.anthropic.claudecode.plist'
    let name = ''
    try {
      name = user()
    } catch {
      // Why: no user name means only the device-wide profile path can be named.
    }
    // Why: Claude skips a user name with a slash or a control character, so no such path is read.
    const unsafe = [...name].some((ch) => ch === '/' || ch.charCodeAt(0) < 0x20 || ch === '\x7f')
    if (name && !['.', '..'].includes(name) && !unsafe) {
      profiles.push(join('/Library/Managed Preferences', name, domain))
    }
    profiles.push(join('/Library/Managed Preferences', domain))
  }
  return {
    file: claudeManagedSettingsFile(env, platform),
    dropIns: join(folder, 'managed-settings.d'),
    profiles
  }
}
