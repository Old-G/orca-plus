import type { LeadSummary } from '../../requests/lead-summary-pin'
import {
  isAgentTurnOutcome,
  type AgentTurnOutcome
} from '../../../agent-status/lifecycle/agent-turn-outcome'

export type AgentSessionLastTurn = {
  state: 'open' | 'settled'
  outcome?: AgentTurnOutcome
  interruptedTurnKey?: string
  at: number
  /** See `AgentSessionStatusSummary.attentionTurnAt`. */
  attentionTurnAt?: number
  /** When a person last sent the chat a message; absent when none did, and from older builds. */
  personSentAt?: number
  prompt?: string
  reply?: string
  /** Custom build (lead-summary-pin): the summary a sleeping lead's card shows above `reply`. */
  leadSummary?: LeadSummary
}

export const AGENT_SESSION_TURN_PREVIEW_CHARS = 280

/** Optional metadata must never make the conversation itself unreadable. */
export function isAgentSessionLastTurn(value: unknown): value is AgentSessionLastTurn {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  return (
    'state' in value &&
    (value.state === 'open' || value.state === 'settled') &&
    'at' in value &&
    typeof value.at === 'number' &&
    Number.isSafeInteger(value.at) &&
    value.at >= 0 &&
    (!('outcome' in value) || value.outcome === undefined || isAgentTurnOutcome(value.outcome)) &&
    (!('attentionTurnAt' in value) ||
      value.attentionTurnAt === undefined ||
      (typeof value.attentionTurnAt === 'number' &&
        Number.isSafeInteger(value.attentionTurnAt) &&
        value.attentionTurnAt >= 0)) &&
    (!('personSentAt' in value) ||
      value.personSentAt === undefined ||
      (typeof value.personSentAt === 'number' &&
        Number.isSafeInteger(value.personSentAt) &&
        value.personSentAt >= 0)) &&
    (!('interruptedTurnKey' in value) ||
      value.interruptedTurnKey === undefined ||
      (typeof value.interruptedTurnKey === 'string' &&
        /^[a-f0-9]{64}$/.test(value.interruptedTurnKey))) &&
    (!('prompt' in value) || isPreview(value.prompt)) &&
    (!('reply' in value) || isPreview(value.reply)) &&
    (!('leadSummary' in value) || isSavedLeadSummary(value.leadSummary))
  )
}

function isSavedNewerAnswer(value: unknown): boolean {
  return (
    value === undefined ||
    (typeof value === 'object' &&
      value !== null &&
      'at' in value &&
      typeof value.at === 'number' &&
      'text' in value &&
      typeof value.text === 'string' &&
      isPreview(value.text))
  )
}

function isSavedLeadSummary(value: unknown): boolean {
  return (
    value === undefined ||
    (typeof value === 'object' &&
      value !== null &&
      'itemId' in value &&
      typeof value.itemId === 'string' &&
      'text' in value &&
      typeof value.text === 'string' &&
      isPreview(value.text) &&
      (!('newer' in value) || isSavedNewerAnswer(value.newer)))
  )
}

function isPreview(value: unknown): boolean {
  return (
    value === undefined ||
    (typeof value === 'string' && value.length <= AGENT_SESSION_TURN_PREVIEW_CHARS)
  )
}
