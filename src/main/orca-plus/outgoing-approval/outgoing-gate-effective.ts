// Custom build (hq-chats-full-access, Codex 09.12): Full access is safe only while Claude really runs the
// Approve gate. A chat may start under any Claude account folder and also reads its project's settings,
// a configured --settings file and the machine's managed settings (a file, its drop-in folder and a device
// profile), so every one of them is checked: a working gate runs either from managed settings or from every
// account, no settings file turns all hooks off, and nothing in the launch skips hooks (--bare) or keeps
// only managed ones (a managed-only policy, --safe-mode, --setting-sources without user). Anything
// unreadable or unresolved → Auto.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { listClaudeProfileHomes } from '../../claude-accounts/profiles/claude-profile-homes'
import {
  claudeManagedSettingsSources,
  type ClaudeManagedSettingsSources
} from '../../claude/configuration/claude-managed-settings-file'
import { getConfigPath } from '../../claude/hooks/hook-settings'
import { outgoingGateHookPresent } from './outgoing-gate-hook-install'

export type OutgoingGatePlaces = {
  /** settings.json of every Claude account folder a chat may start under (the default one first). */
  accounts: readonly string[]
  /** Settings files Claude also reads: the project's own and local ones, configured --settings files. */
  extra: readonly string[]
  /** Claude's managed settings for this platform (each part absent is fine). */
  managed?: ClaudeManagedSettingsSources
  /** Settings given inline to --settings, parsed. */
  inline?: readonly unknown[]
  /** The launch keeps only managed hooks (--safe-mode, --setting-sources without user). */
  managedOnly?: boolean
  /** Why the places could not be confirmed (the chat's folder, a --settings value, --bare); set → Auto. */
  unconfirmed?: string | null
}

