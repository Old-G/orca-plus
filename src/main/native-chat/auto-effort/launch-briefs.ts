// Custom build (chat-auto-effort): the opening text of chats no person's window started — an agent's
// `orca agent launch`, a handoff, a card taken in HQ. Such a brief is sent as if typed; known by its chat
// and text (a retry sends it under a new id), it goes at the effort the chat was launched with, and the
// picks start with the person's own message.
type Body = { blocks: readonly { type: string }[] }

const KEPT = 200
const briefs = new Map<string, string>()

export function textOfBlocks({ blocks }: Body): string {
  return blocks
    .map((block) => (block.type === 'text' && 'text' in block ? String(block.text) : ''))
    .join('\n')
    .trim()
}

export function noteLaunchBrief(sessionId: string, body: Body): void {
  briefs.set(sessionId, textOfBlocks(body))
  if (briefs.size > KEPT) {
    briefs.delete(briefs.keys().next().value ?? sessionId)
  }
}

export function isLaunchBrief(sessionId: string, text: string): boolean {
  return text !== '' && briefs.get(sessionId) === text
}
