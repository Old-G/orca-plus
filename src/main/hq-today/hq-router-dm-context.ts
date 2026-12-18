import { hqRouterRefs, type HqRouterTopic } from '../../shared/hq-router'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { HqIntakeDraft } from './hq-slack-intake-suggest'

export const HQ_ROUTER_DM_CONTEXT_MS = 24 * 60 * 60_000
export const HQ_ROUTER_DM_CONTEXT_LINES = 40
export const HQ_ROUTER_DM_OWNER = 'Me'

type Messages = ReturnType<ReturnType<OrcaRuntimeService['pulseRouter']>['roomMessages']>

/** Only the current DM's ledger rows already attached to an eligible chat have a proven room. */
export function readHqRouterDmContext(draft: HqIntakeDraft, messages: Messages) {
  const before = draft.at
  const safe = messages.filter((m) => m.at < before && !hqRouterRefs(m.text).tasks.length)
  const topics: HqRouterTopic[] = safe
    .filter((m) => m.out)
    .map((m) => ({
      chat: m.chat,
      work: m.chat,
      source: 'message',
      at: m.at,
      text: m.text.slice(0, 240)
    }))
  const lines = safe
    .filter((m) => m.at >= before - HQ_ROUTER_DM_CONTEXT_MS)
    .slice(0, HQ_ROUTER_DM_CONTEXT_LINES)
    .toReversed()
    .map(
      (m) => `${m.out ? HQ_ROUTER_DM_OWNER : draft.author}: ${m.text.replace(/\s+/g, ' ').trim()}`
    )
  return { topics, lines }
}
