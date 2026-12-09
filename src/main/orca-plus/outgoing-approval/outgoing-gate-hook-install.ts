// Custom build (outgoing-approval): keeps exactly one PreToolUse entry for the gate in Claude's user
// settings and the script it runs in ~/.orca/agent-hooks, shared by every Orca+ instance like the status hook.
import { readFile, stat } from 'node:fs/promises'
import { getConfigPath } from '../../claude/hooks/hook-settings'
import { createManagedCommandMatcher } from '../../agent-hooks/installation/commands/managed-hook-command-matching'
import { getSharedManagedScriptPath } from '../../agent-hooks/installation/scripts/managed-hook-script-path'
import {
  parseHooksJsonText,
  readHooksJson
} from '../../agent-hooks/installation/configuration/hooks-json-read'
import { writeHooksJson } from '../../agent-hooks/installation/configuration/hooks-json-write'
import { writeManagedScript } from '../../agent-hooks/installation/scripts/managed-hook-script-write'
import type {
  HookDefinition,
  HooksConfig
} from '../../agent-hooks/installation/configuration/hook-config-schema'
import { buildOutgoingGateScript, OUTGOING_GATE_SCRIPT_FILE } from './outgoing-gate-hook-script'
import {
  buildOutgoingSentScript,
  OUTGOING_SENT_MATCHER,
  OUTGOING_SENT_SCRIPT_FILE
} from './outgoing-sent-hook-script'

const PRE_TOOL_USE = 'PreToolUse'
// Custom build (hq-request-ledger): the sent-message recorder rides beside the gate.
const POST_TOOL_USE = 'PostToolUse'
const OUTGOING_SENT_TIMEOUT_SECONDS = 10
export const OUTGOING_GATE_MATCHER = 'Bash|mcp__.*'
// Why: the agent waits until the owner presses a button; a week bounds a call nobody will ever answer.
export const OUTGOING_GATE_TIMEOUT_SECONDS = 7 * 24 * 60 * 60

export function outgoingGateHookCommand(scriptPath: string): string {
  return `/bin/sh "${scriptPath}"`
}

function withoutGateEntries(
  definitions: readonly HookDefinition[],
  scriptFile = OUTGOING_GATE_SCRIPT_FILE
): HookDefinition[] {
  const isGate = createManagedCommandMatcher(scriptFile)
  return definitions
    .map((definition) => ({
      ...definition,
      ...(Array.isArray(definition.hooks)
        ? { hooks: definition.hooks.filter((hook) => !isGate(hook.command)) }
        : {})
    }))
    .filter((definition) => !Array.isArray(definition.hooks) || definition.hooks.length > 0)
}

/** The config with one gate entry in PreToolUse and every older gate entry removed; other hooks untouched. */
export function withOutgoingGateHook(config: HooksConfig, scriptPath: string): HooksConfig {
  const others = withoutGateEntries(config.hooks?.[PRE_TOOL_USE] ?? [])
  const gate: HookDefinition = {
    matcher: OUTGOING_GATE_MATCHER,
    hooks: [
      {
        type: 'command',
        command: outgoingGateHookCommand(scriptPath),
        timeout: OUTGOING_GATE_TIMEOUT_SECONDS
      }
    ]
  }
  return {
    ...config,
    hooks: { ...config.hooks, [PRE_TOOL_USE]: [...others, gate] }
  }
}

/** Custom build (hq-request-ledger): the config with one sent-recorder entry in PostToolUse. */
export function withOutgoingSentHook(config: HooksConfig, scriptPath: string): HooksConfig {
  const others = withoutGateEntries(config.hooks?.[POST_TOOL_USE] ?? [], OUTGOING_SENT_SCRIPT_FILE)
  const sent: HookDefinition = {
    matcher: OUTGOING_SENT_MATCHER,
    hooks: [
      {
        type: 'command',
        command: outgoingGateHookCommand(scriptPath),
        timeout: OUTGOING_SENT_TIMEOUT_SECONDS
      }
    ]
  }
  return {
    ...config,
    hooks: { ...config.hooks, [POST_TOOL_USE]: [...others, sent] }
  }
}

