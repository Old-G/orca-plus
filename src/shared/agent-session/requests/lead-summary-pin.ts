// Custom build (lead-summary-pin, owner 22.12): a lead answers every chat report with a turn of its own,
// so «that is the same measurement» replaced the summary its card showed. Here is the one rule for which
// answer the cards show; the chat itself keeps every answer. Any doubt shows the newest answer.
// Why: \uXXXX keeps the orcad server bundle ASCII.
import type { AgentJournalTypedBy } from '../journal/agent-journal-typed-by'

/** The answer a lead's cards keep showing while its newest one adds nothing for the owner. */
export type LeadSummary = {
  itemId: string
  /** One-line preview, as `lastAssistantMessage` is. */
  text: string
}

/** What a chat's card says its agent said last. */
export function cardAnswerOf(summary: {
  leadSummary?: LeadSummary
  lastAssistantMessage?: string
}): string | undefined {
  return summary.leadSummary?.text || summary.lastAssistantMessage
}

/** What the host knows of a lead's chat when it picks that answer. */
export type LeadSession = {
  /** «Names that mean you» from the notification settings. */
  ownerNames: string[]
}

const ORCA_HEAD = /^Orca\+ \u00b7 .*$/gmu
// «HQ+» is the owner typing in HQ+, so their message is never one of these.
const AUTOMATIC_HEAD =
  /^Orca\+ \u00b7 (?:(?:TURN REPORT|DONE|BLOCKED|NEEDS DECISION|WAITING FOR LEAD) \u00b7 |a message from thread (?!HQ\+)|\d+ messages to this Lead, |you lead (?:one|\d+) more chats? now, |you are no longer the Lead: |your Lead changed |you have a Lead now |(?:one|\d+) of your chats )/u

/** True only for a message Orca+ or another chat put into the lead's chat by itself. */
export function isAutomaticLeadPrompt(
  text: string,
  typedBy: AgentJournalTypedBy | undefined
): boolean {
  if (typedBy && typedBy.by !== 'agent') {
    return false
  }
  const heads = text.trimStart().match(ORCA_HEAD) ?? []
  // Why every head: messages held for a lead arrive as one, the owner's own among them.
  return AUTOMATIC_HEAD.test(text.trimStart()) && heads.every((head) => AUTOMATIC_HEAD.test(head))
}

const SHORT_ANSWER_CHARS = 400
// A list, a table, a heading or a bold lead line: the shape of a summary.
const SUMMARY_SHAPE = /^\s*(?:[-*\u2022]\s|\d+[.)]\s|\||#{1,6}\s|\*\*)/mu
// «от тебя (сейчас, пока) ничего не нужно»
const NOTHING_FROM_OWNER =
  /(?<!\p{L})\u043e\u0442 \u0442\u0435\u0431\u044f (?:\p{L}+ )?\u043d\u0438\u0447\u0435\u0433\u043e \u043d\u0435 (?:\u043d\u0443\u0436\u043d\u043e|\u0442\u0440\u0435\u0431\u0443\u0435\u0442\u0441\u044f|\u043d\u0430\u0434\u043e)/giu
// тебе, твой, ваш, «владелец», you; a question; a stop; breakage, restart, risk, money; an approval.
const FOR_OWNER =
  /[?\uff1f]|\b(?:NEEDS DECISION|BLOCKED|you|your|owner|error|failed|restart|approve)\b|(?<!\p{L})(?:\u0442\u0435\u0431|\u0442\u043e\u0431\u043e|\u0442\u0432\u043e[\u0439\u0438\u044f\u0435\u0451\u044e]|\u0442\u044b(?!\p{L})|\u0432\u0430\u0448|\u0432\u0430\u0441(?!\p{L})|\u0432\u0430\u043c(?!\p{L})|\u0432\u043b\u0430\u0434\u0435\u043b|\u0440\u0435\u0448\u0438(?!\u043b)|\u0440\u0435\u0448\u0430\u0442\u044c|\u0440\u0435\u0448\u0435\u043d\u0438|\u0440\u0430\u0437\u0440\u0435\u0448\u0438(?!\u043b)|\u0440\u0430\u0437\u0440\u0435\u0448\u0435\u043d\u0438|\u043f\u043e\u0434\u0442\u0432\u0435\u0440\u0434\u0438(?!\u043b)|\u043f\u043e\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043d|\u043d\u0430\u0436\u043c\u0438|\u043d\u0430\u0436\u0430\u0442|\u043a\u0430\u0440\u0442\u043e\u0447\u043a|\u0430\u043f\u0440\u0443\u0432|\u0440\u0435\u0441\u0442\u0430\u0440\u0442|\u043f\u0435\u0440\u0435\u0437\u0430\u043f\u0443\u0441|\u043f\u0435\u0440\u0435\u0437\u0430\u0433\u0440\u0443|\u0441\u043b\u043e\u043c\u0430|\u043f\u043e\u043b\u043e\u043c|\u0443\u043f\u0430\u043b|\u043f\u0430\u0434\u0430|\u0441\u0431\u043e[\u0439\u044f]|\u0430\u0432\u0430\u0440\u0438|\u043e\u0448\u0438\u0431|\u043d\u0435 \u0440\u0430\u0431\u043e\u0442\u0430|\u043d\u0435 \u0443\u0434\u0430\u043b|\u043d\u0435 \u043f\u043e\u043b\u0443\u0447|\u043d\u0435 \u0432\u044b\u0448|\u043d\u0435 \u043c\u043e\u0433|\u043a\u0440\u0430\u0441\u043d|\u043e\u0442\u043a\u0430\u0442|\u0440\u0438\u0441\u043a|\u043e\u043f\u0430\u0441\u043d|\u0432\u043d\u0438\u043c\u0430\u043d\u0438|\u043f\u0440\u0435\u0434\u0443\u043f\u0440\u0435|\u0441\u0440\u043e\u0447\u043d|\u0434\u0435\u043d\u044c\u0433|\u043f\u043e\u0442\u0435\u0440|\u0437\u0430\u0432\u0438\u0441|\u043e\u0441\u0442\u0430\u043d\u043e\u0432|\u0431\u043b\u043e\u043a\u0438\u0440)/iu
