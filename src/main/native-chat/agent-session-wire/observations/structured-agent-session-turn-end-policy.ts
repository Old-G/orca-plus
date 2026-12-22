import type { LeadSession } from '../../../../shared/agent-session/requests/lead-summary-pin'
import type {
  JournalObserverRead,
  JournalObserverResult,
  JournalWorkAuthority
} from '../../agent-session-journal/status/journal-observer-read'
import type { HostUsageLimitCut } from '../recovery/structured-agent-session-usage-limit-chain'

export type StructuredAgentSessionStatusState = JournalObserverResult['state']

export type StructuredAgentSessionJournalProjection = {
  epoch: string
  contextId: string | null
  sequence: number
  lastActivityAt: number
  fence: number | undefined
  /** Live authority may change without a journal row. */
  liveFence: number | null
  /** Include observed row-free/lease-free child endings in cache identity. */
  workRevision: number
  /** Stop settlement edges write no row and need an independent cache key. */
  stopRevision: number
  usageLimitCut: HostUsageLimitCut | null
  signedOutContinue?: HostUsageLimitCut | null
  state: StructuredAgentSessionStatusState
  acceptedSendKey: string
  firstInputSubmissionKey: string | null
  submissionCount: number
  stopping: boolean
  authority?: JournalWorkAuthority
  work?: JournalObserverResult['work']
}

/** A bot host's rules for a chat's settled turns: its preview skips quiet markers, and some endings
 *  are no news. */
export type StructuredAgentSessionTurnEndPolicy = {
  botSession: boolean
  /** Custom build (lead-summary-pin): a lead's chat, whose cards keep its last summary. */
  leadSession?: LeadSession
  quietEnd: (outcome: 'success' | 'failure', usageLimited?: boolean) => boolean
}

/** The part of the policy a journal read depends on; a cached answer holds only for the same one. */
export function turnEndReadInput(
  policy: StructuredAgentSessionTurnEndPolicy | undefined
): Pick<JournalObserverRead, 'botSession' | 'leadSession'> {
  return {
    ...(policy?.botSession ? { botSession: true } : {}),
    ...(policy?.leadSession ? { leadSession: policy.leadSession } : {})
  }
}

/** Whether its alert stays quiet: a turn that succeeded on a bot's quiet marker, or one that ended
 *  in a way its host keeps quiet (a look-around that already failed last time). */
export function withHostTurnEnd(
  state: StructuredAgentSessionStatusState,
  quietEnd?: (outcome: 'success' | 'failure', usageLimited?: boolean) => boolean,
  usageLimited = false
): StructuredAgentSessionStatusState {
  const outcome = state.summary.turnOutcome
  const request = state.latestRequest
  const quiet =
    outcome === 'failure'
      ? quietEnd?.('failure', usageLimited) === true
      : request?.kind === 'turn' &&
        request.outcome === 'success' &&
        (state.quietAnswer === true || quietEnd?.('success') === true)
  return quiet ? { ...state, quiet: true } : state
}