export function installOutgoingGateHook(
  configPath = getConfigPath(),
  scriptPath = getSharedManagedScriptPath(OUTGOING_GATE_SCRIPT_FILE),
  sentScriptPath = getSharedManagedScriptPath(OUTGOING_SENT_SCRIPT_FILE)
): boolean {
  // Why: the gate is a POSIX sh script; Windows needs its own launcher before it can be held there.
  if (process.platform === 'win32') {
    return false
  }
  const config = readHooksJson(configPath)
  if (!config) {
    // Why: an unreadable settings.json must not be overwritten with a fresh one.
    console.warn('[outgoing-approval] Claude settings.json unreadable; gate hook not installed')
    return false
  }
  writeManagedScript(scriptPath, buildOutgoingGateScript())
  writeManagedScript(sentScriptPath, buildOutgoingSentScript())
  const next = withOutgoingSentHook(withOutgoingGateHook(config, scriptPath), sentScriptPath)
  if (JSON.stringify(next) !== JSON.stringify(config)) {
    writeHooksJson(configPath, next)
  }
  return true
}

/** Removes the gate and recorder entries; the scripts stay, inert, since no entry runs them. */
export function removeOutgoingGateHook(configPath = getConfigPath()): void {
  const config = readHooksJson(configPath)
  if (!config?.hooks) {
    return
  }
  const hooks = { ...config.hooks }
  for (const [event, file] of [
    [PRE_TOOL_USE, OUTGOING_GATE_SCRIPT_FILE],
    [POST_TOOL_USE, OUTGOING_SENT_SCRIPT_FILE]
  ] as const) {
    const remaining = withoutGateEntries(hooks[event] ?? [], file)
    if (remaining.length > 0) {
      hooks[event] = remaining
    } else {
      delete hooks[event]
    }
  }
  if (JSON.stringify(hooks) !== JSON.stringify(config.hooks)) {
    writeHooksJson(configPath, { ...config, hooks })
  }
}

// Why whole kinds (Codex 09.12): the gate holds plain commands and every connector call alike, so an entry
// must send all of Bash or all of `mcp__` to it — a Bash-only entry, or one naming a few tools, lets the
// other sends through. Only exact matcher strings known to cover a whole kind count (Codex r2 09.12: a
// part of a longer expression may sit beside a broken one, and Claude then runs none of its hooks).
type GatedKind = 'bash' | 'mcp'
const MATCHER_KINDS: ReadonlyMap<string, readonly GatedKind[]> = new Map([
  ['', ['bash', 'mcp']],
  ['*', ['bash', 'mcp']],
  ['.*', ['bash', 'mcp']],
  ['Bash|mcp__.*', ['bash', 'mcp']],
  ['mcp__.*|Bash', ['bash', 'mcp']],
  ['Bash', ['bash']],
  ['mcp__.*', ['mcp']]
])

/** Whether a hook matcher sends every tool of `kind` to its hooks: no matcher, or one of the exact forms. */
function matcherCovers(matcher: unknown, kind: GatedKind): boolean {
  if (matcher === undefined) {
    return true
  }
  return typeof matcher === 'string' && (MATCHER_KINDS.get(matcher)?.includes(kind) ?? false)
}

/** The script a gate command runs (`/bin/sh "<path>"`); null for any other shape. */
function gateScriptOf(command: string): string | null {
  return /^\/bin\/sh "([^"]+)"$/.exec(command.trim())?.[1] ?? null
}

// Why a bound: the gate script is a few kilobytes; anything far larger is not ours and is not read whole.
const GATE_SCRIPT_MAX_BYTES = 256 * 1024

/** Whether `path` holds this build's gate script byte for byte (Codex 09.12: a script that merely exists may
 *  approve everything). A regular file only: a named pipe would block the main process. */
export async function outgoingGateScriptIsCurrent(path: string): Promise<boolean> {
  try {
    const info = await stat(path)
    return (
      info.isFile() &&
      info.size <= GATE_SCRIPT_MAX_BYTES &&
      (await readFile(path, 'utf8')) === buildOutgoingGateScript()
    )
  } catch {
    return false
  }
}

