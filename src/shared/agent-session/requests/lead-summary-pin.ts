// Custom build (lead-summary-pin, owner 22.12): a lead answers every chat report with a turn of its own,
// so «that is the same measurement» pushed the summary off its card. The cards keep the summary and show
// the newest answer in a line below it: nothing is hidden, so nothing is judged by its wording.
// Why: \uXXXX keeps the orcad server bundle ASCII.
import type { AgentJournalTypedBy } from '../journal/agent-journal-typed-by'

/** A lead's summary, sent only while something newer than it is in the chat. */
export type LeadSummary = {
  itemId: string
  /** One-line preview, as `lastAssistantMessage` is. */
  text: string
  /** The newest answer; absent while the summary is still the newest and a new turn runs. */
  newer?: { text: string; at: number }
}

// The title line of the lead skill's status block: **LEAD · <goal>** · HH:MM
const STATUS_BLOCK = /^\*\*(?:SUB-)?LEAD \u00b7 [^\n]*\d{1,2}:\d{2}(?:\*\*)?\s*$/mu

export function hasLeadStatusBlock(answer: string): boolean {
  return STATUS_BLOCK.test(answer)
}

const TITLE_LINE =
  /^\*\*(?:SUB-)?LEAD \u00b7 [^*]*?(?:\*\* \u00b7 (\d{1,2}:\d{2})|(\d{1,2}:\d{2})\*\*)\s*/u

/** A summary where one line is all there is: its time and substance, the goal being the chat's name. */
export function leadSummaryLine(text: string): string {
  return text
    .replace(TITLE_LINE, (_, after?: string, inside?: string) => `${after ?? inside} \u00b7 `)
    .replace(/\*\*|`/g, '')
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
