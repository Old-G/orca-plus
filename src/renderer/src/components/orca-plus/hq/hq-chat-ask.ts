// Custom build (hq-to-chat-revive, Codex 02.12): which «open this chat» ask is the owner's newest. A fallback
// (the chat's Lead, then the Shtab) that is still on its way when the owner asks for another chat, or picks
// one himself, shows nothing and writes no draft.

let latest = 0

/** Starts an ask; the returned check stays true until a newer ask or a chat the owner picks. */
export function hqNewChatAsk(): () => boolean {
  latest += 1
  const mine = latest
  return () => mine === latest
}

/** The owner picked a chat himself: every ask on its way is stale. */
export function hqChatPicked(): void {
  latest += 1
}
