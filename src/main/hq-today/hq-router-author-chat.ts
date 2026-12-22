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

function authorOf(card: HqIntake): string | null {
  return card.authorSlackId ?? (card.author || null)
}

/** How long a chat just opened may stay without its session record before it counts as gone. */
const OPENING_MS = 10 * 60_000

/** The chat that has the card, or is being given it by the router; `starting` while it is opened. */
function chatOf(card: HqIntake, deps: HqRouterNoChatDeps) {
  if (card.sent || !card.deliveryPending) {
    return card.sent ?? null
  }
  // Why the record first: the receipt may have settled it since this poll read the card.
  const taken = deps.sends(hqRouterLogKey(card)).findLast((send) => send.refusedAt === null)
  return taken ?? deps.delivering?.(card) ?? null
}

/**
 * The author's HQ chat the router started or joined within the hour and still alive, if any.
 * `wait`: an earlier message of theirs is on its way into a chat not known yet; a second one would split them.
 */
export function authorHqChat(
  cards: ReadonlyMap<string, HqIntake>,
  card: HqIntake,
  deps: HqRouterNoChatDeps
): { chat: string; title: string | null } | 'wait' | null {
  const author = authorOf(card)
  if (!author || !deps.append) {
    return null
  }
  const now = deps.now()
  let wait = false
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
    const found = chatOf(other, deps)
    if (found === 'starting') {
      wait = true
    } else if (found && found.at >= now - HQ_ROUTER_AUTHOR_CHAT_MS) {
      const state = deps.hqChat?.(found.chat, card) ?? (deps.gone(found.chat) ? 'gone' : 'open')
      if (state === 'open') {
        return { chat: found.chat, title: other.sent?.title ?? null }
      }
      wait ||= state === 'opening' && now - found.at < OPENING_MS
    }
  }
  return wait ? 'wait' : null
}

/** The card as it waits for the author's earlier message; the same card while it already does. */
export function waiting(card: HqIntake, placed: HqIntake): HqIntake {
  return card.noChat?.wait || !placed.noChat
    ? card
    : { ...card, noChat: { ...placed.noChat, wait: true } }
}

/** The card before it waited: decided anew each poll. */
export function notWaiting(card: HqIntake): HqIntake {
  if (!card.noChat?.wait) {
    return card
  }
  const { noChat, ...rest } = card
  const { wait: _wait, ...pick } = noChat
  // Why: a card that kept its guessed chat had no pick of its own.
  return card.route?.target === 'new' ? { ...rest, noChat: pick } : rest
}

export async function appendToHqChat(
  card: HqIntake,
  open: { chat: string; title: string | null },
  deps: HqRouterNoChatDeps
): Promise<HqRouterPlaced | HqRouterRefused> {
  const took = await (
    deps.append?.(open.chat, card) ?? Promise.resolve({ refused: 'chat-closed' as const })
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
