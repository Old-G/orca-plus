import type { AgentLaunchResult } from '../../../../../shared/agent-launch/contracts/agent-launch-intent'
import { typedByOf } from '../../callers/rpc-caller-typed-by'
import type { RpcContext } from '../../core'

/** Custom build (P9): a chat a phone starts together with its text has no typist on its first message, so the
 *  launch says it is the owner's, as the window does (note-chat-opened). */
export function noteOwnerOpenedByDevice(
  context: Pick<RpcContext, 'caller' | 'callerScope' | 'clientKind' | 'deviceSelf' | 'runtime'>,
  { outcome, prompt }: Pick<AgentLaunchResult, 'outcome' | 'prompt'>
): void {
  if (outcome.kind !== 'structured' || !prompt) {
    return
  }
  try {
    const typedBy = typedByOf(context)
    if (typedBy?.by === 'device' && typedBy.own !== false) {
      context.runtime.pulseChatEvents().opened(outcome.sessionId, true, Date.now())
    }
  } catch (error) {
    // Why: the chat already runs; a failed note must not report its launch as failed.
    console.warn('[agent-launch] who opened the chat was not noted:', error)
  }
}
