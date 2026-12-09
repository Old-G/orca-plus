// Custom build (hq-chats-full-access, Codex 09.12): Full access is safe only while Claude really runs the
// Approve gate. A chat may start under any Claude account folder and also reads its project's settings,
// a configured --settings file and the machine's managed settings, so every one of them is checked: the gate
// is in each account's settings (for Bash, with its script on disk), no settings file turns all hooks off,
// and managed settings do not restrict hooks to their own. Anything unreadable or unresolved → Auto.
import { existsSync, readFileSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { listClaudeProfileHomes } from '../../claude-accounts/profiles/claude-profile-homes'
import { claudeManagedSettingsFile } from '../../claude/configuration/claude-managed-settings-file'
import { getConfigPath } from '../../claude/hooks/hook-settings'
import { outgoingGateHookPresent } from './outgoing-gate-hook-install'

export type OutgoingGatePlaces = {
  /** settings.json of every Claude account folder a chat may start under (the default one first). */
  accounts: readonly string[]
  /** Settings files Claude also reads: the project's own and local ones, a configured --settings file. */
  extra: readonly string[]
  /** Claude's managed settings for this platform (absent is fine). */
  managed?: string
  /** Settings given inline to --settings, parsed. */
  inline?: readonly unknown[]
  /** Why the places could not be confirmed (the chat's folder, a --settings value); set → Auto. */
  unconfirmed?: string | null
}

function readJson(path: string): { ok: true; value: unknown } | { ok: false } | null {
  if (!existsSync(path)) {
    return null
  }
  try {
    return { ok: true, value: JSON.parse(readFileSync(path, 'utf8')) }
  } catch {
    return { ok: false }
  }
}

function turnsHooksOff(value: unknown): boolean {
  return !value || typeof value !== 'object' || Reflect.get(value, 'disableAllHooks') === true
}

/** true: the file turns hooks off or cannot be read; false: absent, or read and hooks stay on. */
function hooksOffOrUnread(path: string): boolean {
  const read = readJson(path)
  return read !== null && (!read.ok || turnsHooksOff(read.value))
}

/** Managed settings allow the gate: absent, or read with hooks on and — under a managed-only hook
 *  policy — the gate in them too (Claude then skips every user-scoped hook). */
function managedAllowsGate(path: string): boolean {
  const read = readJson(path)
  if (read === null) {
    return true
  }
  if (!read.ok || turnsHooksOff(read.value)) {
    return false
  }
  return (
    Reflect.get(read.value as object, 'allowManagedHooksOnly') !== true ||
    outgoingGateHookPresent(path)
  )
}

/** Whether every place a chat may read settings from keeps the Approve gate running. */
export function outgoingGateEffective(places: OutgoingGatePlaces): boolean {
  if (places.unconfirmed || places.accounts.length === 0) {
    return false
  }
  return (
    places.accounts.every((path) => outgoingGateHookPresent(path)) &&
    [...places.accounts, ...places.extra].every((path) => !hooksOffOrUnread(path)) &&
    (places.managed === undefined || managedAllowsGate(places.managed)) &&
    (places.inline ?? []).every((value) => !turnsHooksOff(value))
  )
}

/** The value of `--name value` or `--name=value` in launch arguments; undefined when absent. */
function argValue(args: readonly string[], name: string): string | null | undefined {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === name) {
      return args[i + 1] ?? null
    }
    if (args[i].startsWith(`${name}=`)) {
      return args[i].slice(name.length + 1)
    }
  }
  return undefined
}

export type OutgoingGateLaunch = {
  /** The chat's working folder; null when it could not be resolved. */
  projectDir: string | null
  /** Other account folders the launch may pick (its record's, a configured CLAUDE_CONFIG_DIR). */
  accountDirs?: readonly (string | null | undefined)[]
  /** The configured Claude launch arguments. */
  configuredArgs?: readonly string[]
}

/** The places for a chat launched as `launch` says. */
export function outgoingGatePlaces(
  launch: OutgoingGateLaunch,
  profileHomes: () => readonly string[] = () =>
    listClaudeProfileHomes(getAppEnvironment().getPath('userData'))
): OutgoingGatePlaces {
  const homes = profileHomes()
  const dirs = (launch.accountDirs ?? []).filter((dir): dir is string => !!dir)
  const accounts = [
    ...new Set([getConfigPath(), ...[...homes, ...dirs].map((home) => join(home, 'settings.json'))])
  ]
  const args = launch.configuredArgs ?? []
  const settings = argValue(args, '--settings')
  const sources = argValue(args, '--setting-sources')
  const inline: unknown[] = []
  const extra: string[] = []
  let unconfirmed: string | null = launch.projectDir ? null : 'the chat folder is unknown'
  if (launch.projectDir) {
    extra.push(
      join(launch.projectDir, '.claude', 'settings.json'),
      join(launch.projectDir, '.claude', 'settings.local.json')
    )
  }
  // Why: without the user source Claude never reads the account settings that hold the gate.
  if (sources !== undefined && !(sources ?? '').split(',').includes('user')) {
    unconfirmed = '--setting-sources leaves out the user settings'
  }
  if (settings === null) {
    unconfirmed = '--settings has no value'
  } else if (settings !== undefined) {
    if (settings.trim().startsWith('{')) {
      try {
        inline.push(JSON.parse(settings))
      } catch {
        unconfirmed = '--settings is not valid JSON'
      }
    } else if (isAbsolute(settings) || launch.projectDir) {
      extra.push(isAbsolute(settings) ? settings : resolve(launch.projectDir as string, settings))
    } else {
      unconfirmed = '--settings path is relative to an unknown folder'
    }
  }
  return { accounts, extra, managed: claudeManagedSettingsFile(), inline, unconfirmed }
}