// The fields of the entry withOutgoingGateHook writes; any other (`if`, `args`, `async`, `shell`…) may
// skip the gate or change how Claude runs the command, so such a hook is not credited (Codex r1 09.12).
const GATE_HOOK_FIELDS = new Set(['type', 'command', 'timeout'])

/** The gate script one hook of an entry runs while holding every tool call until the gate answers, or
 *  null: exactly the shape this build installs — a command hook running the gate script through /bin/sh,
 *  with no other field, and a timeout at least as long as the installed one. */
function blockingGateScript(hook: unknown): string | null {
  if (typeof hook !== 'object' || hook === null || Array.isArray(hook)) {
    return null
  }
  // Why onFailure "block" (Codex r4 09.12): it only makes Claude hold the tool call when the hook fails.
  const failsClosed = (key: string): boolean =>
    key === 'onFailure' && Reflect.get(hook, key) === 'block'
  if (!Object.keys(hook).every((key) => GATE_HOOK_FIELDS.has(key) || failsClosed(key))) {
    return null
  }
  const field = (name: string): unknown => Reflect.get(hook, name)
  const command = field('command')
  const timeout = field('timeout')
  const script =
    typeof command === 'string' && createManagedCommandMatcher(OUTGOING_GATE_SCRIPT_FILE)(command)
      ? gateScriptOf(command)
      : null
  // Why the timeout is required (Codex r1 09.12): without it Claude waits ten minutes (2.1.337), and a
  // gate that times out is a non-blocking error to Claude, so the call goes through.
  const blocks =
    field('type') === 'command' &&
    typeof timeout === 'number' &&
    timeout >= OUTGOING_GATE_TIMEOUT_SECONDS
  return blocks ? script : null
}

/** Custom build (hq-chats-full-access): whether this settings file holds a working gate entry now — one
 *  that takes Bash and connector calls, blocks until the gate answers and runs this build's gate script.
 *  Absent, unreadable or not a regular file → false. Async (Codex r2 09.12): it runs on Electron main. */
export async function outgoingGateHookPresent(
  configPath = getConfigPath(),
  isGateScript: (path: string) => Promise<boolean> = outgoingGateScriptIsCurrent
): Promise<boolean> {
  if (process.platform === 'win32') {
    return false
  }
  let raw: string
  try {
    // Why stat first (ship review 09.12): a named pipe at the path would hang the read.
    if (!(await stat(configPath)).isFile()) {
      return false
    }
    raw = await readFile(configPath, 'utf8')
  } catch {
    return false
  }
  const config = parseHooksJsonText(raw)
  // Why (Codex 08.12): with every hook off Claude never asks the gate — Full access must stay off then.
  if (config && Reflect.get(config, 'disableAllHooks') === true) {
    return false
  }
  const entries: unknown = config?.hooks?.[PRE_TOOL_USE]
  // Why: a hand-edited settings.json may hold anything here; an odd shape means no gate, not a throw.
  if (!Array.isArray(entries)) {
    return false
  }
  const scripts = new Map<string, Promise<boolean>>()
  const runsGate = async (hook: unknown): Promise<boolean> => {
    const script = blockingGateScript(hook)
    if (script === null) {
      return false
    }
    if (!scripts.has(script)) {
      scripts.set(script, isGateScript(script))
    }
    return (await scripts.get(script)) === true
  }
  const gates: unknown[] = []
  for (const definition of entries) {
    const hooks: unknown =
      typeof definition === 'object' && definition !== null
        ? Reflect.get(definition, 'hooks')
        : undefined
    if (Array.isArray(hooks) && (await Promise.all(hooks.map(runsGate))).some(Boolean)) {
      gates.push(definition)
    }
  }
  // Why per kind: two entries may split the work (one for Bash, one for mcp__.*) and still cover both.
  return (['bash', 'mcp'] as const).every((kind) =>
    gates.some((definition) => matcherCovers(Reflect.get(definition as object, 'matcher'), kind))
  )
}
