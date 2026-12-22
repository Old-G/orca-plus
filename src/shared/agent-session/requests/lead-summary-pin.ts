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
  return (
    AUTOMATIC_HEAD.test(text.trimStart()) && heads.every((head) => AUTOMATIC_HEAD.test(head))
  )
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
const CLOSING_LINE = /^.*(?:\u0447\u0430\u0442 \u043c\u043e\u0436\u043d\u043e \u0437\u0430\u043a\u0440\u044b\u0432\u0430\u0442\u044c|\u043d\u0435 \u0437\u0430\u043a\u0440\u044b\u0432\u0430\u0439).*$/gimu
const KEEP_OPEN = /\u043d\u0435 \u0437\u0430\u043a\u0440\u044b\u0432\u0430\u0439/iu

function closingLine(text: string): string | null {
  return text.match(CLOSING_LINE)?.at(-1)?.trim() ?? null
}

function closingState(line: string | null): 'close' | 'keep' | null {
  return line === null ? null : KEEP_OPEN.test(line) ? 'keep' : 'close'
}

function mentionsOwnerName(text: string, ownerNames: readonly string[]): boolean {
  const lower = text.toLowerCase()
  return ownerNames.some((name) => name.trim() !== '' && lower.includes(name.trim().toLowerCase()))
}

/** Whether `next`, a lead's answer to an automatic turn, leaves the `shown` answer on its cards: it is
 *  short, asks the owner nothing, reports no trouble and does not change whether the chat may close. */
export function keepsLeadSummary(
  shown: string,
  next: string,
  ownerNames: readonly string[]
): boolean {
  const answer = next.trim()
  if (answer.length > SHORT_ANSWER_CHARS || SUMMARY_SHAPE.test(answer)) {
    return false
  }
  const closing = closingLine(answer)
  if (closing !== null && closingState(closing) !== closingState(closingLine(shown))) {
    return false
  }
  // A closing line the shown answer ends with word for word tells the owner nothing new.
  const news = closing !== null && closing === closingLine(shown) ? answer.replace(closing, '') : answer
  return !FOR_OWNER.test(news.replace(NOTHING_FROM_OWNER, '')) && !mentionsOwnerName(news, ownerNames)
}
