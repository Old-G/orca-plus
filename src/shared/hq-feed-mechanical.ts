// Custom build (hq-feed-mechanical, owner 02.12): what HQ+'s feed leaves out in the mechanical mode —
// the cards the model readers made (Slack/ClickUp/mail requests, ledger cards that are not a 👾 or a
// paste) and the ledger's conversations. They stay in the database; `hqFeedMode: full` shows them again.
import type { HqFeedLedger } from './hq-feed-ledger'
import { HQ_INTAKE_KIND, hqIntakeIsRouterCard, readHqIntake } from './hq-slack-intake'
import { HQ_SLACK_REQUEST_BELL_KIND } from './hq-slack-request-bell'
import type { PulseInboxItem } from './pulse-types'

/** A bell item a model reader left: a request card, or a ledger card that is not the router's. */
export function hqFeedModelCard(item: Pick<PulseInboxItem, 'kind' | 'refId'>): boolean {
  if (item.kind === HQ_SLACK_REQUEST_BELL_KIND) {
    return true
  }
  if (item.kind !== HQ_INTAKE_KIND) {
    return false
  }
  const intake = readHqIntake(item.refId)
  return !intake || !hqIntakeIsRouterCard(intake)
}

export const HQ_FEED_NO_LEDGER: HqFeedLedger = { conversations: [], waitingPlaces: {} }
