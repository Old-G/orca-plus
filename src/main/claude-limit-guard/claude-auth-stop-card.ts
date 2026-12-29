// Custom build (claude-limit-guard): the one card of the rejected sign-ins, and when it is a new one.
import {
  claudeLimitStopOnBaseSignIn,
  type ClaudeLimitStoppedAgent
} from '../../shared/claude-limit-guard'
import type { ClaudeRejectedSignIn } from '../../shared/claude-rejected-sign-in'
import { claudeAuthStopBellItem, type PulseBellInput } from '../../shared/pulse-bell'

/** A new key raises the card anew: another account refused, or an agent stopped while none stood or
 *  after the owner closed it. More agents of the same outage only change its words. A refusal that
 *  names no account is another outage, unless it comes in one burst with the last. */
const BURST_MS = 60_000

type AuthStop = Pick<
  ClaudeLimitStoppedAgent,
  'stoppedAt' | 'inputHeld' | 'accountUnknown' | 'subscriptionId'
>

export function createClaudeAuthStopCard(deps: {
  isOpen: () => boolean
  accountName: (accountId: string | null) => string
}) {
  let key: number | null = null
  let latest = 0
  let latestRejection = 0
  let latestUnnamed = 0
  let stood = 0
  return (
    stops: readonly AuthStop[],
    rejected: readonly ClaudeRejectedSignIn[]
  ): PulseBellInput[] => {
    if (stops.length + rejected.length === 0) {
      key = null
      latest = 0
      latestRejection = 0
      latestUnnamed = 0
      stood = 0
      return []
    }
    const rejection = Math.max(0, ...rejected.map((sign) => sign.at))
    const newest = Math.max(rejection, ...stops.map((stop) => stop.stoppedAt))
    const unnamed = Math.max(
      0,
      ...stops
        .filter((stop) => stop.accountUnknown || !claudeLimitStopOnBaseSignIn(stop))
        .map((stop) => stop.stoppedAt)
    )
    const isNews =
      newest > latest &&
      (rejection > latestRejection ||
        unnamed - Math.max(latestUnnamed, key ?? 0) >= BURST_MS ||
        stood === 0 ||
        !deps.isOpen())
    if (key === null || isNews) {
      key = newest
    }
    latest = Math.max(latest, newest)
    latestRejection = Math.max(latestRejection, rejection)
    latestUnnamed = Math.max(latestUnnamed, unnamed)
    stood = stops.length
    return [claudeAuthStopBellItem(stops, rejected, deps.accountName, key)]
  }
}