// «Чат можно закрывать» | «Не закрывай: жду …», the line a chat ends with
const CLOSING_LINE =
  /^.*(?:\u0447\u0430\u0442 \u043c\u043e\u0436\u043d\u043e \u0437\u0430\u043a\u0440\u044b\u0432\u0430\u0442\u044c|\u043d\u0435 \u0437\u0430\u043a\u0440\u044b\u0432\u0430\u0439).*$/gimu
// A result or a stop: merged, shipped, closed, ready, «не сделал», «нельзя», «предел», «оборвалось».
const STATE_CHANGE =
  /(?<!\p{L})(?:\u0432\u043b\u0438\u0442|\u0432\u043b\u0438\u043b|\u0432\u043b\u0438\u0432\u0430|\u0432\u044b\u043a\u0430\u0442|\u0432\u044b\u043a\u0430\u0447|\u0437\u0430\u043a\u0440\u044b(?!\u0432\u0430\u0442\u044c|\u0432\u0430\u0439)|\u043f\u0440\u043e\u0434(?!\u043e\u043b\u0436)|\u0433\u043e\u0442\u043e\u0432|\u043d\u0435\u043b\u044c\u0437\u044f|\u0441\u043b\u0443\u0447\u0430\u0439\u043d\u043e|\u043e\u0431\u043e\u0440\u0432\u0430\u043b|\u043f\u0440\u0435\u0434\u0435\u043b|\u043d\u0435 \p{L}+\u043b(?:\u0430|\u0438|\u043e|\u0441\u044f|\u0430\u0441\u044c|\u0438\u0441\u044c|\u043e\u0441\u044c)?(?!\p{L}))|\b(?:DONE|merged|shipped|deployed)\b/iu
// T5, DEV-20428, #305, !416, №7
const TASK_NAME = /[#!\u2116]\s?\d+|\b[A-Z]{1,4}-?\d+\p{L}?(?!\p{L})/gu

function closingLine(text: string): string | null {
  return text.match(CLOSING_LINE)?.at(-1)?.trim() ?? null
}

function mentionsOwnerName(text: string, ownerNames: readonly string[]): boolean {
  const lower = text.toLowerCase()
  return ownerNames.some((name) => name.trim() !== '' && lower.includes(name.trim().toLowerCase()))
}

/** What the answer says besides the line the chat ends with. */
function withoutClosingLine(answer: string): string {
  const closing = closingLine(answer)
  return closing === null ? answer : answer.replace(closing, '')
}

/** Whether a lead's answer is news whatever its cards show: a summary by its shape, a question,
 *  trouble, a result. Everything but a short remark is. */
export function isNewsForOwner(answer: string, ownerNames: readonly string[]): boolean {
  const body = withoutClosingLine(answer.trim())
  return (
    answer.trim().length > SHORT_ANSWER_CHARS ||
    SUMMARY_SHAPE.test(body) ||
    FOR_OWNER.test(body.replace(NOTHING_FROM_OWNER, '')) ||
    STATE_CHANGE.test(body) ||
    mentionsOwnerName(body, ownerNames)
  )
}

/** Whether `next`, a lead's answer to an automatic turn, leaves the `shown` answer on its cards: it is
 *  no news, ends with the same closing line or none, and names no task the shown answer does not. */
export function keepsLeadSummary(
  shown: string,
  next: string,
  ownerNames: readonly string[]
): boolean {
  if (isNewsForOwner(next, ownerNames)) {
    return false
  }
  const closing = closingLine(next)
  if (closing !== null && closing !== closingLine(shown)) {
    return false
  }
  const known = new Set(shown.match(TASK_NAME))
  return (withoutClosingLine(next).match(TASK_NAME) ?? []).every((name) => known.has(name))
}
