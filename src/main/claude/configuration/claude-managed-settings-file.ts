import { userInfo } from 'node:os'
import { join } from 'node:path'

function managedFolder(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string {
  return platform === 'darwin'
    ? '/Library/Application Support/ClaudeCode'
    : platform === 'win32'
      ? join(env.PROGRAMFILES || 'C:\\Program Files', 'ClaudeCode')
      : '/etc/claude-code'
}

/** Claude's machine-wide managed-settings.json, which wins over the user's settings.json. */
export function claudeManagedSettingsFile(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): string {
  return join(managedFolder(env, platform), 'managed-settings.json')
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
  const folder = managedFolder(env, platform)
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
    file: join(folder, 'managed-settings.json'),
    dropIns: join(folder, 'managed-settings.d'),
    profiles
  }
}
