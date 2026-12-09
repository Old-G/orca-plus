// Custom build (hq-chats-full-access, Codex 09.12): Full access is safe only while Claude really runs the
// Approve gate. A chat may start under any Claude account folder and also reads its project's settings
// and the machine's managed settings, so every one of them is checked: the gate is in each account's
// settings, and no settings file turns all hooks off. Anything unreadable means «not confirmed» → Auto.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { listClaudeProfileHomes } from '../../claude-accounts/profiles/claude-profile-homes'
import { getConfigPath } from '../../claude/hooks/hook-settings'
import { outgoingGateHookPresent } from './outgoing-gate-hook-install'

export const CLAUDE_MANAGED_SETTINGS_PATH =
  '/Library/Application Support/ClaudeCode/managed-settings.json'

export type OutgoingGatePlaces = {
  /** settings.json of every Claude account folder a chat may start under (the default one first). */
  accounts: readonly string[]
  /** Settings files Claude also reads: the project's own and local ones, the managed one. */
  extra: readonly string[]
}

/** true: the file turns hooks off or cannot be read; false: absent, or read and hooks stay on. */
function hooksOffOrUnread(path: string): boolean {
  if (!existsSync(path)) {
    return false
  }
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'))
    return !parsed || typeof parsed !== 'object' || Reflect.get(parsed, 'disableAllHooks') === true
  } catch {
    return true
  }
}

/** Whether every place a chat may read settings from keeps the Approve gate running. */
export function outgoingGateEffective(places: OutgoingGatePlaces): boolean {
  if (places.accounts.length === 0) {
    return false
  }
  return (
    places.accounts.every((path) => outgoingGateHookPresent(path)) &&
    [...places.accounts, ...places.extra].every((path) => !hooksOffOrUnread(path))
  )
}

/** The places for a chat launched in `projectDir` (null: no project settings to read). */
export function outgoingGatePlaces(projectDir: string | null): OutgoingGatePlaces {
  const homes = listClaudeProfileHomes(getAppEnvironment().getPath('userData'))
  return {
    accounts: [getConfigPath(), ...homes.map((home) => join(home, 'settings.json'))],
    extra: [
      ...(projectDir
        ? [
            join(projectDir, '.claude', 'settings.json'),
            join(projectDir, '.claude', 'settings.local.json')
          ]
        : []),
      CLAUDE_MANAGED_SETTINGS_PATH
    ]
  }
}
