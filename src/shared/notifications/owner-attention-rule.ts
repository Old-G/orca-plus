// Custom build (quiet-notifications): which finished agent turns deserve a banner, a sound and a push.
import { AGENT_STATUS_MAX_FIELD_LENGTH } from '../agent-status/contracts/agent-status-field-normalization'
import { HQ_REPORT_BELL_KIND } from '../hq-reports'
import { AGENT_FINISHED_FULL_REPLY_MAX, PULSE_BELL_KIND } from '../pulse-bell'
import type { NotificationDispatchRequest } from './notification-settings-types'

const STRUCTURED_PANE_PREFIX = 'structured-agent-session-'
const TAIL_LINES = 3
// Why: \uXXXX keeps the orcad server bundle ASCII; the words are теб*, тобой, тво*, ваш*, вас, вам, «ответа владельца».
const OWNER_WORDS =
  /(?<!\p{L})(?:\u0442\u0435\u0431\p{L}*|\u0442\u043e\u0431\u043e\u0439|\u0442\u0432\u043e\p{L}*|\u0432\u0430\u0448\p{L}*|\u0432\u0430\u0441|\u0432\u0430\u043c|\u043e\u0442\u0432\u0435\u0442\u0430 \u0432\u043b\u0430\u0434\u0435\u043b\u044c\u0446\u0430|you|your|yours)(?!\p{L})/iu
const NEEDS_OWNER_MARK = /\bNEEDS DECISION\b|\bBLOCKED\b/
// «не закрывай» | «чат можно закрывать» | «дальше по плану»
const SKIPPED_FOR_QUESTION =
  /^(?:\u043d\u0435 \u0437\u0430\u043a\u0440\u044b\u0432\u0430\u0439|\u0447\u0430\u0442 \u043c\u043e\u0436\u043d\u043e \u0437\u0430\u043a\u0440\u044b\u0432\u0430\u0442\u044c|\u0434\u0430\u043b\u044c\u0448\u0435 \u043f\u043e \u043f\u043b\u0430\u043d\u0443)/iu
// Also fullwidth «？», closing «»», «”», «’».
const QUESTION_END = /[?\uff1f][\s\u00bb)"'\u201d\u2019*_`\p{Extended_Pictographic}\uFE0F]*$/u
// «чат можно закрывать»
const CLOSE_OK =
  /^\u0447\u0430\u0442 \u043c\u043e\u0436\u043d\u043e \u0437\u0430\u043a\u0440\u044b\u0432\u0430\u0442\u044c/iu
// «не закрывай: …»
const KEEP_OPEN = /^\u043d\u0435 \u0437\u0430\u043a\u0440\u044b\u0432\u0430\u0439\s*:?\s*(.*)$/iu
// The same words anywhere in a preview, whose line breaks are gone.
const ANY_KEEP_OPEN = /\u043d\u0435 \u0437\u0430\u043a\u0440\u044b\u0432\u0430\u0439/iu
const ANY_CLOSE_OK =
  /\u0447\u0430\u0442 \u043c\u043e\u0436\u043d\u043e \u0437\u0430\u043a\u0440\u044b\u0432\u0430\u0442\u044c/iu
const ANY_QUESTION = /[?\uff1f]/u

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

/**
 * Custom build (quiet-notifications, Codex 22.12): a preview loses the reply's line breaks and its
 * end past `maxLength`, so it proves a quiet turn only when it is the whole reply and nothing in it
 * could ask for the owner; an unknown reply stays loud.
 */
export function previewMayNeedOwner(
  preview: string | undefined,
  maxLength: number,
  context: OwnerAttentionContext
): boolean {
  // Why: a cut preview can end on a folded line break that a reader trims, or one short where a split emoji was dropped.
  if (!preview?.trim() || preview.length >= maxLength - 1) {
    return true
  }
  return (
    NEEDS_OWNER_MARK.test(preview) ||
    ANY_QUESTION.test(preview) ||
    ANY_KEEP_OPEN.test(preview) ||
    (context.ownerOpened && ANY_CLOSE_OK.test(preview))
  )
}

/**
 * Quiet turns keep their bell card but raise no banner, sound, phone push or Slack post.
 * `previewMaxLength`: the reply is a one-line preview cut at that length.
 */
export function isQuietNotification(
  request: Pick<
    NotificationDispatchRequest,
    'source' | 'agentState' | 'agentTurnOutcome' | 'agentLastAssistantMessage'
  >,
  context: OwnerAttentionContext,
  previewMaxLength?: number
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
  return previewMaxLength === undefined
    ? !turnNeedsOwner(request.agentLastAssistantMessage, context)
    : !previewMayNeedOwner(request.agentLastAssistantMessage, previewMaxLength, context)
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
  let ref: { paneKey?: unknown; full?: unknown } = {}
  try {
    ref = JSON.parse(item.refId ?? '{}') ?? {}
  } catch {
    return false
  }
  const sessionId = structuredSessionIdOf({
    paneKey: typeof ref.paneKey === 'string' ? ref.paneKey : undefined
  })
  const full = typeof ref.full === 'string' ? ref.full : undefined
  if (sessionId) {
    // Why: a native chat's reply arrives as its one-line status preview.
    return !previewMayNeedOwner(full, AGENT_STATUS_MAX_FIELD_LENGTH, {
      ownerNames: context.ownerNames,
      ownerOpened: context.isAgentOpenedChat?.(sessionId) !== true
    })
  }
  // A terminal's reply keeps its lines; past the bell's cap its end is unknown.
  return (
    !!full?.trim() &&
    full.length < AGENT_FINISHED_FULL_REPLY_MAX &&
    !turnNeedsOwner(full, { ownerNames: context.ownerNames, ownerOpened: true })
  )
}
