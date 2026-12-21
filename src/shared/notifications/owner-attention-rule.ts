// Custom build (quiet-notifications): which finished agent turns deserve a banner, a sound and a push.
import type { NotificationDispatchRequest } from './notification-settings-types'

const STRUCTURED_PANE_PREFIX = 'structured-agent-session-'
const TAIL_LINES = 3
const OWNER_WORDS = [
  'тебя',
  'тебе',
  'твоего',
  'твоей',
  'твой',
  'твоё',
  'ответа владельца',
  'you',
  'your'
]
const FOOTER = /^(?:не закрывай|чат можно закрывать)/iu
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

function mentionsOwner(text: string, ownerNames: readonly string[]): boolean {
  const lower = text.toLowerCase()
  return [...OWNER_WORDS, ...ownerNames.map((name) => name.trim().toLowerCase())]
    .filter(Boolean)
    .some((word) => {
      let from = lower.indexOf(word)
      while (from !== -1) {
        const before = lower.slice(0, from).at(-1)
        const after = lower.slice(from + word.length)[0]
        if (!(before && /\p{L}/u.test(before)) && !(after && /\p{L}/u.test(after))) {
          return true
        }
        from = lower.indexOf(word, from + 1)
      }
      return false
    })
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
  const tail = lines.slice(-TAIL_LINES)
  if (tail.some((line) => /\bNEEDS DECISION\b|\bBLOCKED\b/.test(line))) {
    return true
  }
  for (const line of tail) {
    const keepOpen = KEEP_OPEN.exec(line)
    if (keepOpen && mentionsOwner(keepOpen[1] ?? '', context.ownerNames)) {
      return true
    }
  }
  const lastLine = lines.at(-1) ?? ''
  if (context.ownerOpened && CLOSE_OK.test(lastLine)) {
    return true
  }
  const body = lines.findLast((line) => !FOOTER.test(line))
  return body !== undefined && /[?？]$/u.test(body)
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
