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
 *  also one that has yet to take its first message. `wait`: that DM's first line is between chats. */
export function authorHqChat(
  cards: ReadonlyMap<string, HqIntake>,
  card: HqIntake,
  deps: HqRouterNoChatDeps
): HqAuthorChat | 'wait' | null {
  const author = authorOf(card)
  if (!author || !deps.append) {
    return null
  }
  const since = deps.now() - HQ_ROUTER_AUTHOR_CHAT_MS
  let unsettled = false
  for (const other of cards.values()) {
    if (
      other === card ||
      other.noChat?.pick !== 'hq' ||
      authorOf(other) !== author ||
      // Why: another room's HQ chat must not see this room's messages.
      other.route?.scope !== card.route?.scope
    ) {
      continue
    }
    const waiting = other.sent || !other.deliveryPending ? null : (deps.waitingIn?.(other) ?? null)
    // Why the record: a receipt read during this poll settled the card after the poll copied it.
    const took =
      other.sent || waiting || !other.deliveryPending
        ? null
        : deps.sends(hqRouterLogKey(other)).findLast((send) => send.refusedAt === null)
    const at = (other.sent ?? took)?.at
    if (at !== undefined ? at < since : !other.deliveryPending) {
      continue
    }
    const chat = other.sent?.chat ?? waiting ?? took?.chat
    if (chat && !deps.gone(chat)) {
      return { chat, title: other.sent?.title ?? null, ...(waiting ? { fresh: true } : {}) }
    }
    unsettled ||=
      !!other.deliveryPending &&
      !!other.directRequest &&
      !!card.directRequest &&
      other.channel === card.channel
  }
  return unsettled ? 'wait' : null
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
