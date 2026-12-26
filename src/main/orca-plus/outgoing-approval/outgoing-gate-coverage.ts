// Custom build (outgoing-approval): which tool calls the gate entries of a Claude settings file hold. Read by
// the Full access check and by the ship, which runs it without node_modules: keep the imports to what
// scripts/orca-plus-shared-hooks-compare.ts can load.
import { createManagedCommandMatcher } from '../../agent-hooks/installation/commands/managed-hook-command-matching'
import { OUTGOING_GATE_SCRIPT_FILE } from './outgoing-gate-hook-script'

// Why: the agent waits until the owner presses a button; a week bounds a call nobody will ever answer.
export const OUTGOING_GATE_TIMEOUT_SECONDS = 7 * 24 * 60 * 60

// Why whole kinds (Codex 09.12): the gate holds plain commands and every connector call alike, so an entry
// must send all of Bash or all of `mcp__` to it — a Bash-only entry, or one naming a few tools, lets the
// other sends through. Only exact matcher strings known to cover a whole kind count (Codex r2 09.12: a
// part of a longer expression may sit beside a broken one, and Claude then runs none of its hooks).
type GatedKind = 'bash' | 'mcp'
const GATED_KINDS: readonly GatedKind[] = ['bash', 'mcp']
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

// The fields of the entry withOutgoingGateHook writes; any other (`if`, `args`, `async`, `shell`…) may
// skip the gate or change how Claude runs the command, so such a hook is not credited (Codex r1 09.12).
const GATE_HOOK_FIELDS = new Set(['type', 'command', 'timeout'])

/** The gate one hook of an entry runs while holding every tool call until the gate answers, or
 *  null: exactly the shape this build installs — a command hook running the gate script through /bin/sh,
 *  with no other field, and a timeout at least as long as the installed one. */
function blockingGate(hook: unknown): Omit<OutgoingGateEntry, 'kinds'> | null {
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
  return blocks && script !== null ? { script, failsClosed: field('onFailure') === 'block' } : null
}

/** One working gate hook: the calls its entry sends to it and the script that answers. */
export type OutgoingGateEntry = {
  kinds: readonly GatedKind[]
  script: string
  /** Claude holds the call too when the hook itself fails. */
  failsClosed: boolean
}

/** The working gate hooks among PreToolUse entries. A hand-edited file may hold anything here; an odd shape
 *  means no gate, not a throw. */
export function outgoingGateEntries(preToolUse: unknown): OutgoingGateEntry[] {
  return (Array.isArray(preToolUse) ? preToolUse : []).flatMap((definition: unknown) => {
    if (typeof definition !== 'object' || definition === null) {
      return []
    }
    const hooks: unknown = Reflect.get(definition, 'hooks')
    const kinds = GATED_KINDS.filter((kind) =>
      matcherCovers(Reflect.get(definition, 'matcher'), kind)
    )
    return (Array.isArray(hooks) ? hooks : []).flatMap((hook: unknown) => {
      const gate = blockingGate(hook)
      return gate ? [{ kinds, ...gate }] : []
    })
  })
}

/** Whether these gates together hold every plain command and every connector call. */
export function outgoingGateCovers(gates: readonly OutgoingGateEntry[]): boolean {
  return GATED_KINDS.every((kind) => gates.some((gate) => gate.kinds.includes(kind)))
}
