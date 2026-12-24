import { createHash } from 'node:crypto'
import type { OutgoingAction } from '../../../shared/outgoing-approval/outgoing-action'
import { classifyOutgoingToolCall } from '../../../shared/outgoing-approval/outgoing-action-classifier'
import { parseMcpToolName } from '../../../shared/outgoing-approval/outgoing-mcp-rules'
import {
  autoApprovesCall,
  DEFAULT_ORCA_PLUS_AUTO_APPROVE,
  outgoingHoldClass
} from '../../../shared/outgoing-approval/outgoing-auto-approve'

/** What a chat asks for. `requestId` stays the same when the chat repeats the same ask. */
export type SendAsk = {
  asker: string
  requestId: string
  toolName: string
  toolInput: Record<string, unknown>
  cwd?: string | null
  /** Absolute paths. */
  attachments?: readonly string[]
}

export type SendCall = {
  toolName: string
  toolInput: Record<string, unknown>
  cwd: string | null
  attachments: string[]
}

export type SendVerdict = { action: OutgoingAction; needsCard: boolean; isMessage: boolean }
export type SendJudge = (call: SendCall) => SendVerdict | null

const filled = (value: unknown): value is string => typeof value === 'string' && value.trim() !== ''

/** Throws on anything it cannot read: a malformed ask is stopped, never waved through. */
export function readAsk(ask: SendAsk): { key: string; call: SendCall } {
  const { asker, requestId, toolName, toolInput, attachments = [], cwd = null } = ask
  if (!filled(asker) || !filled(requestId) || !filled(toolName)) {
    throw new Error('the request names no asker, id or tool')
  }
  if (!toolInput || typeof toolInput !== 'object' || Array.isArray(toolInput)) {
    throw new Error('the request has no readable input')
  }
  if (toolName === 'Bash' && !filled(toolInput.command)) {
    throw new Error('the command is not readable')
  }
  if (!Array.isArray(attachments) || !attachments.every((path) => filled(path))) {
    throw new Error('the attachments are not readable')
  }
  if (cwd !== null && typeof cwd !== 'string') {
    throw new Error('the folder is not readable')
  }
  return {
    key: JSON.stringify([asker, requestId]),
    // Why through JSON: the hash must come out the same after a restart reads the call back.
    call: JSON.parse(JSON.stringify({ toolName, toolInput, cwd, attachments })) as SendCall
  }
}

/** Orca+'s own rules: null is a read; people, money, the live base and the irreversible need a card. */
export const judgeByOrcaRules: SendJudge = (call) => {
  if (call.toolName.startsWith('mcp__') && !parseMcpToolName(call.toolName)) {
    throw new Error('the tool name is not readable')
  }
  const action = classifyOutgoingToolCall(call.toolName, call.toolInput, call.cwd)
  return (
    action && {
      action,
      needsCard: !autoApprovesCall(DEFAULT_ORCA_PLUS_AUTO_APPROVE, action, call),
      isMessage: outgoingHoldClass(action) === 'message'
    }
  )
}

/** Key order is not content. */
function inKeyOrder(_key: string, value: unknown): unknown {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
    : value
}

/** One digest of all that leaves: the text, the addressee and what the files hold. */
export function hashSend(
  call: SendCall,
  files: readonly { path: string; sha256: string }[]
): string {
  const parts = [
    call.toolName,
    JSON.stringify(call.toolInput, inKeyOrder),
    call.toolName === 'Bash' ? call.cwd : null,
    files.map((file) => [file.path, file.sha256])
  ]
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}
