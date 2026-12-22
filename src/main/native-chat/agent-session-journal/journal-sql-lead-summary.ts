// Custom build (lead-summary-pin): finds the answer a lead's cards keep while newer ones only
// acknowledged chat reports. The rule itself is in shared/agent-session/requests/lead-summary-pin.
import type { AgentJournalItemBody } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { isStructuredAgentSessionCommandRow } from '../../../shared/agent-session/requests/structured-agent-session-command-entry'
import {
  latestStructuredAgentSessionAssistantMessage,
  latestStructuredAgentSessionPrompt
} from '../../../shared/agent-session/requests/structured-agent-session-latest-request'
import {
  isAutomaticLeadPrompt,
  isNewsForOwner,
  keepsLeadSummary,
  type LeadSummary
} from '../../../shared/agent-session/requests/lead-summary-pin'
import {
  AGENT_STATUS_MAX_FIELD_LENGTH,
  normalizeOptionalField
} from '../../../shared/agent-status/contracts/agent-status-field-normalization'
import type { JournalStatusItem } from './status/journal-status-items'

/** Rows looked back through; past them the cards show the newest answer, as before. */
const MAX_ROWS = 80

type Answer = { turnItemId: string; itemId: string; text: string; automatic: boolean }

export function readJournalSqlLeadSummary(input: {
  /** Assistant prose and people's messages, newest first. */
  rows: Iterable<JournalStatusItem>
  commands: Pick<ReadonlySet<string>, 'has'>
  bodyOf: (id: string) => AgentJournalItemBody | null
  ownerNames: readonly string[]
}): LeadSummary | undefined {
  const { ownerNames } = input
  const held: Answer[] = []
  let anchor: Answer | undefined
  // The answer whose opening messages are still being read; its own turn's earlier prose is skipped.
  let open: Answer | undefined
  let reportWaits = false
  let seen = 0
  const settles = (answer: Answer): boolean =>
    !answer.automatic || isNewsForOwner(answer.text, ownerNames)
  for (const { item } of input.rows) {
    if (++seen > MAX_ROWS) {
      return undefined
    }
    if (isStructuredAgentSessionCommandRow(item, input.commands)) {
      // A command is typed by the owner.
      if (!open) {
        return undefined
      }
      open.automatic = false
      continue
    }
    if (item.body.kind !== 'message') {
      continue
    }
    if (item.body.role === 'user') {
      const text = latestStructuredAgentSessionPrompt([item])
      const automatic = isAutomaticLeadPrompt(text, item.body.typedBy)
      if (open) {
        open.automatic &&= automatic
      } else if (automatic) {
        reportWaits = true
      } else {
        return undefined
      }
      continue
    }
    const text = latestStructuredAgentSessionAssistantMessage([item], input.bodyOf)
    if (!text.trim()) {
      continue
    }
    const scope = item.turnScope
    if (scope?.kind !== 'turn') {
      return undefined
    }
    if (open?.turnItemId === scope.turnItemId) {
      continue
    }
    if (open) {
      if (settles(open)) {
        anchor = open
        break
      }
      held.push(open)
    }
    open = { turnItemId: scope.turnItemId, itemId: item.itemId, text, automatic: true }
  }
  if (!anchor) {
    // The chat's first answer has nothing before it to keep.
    anchor = open
  }
  if (!anchor) {
    return undefined
  }
  let shown = anchor
  for (const next of held.toReversed()) {
    if (!keepsLeadSummary(shown.text, next.text, ownerNames)) {
      shown = next
    }
  }
  const newest = held[0] ?? anchor
  const text = normalizeOptionalField(shown.text, AGENT_STATUS_MAX_FIELD_LENGTH)
  return text && (shown !== newest || reportWaits) ? { itemId: shown.itemId, text } : undefined
}
