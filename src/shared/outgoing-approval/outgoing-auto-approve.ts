// Custom build (auto-approve, owner 21.12): agent actions pass the gate without a card (still journaled)
// except messages to people and irreversible prod, which stay on a card unless their switch is off.
import type { OutgoingAction } from './outgoing-action'
import { SCHEMA_MIGRATION, writesSql } from './outgoing-remote-write'
import { classifyShellCommandAll, joinShellContinuations } from './outgoing-shell-rules'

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

export type OutgoingHoldClass = 'message' | 'prod' | 'other'

const DELETE_OPERATION = /delete|destroy|purge|wipe|erase|deletion/i
const PEOPLE_SERVICE =
  /slack|clickup|gmail|e-?mail|mail|telegram|zoho|discord|twilio|whatsapp|sms|teams|intercom|justcall|klaviyo|calendar/i
const SEND_OPERATION =
  /message|email|comment|reply|send|post|invite|notify|forward|schedule|rewrite task/i
const PROD_OPERATIONS = new Set([
  'remote|delete on a server or database',
  'remote|remote deletion',
  'deploy|destroy'
])
const DB_WRITE_OPERATION = 'remote|write to a server database or config'

/** `command` is the shell text of a Bash call (null for other tools); it tells a database write from a config one. */
export function outgoingHoldClass(
  action: OutgoingAction,
  command: string | null
): OutgoingHoldClass {
  const key = `${action.service.toLowerCase()}|${action.operation.toLowerCase()}`
  if (PROD_OPERATIONS.has(key)) {
    return 'prod'
  }
  if (key === DB_WRITE_OPERATION) {
    const text = joinShellContinuations(command ?? action.body)
    return SCHEMA_MIGRATION.test(text) || writesSql(text) ? 'prod' : 'other'
  }
  if (/database/i.test(action.operation)) {
    return 'prod'
  }
  if (DELETE_OPERATION.test(action.operation)) {
    return 'other'
  }
  if (
    action.draftKind !== 'other' ||
    PEOPLE_SERVICE.test(action.service) ||
    SEND_OPERATION.test(action.operation)
  ) {
    return 'message'
  }
  return 'other'
}

export function autoApprovesOutgoing(
  settings: OrcaPlusAutoApprove,
  action: OutgoingAction,
  command: string | null
): boolean {
  if (!settings.agentActions) {
    return false
  }
  const held = outgoingHoldClass(action, command)
  return held === 'other' || (held === 'message' ? !settings.holdMessages : !settings.holdProd)
}

/** A Bash call is judged on every rule that holds it, so a pass for one part never covers a prod part. */
export function autoApprovesCall(
  settings: OrcaPlusAutoApprove,
  action: OutgoingAction,
  call: { toolName: string; toolInput: Record<string, unknown>; cwd: string | null }
): boolean {
  const command = typeof call.toolInput.command === 'string' ? call.toolInput.command : null
  const all = call.toolName === 'Bash' ? classifyShellCommandAll(command, call.cwd) : []
  return (all.length > 0 ? all : [action]).every((held) =>
    autoApprovesOutgoing(settings, held, command)
  )
}
