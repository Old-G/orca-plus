// Custom build (outgoing-approval): keeps exactly one PreToolUse entry for the gate in Claude's user
// settings and the script it runs in ~/.orca/agent-hooks, shared by every Orca+ instance like the status hook.
import { readFileSync, statSync } from 'node:fs'
import { getConfigPath } from '../../claude/hooks/hook-settings'
import { createManagedCommandMatcher } from '../../agent-hooks/installation/commands/managed-hook-command-matching'
import { getSharedManagedScriptPath } from '../../agent-hooks/installation/scripts/managed-hook-script-path'
import { readHooksJson } from '../../agent-hooks/installation/configuration/hooks-json-read'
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
  return { ...config, hooks: { ...config.hooks, [PRE_TOOL_USE]: [...others, gate] } }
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
  return { ...config, hooks: { ...config.hooks, [POST_TOOL_USE]: [...others, sent] } }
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

// Why these names (Codex 09.12): the gate holds plain commands and outgoing connector calls alike, so a
// matcher must send both kinds to it — a Bash-only entry lets a Slack or ClickUp send through.
const GATED_TOOLS = [
  'Bash',
  'mcp__claude_ai_Slack__slack_send_message',
  'mcp__clickup__clickup_create_task_comment',
  'mcp__any__tool'
]

/** Whether a hook matcher sends `tool` to its hooks, as Claude reads it: none or `*` is every tool,
 *  otherwise a regular expression over the tool name. */
function matcherTakes(matcher: unknown, tool: string): boolean {
  if (matcher === undefined || matcher === '' || matcher === '*') {
    return true
  }
  if (typeof matcher !== 'string') {
    return false
  }
  try {
    return new RegExp(`^(?:${matcher})$`).test(tool)
  } catch {
    return false
  }
}

/** The script a gate command runs (`/bin/sh "<path>"`); null for any other shape. */
function gateScriptOf(command: string): string | null {
  return /^\/bin\/sh "([^"]+)"$/.exec(command.trim())?.[1] ?? null
}

// Why a bound: the gate script is a few kilobytes; anything far larger is not ours and is not read whole.
const GATE_SCRIPT_MAX_BYTES = 256 * 1024

/** Whether `path` holds this build's gate script byte for byte (Codex 09.12: a script that merely exists may
 *  approve everything). A regular file only: a named pipe would block the main process. */
export function outgoingGateScriptIsCurrent(path: string): boolean {
  try {
    const stat = statSync(path)
    return (
      stat.isFile() &&
      stat.size <= GATE_SCRIPT_MAX_BYTES &&
      readFileSync(path, 'utf8') === buildOutgoingGateScript()
    )
  } catch {
    return false
  }
}

/** Whether one hook of an entry holds the tool call until the gate answers: a command hook that is not
 *  async (Claude does not wait for those), runs the gate script and may wait as long as the installed one. */
function blockingGateHook(hook: unknown, isGateScript: (path: string) => boolean): boolean {
  if (typeof hook !== 'object' || hook === null) {
    return false
  }
  const field = (name: string): unknown => Reflect.get(hook, name)
  const command = field('command')
  const timeout = field('timeout')
  const script =
    typeof command === 'string' && createManagedCommandMatcher(OUTGOING_GATE_SCRIPT_FILE)(command)
      ? gateScriptOf(command)
      : null
  return (
    (field('type') === undefined || field('type') === 'command') &&
    field('async') !== true &&
    field('asyncRewake') !== true &&
    // Why: a gate that times out is a non-blocking error to Claude, and the call goes through.
    (timeout === undefined ||
      (typeof timeout === 'number' && timeout >= OUTGOING_GATE_TIMEOUT_SECONDS)) &&
    script !== null &&
    isGateScript(script)
  )
}

/** Custom build (hq-chats-full-access): whether this settings file holds a working gate entry now — one
 *  that takes Bash and connector calls, blocks until the gate answers and runs this build's gate script.
 *  Absent, unreadable or not a regular file → false. */
export function outgoingGateHookPresent(
  configPath = getConfigPath(),
  isGateScript: (path: string) => boolean = outgoingGateScriptIsCurrent
): boolean {
  if (process.platform === 'win32') {
    return false
  }
  try {
    // Why first (ship review 09.12): readHooksJson opens the path, and a named pipe would block here.
    if (!statSync(configPath).isFile()) {
      return false
    }
  } catch {
    return false
  }
  const config = readHooksJson(configPath)
  // Why (Codex 08.12): with every hook off Claude never asks the gate — Full access must stay off then.
  if (config && Reflect.get(config, 'disableAllHooks') === true) {
    return false
  }
  const entries: unknown = config?.hooks?.[PRE_TOOL_USE]
  // Why: a hand-edited settings.json may hold anything here; an odd shape means no gate, not a throw.
  if (!Array.isArray(entries)) {
    return false
  }
  const gates = entries.filter(
    (definition: unknown) =>
      typeof definition === 'object' &&
      definition !== null &&
      Array.isArray(Reflect.get(definition, 'hooks')) &&
      (Reflect.get(definition, 'hooks') as unknown[]).some((hook) =>
        blockingGateHook(hook, isGateScript)
      )
  )
  // Why per tool: two entries may split the work (one for Bash, one for mcp__.*) and still cover both.
  return GATED_TOOLS.every((tool) =>
    gates.some((definition) => matcherTakes(Reflect.get(definition as object, 'matcher'), tool))
  )
}