function readJson(path: string): { ok: true; value: unknown } | { ok: false } | null {
  if (!existsSync(path)) {
    return null
  }
  try {
    // Why a regular file only (Codex 09.12): a named pipe at a settings path would block the main process.
    if (!statSync(path).isFile()) {
      return { ok: false }
    }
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

type ManagedRead = { ok: false } | { ok: true; files: string[]; values: unknown[] }

/** Every managed settings file Claude merges: the main file and the drop-in folder's *.json. A device
 *  profile (a binary plist we do not parse) or anything unreadable fails the read. */
function readManaged(sources: ClaudeManagedSettingsSources | undefined): ManagedRead {
  if (!sources) {
    return { ok: true, files: [], values: [] }
  }
  // Why (ship review 09.12): a device profile may turn hooks off or keep only managed ones; unread → Auto.
  if (sources.profiles.some((path) => existsSync(path))) {
    return { ok: false }
  }
  const files: string[] = []
  const values: unknown[] = []
  const take = (path: string): boolean => {
    const read = readJson(path)
    if (read === null) {
      return true
    }
    if (!read.ok) {
      return false
    }
    files.push(path)
    values.push(read.value)
    return true
  }
  if (!take(sources.file)) {
    return { ok: false }
  }
  if (sources.dropIns && existsSync(sources.dropIns)) {
    try {
      if (!statSync(sources.dropIns).isDirectory()) {
        return { ok: false }
      }
      const names = readdirSync(sources.dropIns)
        .filter((name) => name.endsWith('.json'))
        .sort()
      if (!names.every((name) => take(join(sources.dropIns as string, name)))) {
        return { ok: false }
      }
    } catch {
      return { ok: false }
    }
  }
  return { ok: true, files, values }
}

/** Whether every place a chat may read settings from keeps a working Approve gate running. */
export function outgoingGateEffective(places: OutgoingGatePlaces): boolean {
  if (places.unconfirmed || places.accounts.length === 0) {
    return false
  }
  const managed = readManaged(places.managed)
  if (
    !managed.ok ||
    managed.values.some(turnsHooksOff) ||
    [...places.accounts, ...places.extra].some((path) => hooksOffOrUnread(path)) ||
    (places.inline ?? []).some(turnsHooksOff)
  ) {
    return false
  }
  const managedOnly =
    places.managedOnly === true ||
    managed.values.some((value) => Reflect.get(value as object, 'allowManagedHooksOnly') === true)
  // Why either source (ship review 09.12): managed hooks run beside the user's, so a gate there covers
  // every account; under a managed-only launch it is the only gate that runs.
  return (
    managed.files.some((path) => outgoingGateHookPresent(path)) ||
    (!managedOnly && places.accounts.every((path) => outgoingGateHookPresent(path)))
  )
}

/** Launch arguments before `--`, as Claude reads its own flags. */
function ownArgs(args: readonly string[]): readonly string[] {
  const end = args.indexOf('--')
  return end === -1 ? args : args.slice(0, end)
}

/** Every value of `--name value` or `--name=value` in launch arguments; null for a flag with no value. */
function argValues(args: readonly string[], name: string): (string | null)[] {
  const values: (string | null)[] = []
  for (let i = 0; i < args.length; i++) {
    if (args[i] === name) {
      values.push(args[i + 1] ?? null)
      i++
    } else if (args[i].startsWith(`${name}=`)) {
      values.push(args[i].slice(name.length + 1))
    }
  }
  return values
}

/** An environment flag as Claude reads it: 1, true, yes or on. */
function envOn(value: string | undefined): boolean {
  return /^(1|true|yes|on)$/i.test(value?.trim() ?? '')
}

export type OutgoingGateLaunch = {
  /** The chat's working folder; null when it could not be resolved. */
  projectDir: string | null
  /** Other account folders the launch may pick (its record's, a configured CLAUDE_CONFIG_DIR). */
  accountDirs?: readonly (string | null | undefined)[]
  /** The configured Claude launch arguments. */
  configuredArgs?: readonly string[]
  /** The configured Claude command's own arguments; null when a command is set but cannot be read. */
  prefixArgs?: readonly string[] | null
  /** The launch environment as configured: the app's own with the agent's default env on top. */
  env?: Readonly<Record<string, string | undefined>>
}

/** The places for a chat launched as `launch` says. */
export function outgoingGatePlaces(
  launch: OutgoingGateLaunch,
  profileHomes: () => readonly string[] = () =>
    listClaudeProfileHomes(getAppEnvironment().getPath('userData')),
  managed: ClaudeManagedSettingsSources = claudeManagedSettingsSources()
): OutgoingGatePlaces {
  const homes = profileHomes()
  const dirs = (launch.accountDirs ?? []).filter((dir): dir is string => !!dir)
  const accounts = [
    ...new Set([getConfigPath(), ...[...homes, ...dirs].map((home) => join(home, 'settings.json'))])
  ]
  // Why the command's own arguments too (ship review 09.12): `claude --settings x.json` as the configured
  // command reaches Claude exactly like the launch arguments.
  const args = ownArgs([...(launch.prefixArgs ?? []), ...(launch.configuredArgs ?? [])])
  const env = launch.env ?? {}
  const inline: unknown[] = []
  const extra: string[] = []
  const problems: string[] = []
  if (!launch.projectDir) {
    problems.push('the chat folder is unknown')
  } else {
    extra.push(
      join(launch.projectDir, '.claude', 'settings.json'),
      join(launch.projectDir, '.claude', 'settings.local.json')
    )
  }
  if (launch.prefixArgs === null) {
    problems.push('the configured Claude command cannot be read')
  }
  // Why (ship review 09.12): bare mode runs no hooks at all.
  if (args.includes('--bare') || envOn(env.CLAUDE_CODE_SIMPLE)) {
    problems.push('--bare runs no hooks')
  }
  for (const settings of argValues(args, '--settings')) {
    if (settings === null) {
      problems.push('--settings has no value')
    } else if (settings.trim().startsWith('{')) {
      try {
        inline.push(JSON.parse(settings))
      } catch {
        problems.push('--settings is not valid JSON')
      }
    } else if (isAbsolute(settings) || launch.projectDir) {
      extra.push(isAbsolute(settings) ? settings : resolve(launch.projectDir as string, settings))
    } else {
      problems.push('--settings path is relative to an unknown folder')
    }
  }
  // Why: without the user source Claude never loads the account's settings.json, where the gate lives.
  const sources = argValues(args, '--setting-sources')
  const withoutUser = sources.some(
    (value) =>
      value === null ||
      !value
        .split(',')
        .map((part) => part.trim())
        .includes('user')
  )
  return {
    accounts,
    extra,
    managed,
    inline,
    managedOnly: withoutUser || args.includes('--safe-mode') || envOn(env.CLAUDE_CODE_SAFE_MODE),
    unconfirmed: problems[0] ?? null
  }
}
