// Custom build (outgoing-approval): an agent tool call that reaches people or systems outside this
// machine, held until the owner approves it in the bell.
import type { PulseDraftKind } from '../pulse-types'

/** What auto-approve may do with a held call: a message to people, irreversible prod, or other agent work. */
export type OutgoingHoldClass = 'message' | 'prod' | 'other'

export type OutgoingAction = {
  /** Who receives it: `Slack`, `ClickUp`, `git`, `ssh`, `HTTP`… */
  service: string
  /** What happens, in a few words: `send message`, `push`, `POST request`. */
  operation: string
  draftKind: PulseDraftKind
  /** Channel, task, host or recipient, when the call names one. */
  target: string | null
  /** The text the card shows — the message or the command. */
  body: string
  /** `tool_input` key that Edit replaces with the approved text; null means not editable. */
  editField: string | null
  /** Set by the rule that held the call; absent reads as a held class. */
  hold?: OutgoingHoldClass
}

/** The held tool call, stored with its draft so a decision can answer the waiting hook. */
export type OutgoingDraftCall = {
  agent: string
  toolName: string
  toolInput: Record<string, unknown>
  toolUseId: string | null
  sessionId: string | null
  cwd: string | null
  /** Terminal pane, when the agent runs in one. */
  paneKey: string | null
  /** Native chat session, when the agent runs in one. */
  agentSessionId: string | null
  service: string
  operation: string
  editField: string | null
}

export const MAX_OUTGOING_BODY_LENGTH = 20_000

/** Why no edit past the limit: the card's text replaces the field, and would run without its end. */
export function shownText(
  text: string,
  editField: string | null
): Pick<OutgoingAction, 'body' | 'editField'> {
  const hidden = text.length - MAX_OUTGOING_BODY_LENGTH
  return hidden > 0
    ? {
        body: `${text.slice(0, MAX_OUTGOING_BODY_LENGTH)}\n[${hidden} more characters are not shown]`,
        editField: null
      }
    : { body: text, editField }
}

export function readInputString(input: unknown, key: string): string | null {
  if (!input || typeof input !== 'object') {
    return null
  }
  const value: unknown = Reflect.get(input, key)
  return typeof value === 'string' ? value : null
}

function nullableString(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

/** Reads a stored call back; anything malformed reads as no call rather than a crash. */
export function parseOutgoingDraftCall(json: string | null): OutgoingDraftCall | null {
  if (!json) {
    return null
  }
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch {
    return null
  }
  if (!value || typeof value !== 'object') {
    return null
  }
  const field = (key: string): unknown => Reflect.get(value, key)
  const toolName = field('toolName')
  const toolInput = field('toolInput')
  if (
    typeof toolName !== 'string' ||
    !toolInput ||
    typeof toolInput !== 'object' ||
    Array.isArray(toolInput)
  ) {
    return null
  }
  return {
    agent: nullableString(field('agent')) ?? 'claude',
    toolName,
    toolInput: Object.fromEntries(Object.entries(toolInput)),
    toolUseId: nullableString(field('toolUseId')),
    sessionId: nullableString(field('sessionId')),
    cwd: nullableString(field('cwd')),
    paneKey: nullableString(field('paneKey')),
    agentSessionId: nullableString(field('agentSessionId')),
    service: nullableString(field('service')) ?? '',
    operation: nullableString(field('operation')) ?? '',
    editField: nullableString(field('editField'))
  }
}
