import { hqSessionClosed } from '../../shared/hq-sessions'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { canLaunchIntake } from './hq-intake-turn'
import { newMarkChatDeps } from './hq-new-mark-chat-deps'
import type { HqRouterNoChatDeps } from './hq-router-fallback'

/** Where an unsettled send of the router's own stands, and whether its HQ chat can take one more message. */
export function hqRouterDelivering(
  store: Store,
  runtime: OrcaRuntimeService
): Required<Pick<HqRouterNoChatDeps, 'delivering' | 'hqChat'>> {
  return {
    delivering: (card) => {
      const { turns } = runtime.pulseIntake()
      const turn = turns.lookup(card)
      if (!turn) {
        return canLaunchIntake(runtime, card) ? null : 'starting'
      }
      // Why: the owner may have sent it to any chat, which is not the author's HQ chat.
      return turns.hasProject(turn.operation)
        ? // An operation id opens with the time it was minted.
          { chat: turn.chat, at: Number(turn.operation.split('-')[0]) || card.at }
        : null
    },
    hqChat: (chat, card) => {
      const session = runtime.pulseGetSession(chat)
      if (!session) {
        return 'opening'
      }
      const hq = newMarkChatDeps(store, runtime, card).workspaceFor(null)
      return !hqSessionClosed(session) && !!hq && session.worktreeId === hq.worktreeId
        ? 'open'
        : 'gone'
    }
  }
}
