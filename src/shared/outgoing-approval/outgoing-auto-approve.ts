// Custom build (auto-approve, owner 21.12): agent actions pass the gate without a card (still journaled)
// except messages to people and irreversible prod, which stay on a card unless their switch is off.
import type { OutgoingAction, OutgoingHoldClass } from './outgoing-action'
import { defaultHoldClass } from './outgoing-hold-class'
import { approvesOnOwnHosts } from './outgoing-own-hosts'
import { classifyShellCommandAll } from './outgoing-shell-rules'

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

/** A Bash call is judged on every rule that holds it, so a pass for one part never covers a prod part.
 *  `ownHosts`: the owner's servers, where a write or a .env edit over ssh passes (none = card). */
export function autoApprovesCall(
  settings: OrcaPlusAutoApprove,
  action: OutgoingAction,
  call: { toolName: string; toolInput: Record<string, unknown>; cwd: string | null },
  ownHosts: readonly string[] = []
): boolean {
  if (!settings.agentActions) {
    return false
  }
  const command = typeof call.toolInput.command === 'string' ? call.toolInput.command : null
  const all = call.toolName === 'Bash' ? classifyShellCommandAll(command, call.cwd) : []
  // Owner 22.12: a server name alone no longer holds — 272 cards in 36 h were reads and notes, all
  // approved. Writes and deletes on a server are held by their own rules as prod.
  const classes = (all.length > 0 ? all : [action]).map(outgoingHoldClass)
  if (classes.every((held) => passes(settings, held))) {
    return true
  }
  return (
    command !== null &&
    all.length > 0 &&
    approvesOnOwnHosts(
      command,
      all,
      ownHosts,
      (held) => passes(settings, outgoingHoldClass(held)),
      (local) => classifyShellCommandAll(local, call.cwd).length > 0
    )
  )
}
