// Custom build (T23 23.12): a chat created with its prompt has no typist on its first message, so the window
// that starts it says whose it is; HQ's cleanup keeps the owner's own chat open until he has seen its reply.
import type { StructuredAgentLaunchSettlement } from './continuation/structured-agent-launch-settlement'

export function noteChatOpened(
  settlement: Promise<StructuredAgentLaunchSettlement>,
  byOwner: boolean
): void {
  void settlement
    .then(async (settled) => {
      if (settled.kind !== 'structured' && settled.kind !== 'visibility-unknown') {
        return
      }
      const { sessionId } = settled
      const response = await window.api?.runtime?.call({
        method: 'hq.chatOpened',
        params: { sessionId, byOwner }
      })
      if (response && !response.ok) {
        console.warn('[hq] who opened the chat was not noted:', response.error.message)
      }
    })
    .catch((error: unknown) => console.warn('[hq] who opened the chat was not noted:', error))
}
