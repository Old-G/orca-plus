// Custom build (claude-limit-guard): the one card of the rejected sign-ins, and when it is a new one.
import type { ClaudeRejectedSignIn } from '../../shared/claude-rejected-sign-in'
import { claudeAuthStopBellItem, type PulseBellInput } from '../../shared/pulse-bell'

/** The card keeps its key while it is open; closed by the owner, only a later refusal raises it again. */
export function createClaudeAuthStopCard(deps: {
  isOpen: () => boolean
  accountName: (accountId: string | null) => string
}) {
  let key: number | null = null
  let latest = 0
  return (
    stops: readonly { stoppedAt: number; inputHeld?: boolean }[],
    rejected: readonly ClaudeRejectedSignIn[]
  ): PulseBellInput[] => {
    if (stops.length + rejected.length === 0) {
      key = null
      latest = 0
      return []
    }
    const newest = Math.max(
      ...stops.map((stop) => stop.stoppedAt),
      ...rejected.map((sign) => sign.at)
    )
    if (key === null || (newest > latest && !deps.isOpen())) {
      key = newest
    }
    latest = Math.max(latest, newest)
    return [claudeAuthStopBellItem(stops, rejected, deps.accountName, key)]
  }
}
