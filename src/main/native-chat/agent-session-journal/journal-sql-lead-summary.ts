// Custom build (lead-summary-pin): finds a lead's summary, the newer of its last answer with a status
// block and its last answer to a turn the owner began, and the newest answer when that is another one.
import type { AgentJournalItemBody } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { isStructuredAgentSessionCommandRow } from '../../../shared/agent-session/requests/structured-agent-session-command-entry'
import {
  latestStructuredAgentSessionAssistantMessage,
  latestStructuredAgentSessionPrompt
} from '../../../shared/agent-session/requests/structured-agent-session-latest-request'
import {
  hasLeadStatusBlock,
  isAutomaticLeadPrompt,
  type LeadSummary
} from '../../../shared/agent-session/requests/lead-summary-pin'
import {
  AGENT_STATUS_MAX_FIELD_LENGTH,
  normalizeOptionalField
} from '../../../shared/agent-status/contracts/agent-status-field-normalization'
import type { JournalStatusItem } from './status/journal-status-items'

/** Rows looked back through; past them the cards show the newest answer alone, as before. */
const MAX_ROWS = 200

type Answer = { turnId: string; itemId: string; text: string; at: number }

export function readJournalSqlLeadSummary(input: {
  /** Assistant prose and people's messages, newest first. */
  rows: Iterable<JournalStatusItem>
  commands: Pick<ReadonlySet<string>, 'has'>
  bodyOf: (id: string) => AgentJournalItemBody | null
}): LeadSummary | undefined {
  let newest: Answer | undefined
  // The last answer of the turn whose opening messages are still being read.
  let turn: Answer | undefined
  let asked = false
  let seen = 0
  const pin = (summary: Answer): LeadSummary | undefined => {
    const text = normalizeOptionalField(summary.text, AGENT_STATUS_MAX_FIELD_LENGTH)
    if (!text || !newest) {
      return undefined
    }
    if (newest.itemId === summary.itemId) {
      return asked ? { itemId: summary.itemId, text } : undefined
    }
    const newer = normalizeOptionalField(newest.text, AGENT_STATUS_MAX_FIELD_LENGTH)
    return newer
      ? { itemId: summary.itemId, text, newer: { text: newer, at: newest.at } }
      : undefined
  }
  for (const { item } of input.rows) {
    if (++seen > MAX_ROWS) {
      return undefined
    }
    const command = isStructuredAgentSessionCommandRow(item, input.commands)
    if (command || (item.body.kind === 'message' && item.body.role === 'user')) {
      // A command is typed by the owner.
      const automatic =
        !command &&
        item.body.kind === 'message' &&
        isAutomaticLeadPrompt(latestStructuredAgentSessionPrompt([item]), item.body.typedBy)
      if (!turn) {
        asked = true
      } else if (!automatic) {
        return pin(turn)
      }
      continue
    }
    const text = latestStructuredAgentSessionAssistantMessage([item], input.bodyOf)
    if (!text.trim()) {
      continue
    }
    const answer: Answer = {
      turnId: item.turnScope?.kind === 'turn' ? item.turnScope.turnItemId : item.itemId,
      itemId: item.itemId,
      text,
      at: item.observedAt
    }
    newest ??= answer
    if (hasLeadStatusBlock(text)) {
      return pin(answer)
    }
    if (turn?.turnId !== answer.turnId) {
      turn = answer
    }
  }
  return undefined
}
