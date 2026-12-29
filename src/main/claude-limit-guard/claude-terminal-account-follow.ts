// Custom build (claude-limit-guard): a Claude terminal keeps the account folder it started in, so after
// a switch it is restarted in place on the selected account; "continue" alone would hit the old one.
import { awaitWithinDeadline } from '../../shared/concurrency/promise-timeout-fallback'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS } from '../runtime/session-lifecycle/projection/automatic-pane-move'
import type { ClaudeTerminalMove } from './claude-limit-stops-deps'

export function claudeTerminalAccountId(
  runtime: OrcaRuntimeService,
  paneKey: string,
  activeAccountId: string | null
): string | null | undefined {
  const terminal = runtime.parts.usageLimits
    .getAutomaticSwitchRuntime()
    .adapters.get('claude')?.terminal
  const pane = terminal?.paneForKey?.(paneKey)
  const account = pane && terminal?.paneAccount(pane)
  // Why: an account without a folder of its own launches on the base sign-in.
  return account !== undefined && account === terminal?.hostAccount() ? activeAccountId : account
}

/** Whether a switch would restart Claude in this pane: not after Claude quit, nor on another host. */
export function claudeTerminalWouldRestart(runtime: OrcaRuntimeService, paneKey: string): boolean {
  const terminal = runtime.parts.usageLimits
    .getAutomaticSwitchRuntime()
    .adapters.get('claude')?.terminal
  return !terminal?.paneForKey || terminal.paneForKey(paneKey) !== null
}

export async function moveClaudeTerminalToActiveAccount(
  runtime: OrcaRuntimeService,
  paneKey: string,
  mayRestart: boolean,
  log: (message: string) => void
): Promise<ClaudeTerminalMove> {
  const { adapters, paneMover } = runtime.parts.usageLimits.getAutomaticSwitchRuntime()
  const terminal = adapters.get('claude')?.terminal
  const pane = terminal?.paneForKey?.(paneKey)
  if (!terminal || !pane || !mayRestart) {
    log(
      `terminal ${paneKey} not restarted: ${mayRestart ? 'no pane' : 'running sessions are kept'}`
    )
    return 'stays'
  }
  const deadline = Date.now() + TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS
  const move = await paneMover.movePane('claude', terminal, pane, { selected: true, deadline })
  if (!move.moved) {
    log(`terminal ${paneKey} not restarted: ${move.reason}`)
    return 'stays'
  }
  const accepted = await awaitWithinDeadline(
    move.followupAccepted ?? Promise.resolve(false),
    deadline,
    Date.now
  )
  return accepted.ok && accepted.value ? 'continued' : 'restarted'
}

export async function claudeTerminalHoldsDraft(
  runtime: OrcaRuntimeService,
  paneKey: string
): Promise<boolean | null> {
  const terminal = runtime.parts.usageLimits
    .getAutomaticSwitchRuntime()
    .adapters.get('claude')?.terminal
  const pane = terminal?.paneForKey?.(paneKey)
  return pane ? runtime.parts.input.readUnsentText(pane.pty.ptyId, true) : null
}
