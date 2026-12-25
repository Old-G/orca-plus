import type { GlobalSettings } from './settings/global-settings-types'
import { hqFeedMechanical } from './hq-feed-mode'
import { hqLedgerMode } from './hq-ledger-mode'
import { hqRouterOff } from './hq-router-mode'

/** Whether a DM message gets a card of its own. */
export function hqDmRequestsOn(settings: GlobalSettings): boolean {
  return (
    hqFeedMechanical(settings) &&
    hqLedgerMode(settings) === 'on' &&
    !hqRouterOff(settings) &&
    settings.hqChatsView !== false
  )
}
