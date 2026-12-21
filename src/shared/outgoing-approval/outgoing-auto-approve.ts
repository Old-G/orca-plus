// Custom build (auto-approve, owner 21.12): agent actions pass the gate without a card (still journaled)
// except messages to people and irreversible prod, which stay on a card unless their switch is off.
import type { OutgoingAction, OutgoingHoldClass } from './outgoing-action'
import { defaultHoldClass, lossesOnServer } from './outgoing-hold-class'
import { isOwnRemoteWork, REMOTE_DESTRUCTION } from './outgoing-remote-own-rules'
import { isExplicitSqlRead } from './outgoing-remote-read'
import { REMOTE_CALL } from './outgoing-shell-remote'
import { classifyShellCommandAll, joinShellContinuations } from './outgoing-shell-rules'

export type { OutgoingHoldClass }

export type OrcaPlusAutoApprove = {
  agentActions: boolean
  holdMessages: boolean
  holdProd: boolean
}

export const DEFAULT_ORCA_PLUS_AUTO_APPROVE: OrcaPlusAutoApprove = {
  agentActions: true,
  holdMessages: true,
  holdProd: true
}

export function orcaPlusAutoApprove(settings: {
  orcaPlusAutoApprove?: Partial<OrcaPlusAutoApprove> | null
}): OrcaPlusAutoApprove {
  const set = settings.orcaPlusAutoApprove
  const pick = (key: keyof OrcaPlusAutoApprove): boolean =>
    typeof set?.[key] === 'boolean' ? set[key] : DEFAULT_ORCA_PLUS_AUTO_APPROVE[key]
  return {
    agentActions: pick('agentActions'),
    holdMessages: pick('holdMessages'),
    holdProd: pick('holdProd')
  }
}

/** A one-key patch lands on what is stored, so quick toggles from the renderer never undo each other. */
export function mergeOrcaPlusAutoApprove(
  stored: Partial<OrcaPlusAutoApprove> | null | undefined,
  patch: Partial<OrcaPlusAutoApprove> | null | undefined
): Partial<OrcaPlusAutoApprove> {
  const keys = ['agentActions', 'holdMessages', 'holdProd'] as const
  const merged: Partial<OrcaPlusAutoApprove> = {}
  for (const key of keys) {
    const value = typeof patch?.[key] === 'boolean' ? patch[key] : stored?.[key]
    if (typeof value === 'boolean') {
      merged[key] = value
    }
  }
  return merged
}

export function outgoingHoldClass(action: OutgoingAction): OutgoingHoldClass {
  return action.hold ?? defaultHoldClass(action.draftKind)
}

function passes(settings: OrcaPlusAutoApprove, held: OutgoingHoldClass): boolean {
  return held === 'other' || (held === 'message' ? !settings.holdMessages : !settings.holdProd)
}

export function autoApprovesOutgoing(
  settings: OrcaPlusAutoApprove,
  action: OutgoingAction
): boolean {
  return settings.agentActions && passes(settings, outgoingHoldClass(action))
}

/** Why the whole command: a rule that held a `.env` read cannot see the server teardown next to it. */
function remoteProd(command: string): boolean {
  const joined = joinShellContinuations(command)
  return (
    REMOTE_CALL.test(joined) &&
    !isExplicitSqlRead(joined) &&
    lossesOnServer(joined, isOwnRemoteWork, REMOTE_DESTRUCTION)
  )
}

/** A Bash call is judged on every rule that holds it, so a pass for one part never covers a prod part. */
export function autoApprovesCall(
  settings: OrcaPlusAutoApprove,
  action: OutgoingAction,
  call: { toolName: string; toolInput: Record<string, unknown>; cwd: string | null }
): boolean {
  const command = typeof call.toolInput.command === 'string' ? call.toolInput.command : null
  const all = call.toolName === 'Bash' ? classifyShellCommandAll(command, call.cwd) : []
  const classes = (all.length > 0 ? all : [action]).map(outgoingHoldClass)
  if (call.toolName === 'Bash' && command && remoteProd(command)) {
    classes.push('prod')
  }
  return settings.agentActions && classes.every((held) => passes(settings, held))
}
