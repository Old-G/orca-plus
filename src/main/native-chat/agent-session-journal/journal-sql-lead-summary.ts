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
  isNetworkRetryPrompt,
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
  /** Assistant prose, people's messages and turn records, newest first. */
  rows: Iterable<JournalStatusItem>
  commands: Pick<ReadonlySet<string>, 'has'>
  bodyOf: (id: string) => AgentJournalItemBody | null
}): LeadSummary | undefined {
  let newest: Answer | undefined
  // The last answer of the turn whose opening messages are still being read.
  let turn: Answer | undefined
  let asked = false
  let resumed = false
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
      const prompt = command ? '' : latestStructuredAgentSessionPrompt([item])
      const automatic =
        !command && item.body.kind === 'message' && isAutomaticLeadPrompt(prompt, item.body.typedBy)
      if (!turn) {
        asked = true
      } else if (isNetworkRetryPrompt(prompt)) {
        resumed = true
      } else if (!automatic) {
        return pin(turn)
      }
      continue
    }
    if (item.body.kind === 'turn') {
      if (turn && item.itemId !== turn.turnId) {
        // An older turn, even one that said nothing: the messages above it are its own.
        turn = resumed ? { ...turn, turnId: item.itemId } : undefined
        resumed = false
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
      // What a cut turn had said is not its answer: the resumed turn's is.
      turn = turn && resumed ? { ...turn, turnId: answer.turnId } : answer
      resumed = false
    }
  }
  return undefined
}
