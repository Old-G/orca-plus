// Custom build (hq-chats-full-access, Codex 09.12): Full access is safe only while Claude really runs the
// Approve gate. A chat may start under any Claude account folder and also reads its project's settings,
// a configured --settings file and the machine's managed settings (a file, its drop-in folder and a device
// profile) and the server-managed policy cached in each account folder, so every one of them is checked:
// every account runs a working gate, no settings file turns all hooks off, and nothing in the launch skips
// hooks (--bare) or keeps only managed ones (a managed-only policy, --safe-mode, --setting-sources without
// user). Anything unreadable or unresolved → Auto.
import { readdir, readFile, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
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

type JsonRead = { ok: true; value: unknown } | { ok: false } | null

function absent(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

/** A settings file's JSON: null when absent, not ok when unreadable or not a regular file. Async (Codex r2
 *  09.12): sync reads on Electron main stall every window. */
async function readJson(path: string): Promise<JsonRead> {
  try {
    // Why a regular file only (Codex 09.12): a named pipe at a settings path would hang the read.
    if (!(await stat(path)).isFile()) {
      return { ok: false }
    }
    return { ok: true, value: JSON.parse(await readFile(path, 'utf8')) }
  } catch (error) {
    return absent(error) ? null : { ok: false }
  }
}

function turnsHooksOff(value: unknown): boolean {
  return !value || typeof value !== 'object' || Reflect.get(value, 'disableAllHooks') === true
}

/** true: the file turns hooks off or cannot be read; false: absent, or read and hooks stay on. */
async function hooksOffOrUnread(path: string): Promise<boolean> {
  const read = await readJson(path)
  return read !== null && (!read.ok || turnsHooksOff(read.value))
}

/** Claude's server-managed policy, cached beside an account's settings.json (checked on 2.1.337). */
const SERVER_POLICY_FILE = 'remote-settings.json'

/** The drop-in folder's files as Claude takes them: visible *.json, regular files or symlinks (Codex r1,
 *  r2 09.12); null when the folder is absent, undefined when it cannot be listed. */
async function dropInFiles(folder: string): Promise<string[] | null | undefined> {
  try {
    if (!(await stat(folder)).isDirectory()) {
      return undefined
    }
  } catch (error) {
    return absent(error) ? null : undefined
  }
  try {
    return (await readdir(folder, { withFileTypes: true }))
      .filter(
        (entry) =>
          !entry.name.startsWith('.') &&
          entry.name.endsWith('.json') &&
          (entry.isFile() || entry.isSymbolicLink())
      )
      .map((entry) => join(folder, entry.name))
      .sort()
  } catch {
    // Why (Codex r3 09.12): the folder exists, so a failed listing is unread, not absent.
    return undefined
  }
}

/** Every managed settings object Claude may apply: the main file, the drop-in folder's files and each
 *  account's cached server policy; null when a device profile (a binary plist we do not parse) exists or
 *  anything is unreadable. */
async function readManaged(
  sources: ClaudeManagedSettingsSources | undefined,
  serverPolicies: readonly string[]
): Promise<unknown[] | null> {
  const profiles = await Promise.all(
    (sources?.profiles ?? []).map((path) => readJson(path).then((read) => read !== null))
  )
  // Why (ship review 09.12): a device profile may turn hooks off or keep only managed ones; unread → Auto.
  if (profiles.some(Boolean)) {
    return null
  }
  const dropIns = sources?.dropIns ? await dropInFiles(sources.dropIns) : null
  if (dropIns === undefined) {
    return null
  }
  const paths = [...serverPolicies, ...(sources ? [sources.file] : []), ...(dropIns ?? [])]
  const reads = await Promise.all(paths.map(readJson))
  if (reads.some((read) => read !== null && !read.ok)) {
    return null
  }
  return reads.flatMap((read) => (read?.ok ? [read.value] : []))
}

/** Whether every place a chat may read settings from keeps a working Approve gate running. */
export async function outgoingGateEffective(places: OutgoingGatePlaces): Promise<boolean> {
  if (places.unconfirmed || places.accounts.length === 0) {
    return false
  }
  const [managed, hooksOff] = await Promise.all([
    readManaged(
      places.managed,
      places.accounts.map((path) => join(dirname(path), SERVER_POLICY_FILE))
    ),
    Promise.all([...places.accounts, ...places.extra].map(hooksOffOrUnread))
  ])
  if (
    managed === null ||
    managed.some(turnsHooksOff) ||
    hooksOff.some(Boolean) ||
    (places.inline ?? []).some(turnsHooksOff)
  ) {
    return false
  }
  // Why only the accounts' gate (Codex r1 09.12): a server-managed policy replaces the local managed
  // settings whole, so a gate found there may never run; a launch that keeps only managed hooks → Auto.
  const managedOnly =
    places.managedOnly === true ||
    managed.some((value) => Reflect.get(value as object, 'allowManagedHooksOnly') === true)
  if (managedOnly) {
    return false
  }
  const gates = await Promise.all(places.accounts.map((path) => outgoingGateHookPresent(path)))
  return gates.every(Boolean)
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

const CLAUDE_PROGRAM = /^claude(?:\.exe|\.cmd)?$/i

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
  /** The configured command's program; absent or null when no command is configured. */
  program?: string | null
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
  // Why (Codex r4 09.12): the SDK keeps an option value such as `--` attached to its flag, so in the
  // rendered arguments a `--` may be a value, not the end of options; which flags follow it is unknown.
  if ([...(launch.prefixArgs ?? []), ...(launch.configuredArgs ?? [])].includes('--')) {
    problems.push('the arguments contain --')
  }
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
  // Why (Codex 09.12): a wrapper (npx, env, a script) may start Claude with hooks off or other settings;
  // what it launches cannot be read, so only Claude itself is a launch we can confirm.
  if (launch.program && !CLAUDE_PROGRAM.test(launch.program.split(/[\\/]/).pop() ?? '')) {
    problems.push('the configured Claude command is a wrapper')
  }
  // Why (ship review 09.12): bare mode runs no hooks at all.
  if (args.includes('--bare') || envOn(env.CLAUDE_CODE_SIMPLE)) {
    problems.push('--bare runs no hooks')
  }
  // Why only the last value (Codex r3 09.12): Claude keeps the last --settings; a missing operand anywhere
  // still leaves the launch unconfirmed.
  const settingsValues = argValues(args, '--settings')
  if (settingsValues.includes(null)) {
    problems.push('--settings has no value')
  }
  for (const settings of settingsValues.slice(-1)) {
    if (settings === null) {
      problems.push('--settings has no value')
    } else if (settings.startsWith('~')) {
      // Why: the launcher expands `~/` only in the command's own arguments (done before this call); here
      // Claude receives the `~` as typed, and how it reads it is not ours to guess.
      problems.push('--settings path starts with ~')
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
  // The last value is the one Claude keeps (Codex r2 09.12): the launcher appends its own list with user
  // after the command's arguments.
  const sources = argValues(args, '--setting-sources')
  const lastSources = sources.at(-1)
  const withoutUser =
    sources.includes(null) ||
    (lastSources !== undefined &&
      !(lastSources ?? '')
        .split(',')
        .map((part) => part.trim())
        .includes('user'))
  return {
    accounts,
    extra,
    managed,
    inline,
    managedOnly: withoutUser || args.includes('--safe-mode') || envOn(env.CLAUDE_CODE_SAFE_MODE),
    unconfirmed: problems[0] ?? null
  }
}
