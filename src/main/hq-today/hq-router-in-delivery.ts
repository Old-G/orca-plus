import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { canLaunchIntake, turnSentAt } from './hq-intake-turn'
import type { HqRouterNoChatDeps } from './hq-router-fallback'

/** How long a chat just opened may stay without its session record before it counts as gone. */
const HQ_CHAT_OPENING_MS = 15 * 60_000

/** Where the router's own unsettled send of a card stands. */
export function hqRouterInDelivery(
  runtime: OrcaRuntimeService
): Required<Pick<HqRouterNoChatDeps, 'waitingIn' | 'opening'>> {
  return {
    waitingIn: (card) => {
      const { turns } = runtime.pulseIntake()
      const turn = turns.lookup(card)
      return turn && turns.hasProject(turn.operation) ? turn.chat : null
    },
    opening: (card, sent) => {
      const { turns } = runtime.pulseIntake()
      const turn = sent ? null : turns.lookup(card)
      if (!sent && !turn) {
        return !!card.deliveryPending && !canLaunchIntake(runtime, card)
      }
      // Why: the owner may have sent it to any chat, which is not the author's HQ chat.
      if (turn && !turns.hasProject(turn.operation)) {
        return false
      }
      const at = sent?.at ?? (turn && turnSentAt(turn.operation)) ?? card.at
      return (
        !runtime.pulseGetSession(sent?.chat ?? turn!.chat) && Date.now() - at < HQ_CHAT_OPENING_MS
      )
    }
  }
}
