// Custom build (agent-focus): main asks the window to show one chat and waits for the answer.
import { focusAgentChat } from '@/components/orca-plus/hq/agent-chat-focus-live'

export function registerAgentChatFocusIpcBridge(unsubs: (() => void)[]): void {
  unsubs.push(
    window.api.ui.onFocusAgentChat(({ requestId, ...target }) => {
      void focusAgentChat(target)
        .catch((error: unknown): { ok: false; failure: 'unavailable' } => {
          console.error('Failed to focus agent chat:', error)
          return { ok: false, failure: 'unavailable' }
        })
        // Why: main holds the caller's RPC open until this reply, so a throw must still answer.
        .then((outcome) => window.api.ui.replyAgentChatFocus({ requestId, ...outcome }))
    })
  )
}
