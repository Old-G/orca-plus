// Custom build (quiet-notifications): which finished agent turns deserve a banner, a sound and a push.
import { HQ_REPORT_BELL_KIND } from '../hq-reports'
import { PULSE_BELL_KIND } from '../pulse-bell'
import type { NotificationDispatchRequest } from './notification-settings-types'

const STRUCTURED_PANE_PREFIX = 'structured-agent-session-'
const TAIL_LINES = 3
const OWNER_WORDS =
  /(?<!\p{L})(?:теб\p{L}*|тобой|тво\p{L}*|ваш\p{L}*|вас|вам|ответа владельца|you|your|yours)(?!\p{L})/iu
const NEEDS_OWNER_MARK = /\bNEEDS DECISION\b|\bBLOCKED\b/
const SKIPPED_FOR_QUESTION = /^(?:не закрывай|чат можно закрывать|дальше по плану)/iu
const QUESTION_END = /[?？][\s»)"'”’*_`\p{Extended_Pictographic}\uFE0F]*$/u
const CLOSE_OK = /^чат можно закрывать/iu
const KEEP_OPEN = /^не закрывай\s*:?\s*(.*)$/iu

export type OwnerAttentionContext = {
  /** Extra names the owner is called by in «Не закрывай: жду …» lines. */
  ownerNames: readonly string[]
  /** The chat was not started by another agent; terminal panes always are the owner's. */
  ownerOpened: boolean
}

function cleanLine(line: string): string {
  return line.replace(/^[\s>*_`#-]+/u, '').replace(/[\s*_`]+$/u, '')
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function mentionsOwner(text: string, ownerNames: readonly string[]): boolean {
  if (OWNER_WORDS.test(text)) {
    return true
  }
  // Why: a name is declined in Russian («Ann» → «Anna»), so it matches as the start of a word.
  return ownerNames
    .map((name) => name.trim())
    .filter(Boolean)
    .some((name) => new RegExp(`(?<!\\p{L})${escapeRegExp(name)}`, 'iu').test(text))
}

/** True when the last assistant message asks the owner something or hands work back to them. */
export function turnNeedsOwner(
  message: string | undefined,
  context: OwnerAttentionContext
): boolean {
  const lines = (message ?? '')
    .split('\n')
    .map(cleanLine)
    .filter((line) => line.length > 0)
  if (lines.length === 0) {
    return false
  }
  if (lines.some((line) => NEEDS_OWNER_MARK.test(line))) {
    return true
  }
  for (const line of lines.slice(-TAIL_LINES)) {
    const keepOpen = KEEP_OPEN.exec(line)
    if (keepOpen && mentionsOwner(keepOpen[1] ?? '', context.ownerNames)) {
      return true
    }
  }
  const lastLine = lines.at(-1) ?? ''
  if (context.ownerOpened && CLOSE_OK.test(lastLine)) {
    return true
  }
  const body = lines.findLast((line) => !SKIPPED_FOR_QUESTION.test(line))
  return body !== undefined && QUESTION_END.test(body)
}

/** The structured chat a notification belongs to; null for a terminal pane. */
export function structuredSessionIdOf(
  request: Pick<NotificationDispatchRequest, 'paneKey' | 'structuredOrigin'>
): string | null {
  if (request.structuredOrigin?.sessionId) {
    return request.structuredOrigin.sessionId
  }
  const pane = request.paneKey
  if (!pane?.startsWith(STRUCTURED_PANE_PREFIX)) {
    return null
  }
  const rest = pane.slice(STRUCTURED_PANE_PREFIX.length)
  const end = rest.indexOf(':')
  return (end === -1 ? rest : rest.slice(0, end)) || null
}

/** Quiet turns keep their bell card but raise no banner, sound, phone push or Slack post. */
export function isQuietNotification(
  request: Pick<
    NotificationDispatchRequest,
    'source' | 'agentState' | 'agentTurnOutcome' | 'agentLastAssistantMessage'
  >,
  context: OwnerAttentionContext
): boolean {
  if (request.source === 'terminal-bell') {
    return true
  }
  if (request.source !== 'agent-task-complete') {
    return false
  }
  if (request.agentState && request.agentState !== 'done') {
    return false
  }
  if (request.agentTurnOutcome && request.agentTurnOutcome !== 'success') {
    return false
  }
  return !turnNeedsOwner(request.agentLastAssistantMessage, context)
}

export type QuietBellContext = {
  ownerNames: readonly string[]
  isAgentOpenedChat?: (sessionId: string) => boolean
}

/** Bell items the quiet rule keeps off the phone: reports, and finished turns that need nobody. */
export function isQuietBellItem(
  item: { kind: string; refId: string | null },
  context: QuietBellContext
): boolean {
  if (item.kind === HQ_REPORT_BELL_KIND) {
    return true
  }
  if (item.kind !== PULSE_BELL_KIND.agentFinished) {
    return false
  }
  let ref: { paneKey?: unknown; full?: unknown; said?: unknown } = {}
  try {
    ref = JSON.parse(item.refId ?? '{}') ?? {}
  } catch {
    return false
  }
  const message =
    typeof ref.full === 'string' ? ref.full : typeof ref.said === 'string' ? ref.said : ''
  const sessionId = structuredSessionIdOf({
    paneKey: typeof ref.paneKey === 'string' ? ref.paneKey : undefined
  })
  return !turnNeedsOwner(message, {
    ownerNames: context.ownerNames,
    ownerOpened: !sessionId || context.isAgentOpenedChat?.(sessionId) !== true
  })
}
