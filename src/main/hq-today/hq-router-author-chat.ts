import type { HqIntake } from '../../shared/hq-slack-intake'
import type { HqRouterNoChatDeps } from './hq-router-fallback'
import { hqIntakeMessages } from './hq-router-taken'
import { hqRouterLogKey } from './hq-intake-close-route'

/** Router A T4c (owner 21.12): one HQ chat per author an hour; later messages join it. */
export const HQ_ROUTER_AUTHOR_CHAT_MS = 60 * 60_000

function authorOf(card: HqIntake): string | null {
  return card.authorSlackId ?? (card.author || null)
}

/** The author's HQ chat the router started or joined within the hour and still alive, if any. */
export function authorHqChat(
  cards: ReadonlyMap<string, HqIntake>,
  card: HqIntake,
  deps: HqRouterNoChatDeps
): { chat: string; title: string | null } | null {
  const author = authorOf(card)
  if (!author || !deps.append) {
    return null
  }
  const since = deps.now() - HQ_ROUTER_AUTHOR_CHAT_MS
  for (const other of cards.values()) {
    const sent = other.sent
    if (
      other !== card &&
      sent &&
      other.noChat?.pick === 'hq' &&
      authorOf(other) === author &&
      // Why: another room's HQ chat must not see this room's messages.
      other.route?.scope === card.route?.scope &&
      sent.at >= since &&
      !deps.gone(sent.chat)
    ) {
      return { chat: sent.chat, title: sent.title }
    }
  }
  return null
}

export async function appendToHqChat(
  card: HqIntake,
  open: { chat: string; title: string | null },
  deps: HqRouterNoChatDeps
): Promise<HqIntake | null> {
  const took = await (deps.append?.(open.chat, card) ?? Promise.resolve(false)).catch(() => false)
  if (!took) {
    return null
  }
  const at = deps.now()
  if (card.channel !== 'clickup') {
    const key = hqRouterLogKey(card)
    const messages = hqIntakeMessages(card)
    for (const message of messages.length ? messages : [card]) {
      deps.recordSend(hqRouterLogKey(message), open.chat, at)
    }
    deps.markAuto(key)
    deps.rewriteOutcome(key, { chosen: open.chat, at, reason: 'no-chat-hq-author', by: 'router' })
  }
  return { ...card, sent: { chat: open.chat, title: open.title, at } }
}
