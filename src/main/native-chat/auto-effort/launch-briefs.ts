// Custom build (chat-auto-effort): the opening messages of chats no person's window started — an agent's
// `orca agent launch`, a handoff, a card taken in HQ. Such a brief is sent as if typed; known by its id,
// it goes at the effort the chat was launched with, and the picks start with the person's own message.
const KEPT = 200
const briefs = new Set<string>()

export function noteLaunchBrief(messageId: string): void {
  briefs.add(messageId)
  if (briefs.size > KEPT) {
    briefs.delete(briefs.values().next().value ?? messageId)
  }
}

export function isLaunchBrief(messageId: string): boolean {
  return briefs.has(messageId)
}
