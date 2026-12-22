import type { HqIntake } from '../../shared/hq-slack-intake'
import type { HqRouterNoChatDeps } from './hq-router-fallback'
import { hqIntakeMessages } from './hq-router-taken'
import { hqRouterLogKey } from './hq-intake-close-route'
import {
  hqRouterRefusal,
  type HqRouterPlaced,
  type HqRouterRefused
} from './hq-router-start-result'

/** Router A T4c (owner 21.12): one HQ chat per author an hour; later messages join it. */
export const HQ_ROUTER_AUTHOR_CHAT_MS = 60 * 60_000

type HqAuthorChat = { chat: string; title: string | null; fresh?: boolean }

function authorOf(card: HqIntake): string | null {
  return card.authorSlackId ?? (card.author || null)
}

/** The author's HQ chat the router started or joined within the hour and still alive, if any —
 *  also one that has yet to take its first message. */
export function authorHqChat(
  cards: ReadonlyMap<string, HqIntake>,
  card: HqIntake,
  deps: HqRouterNoChatDeps
): HqAuthorChat | null {
  const author = authorOf(card)
  if (!author || !deps.append) {
    return null
  }
  const since = deps.now() - HQ_ROUTER_AUTHOR_CHAT_MS
  for (const other of cards.values()) {
    const waiting = other.sent || !other.deliveryPending ? null : deps.waitingIn?.(other)
    const sent = other.sent ?? (waiting ? { chat: waiting, title: null, at: other.at } : null)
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
      return { chat: sent.chat, title: sent.title, ...(waiting ? { fresh: true } : {}) }
    }
  }
  return null
}

export async function appendToHqChat(
  card: HqIntake,
  open: HqAuthorChat,
  deps: HqRouterNoChatDeps
): Promise<HqRouterPlaced | HqRouterRefused> {
  const took = await (
    deps.append?.(open.chat, card, open.fresh) ??
    Promise.resolve({ refused: 'chat-closed' as const })
  ).catch(hqRouterRefusal)
  if (took !== 'accepted') {
    return 'refused' in took ? took : { ...took, card }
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
  return { card: { ...card, sent: { chat: open.chat, title: open.title, at } } }
}
