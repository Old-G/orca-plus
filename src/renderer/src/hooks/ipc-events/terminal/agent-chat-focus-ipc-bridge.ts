// Custom build (agent-focus): main asks the window to show one chat and waits for the answer.
import { focusAgentChat } from '@/components/orca-plus/hq/agent-chat-focus-live'
import { showChatInPlaceOf } from '@/components/orca-plus/hq/hq-chat-in-place'

export function registerAgentChatFocusIpcBridge(unsubs: (() => void)[]): void {
  // Why: during an in-place renderer reload an older preload can linger; keep this listener additive at that seam.
  if (!window.api.ui.onFocusAgentChat) {
    return
  }
  unsubs.push(
    window.api.ui.onFocusAgentChat(({ requestId, ...target }) => {
      void (target.inPlaceOf ? showChatInPlaceOf(target, target.inPlaceOf) : focusAgentChat(target))
        .catch((error: unknown): { ok: false; failure: 'unavailable' } => {
          console.error('Failed to focus agent chat:', error)
          return { ok: false, failure: 'unavailable' }
        })
        // Why: main holds the caller's RPC open until this reply, so a throw must still answer.
        .then((outcome) => window.api.ui.replyAgentChatFocus?.({ requestId, ...outcome }))
    })
  )
}
