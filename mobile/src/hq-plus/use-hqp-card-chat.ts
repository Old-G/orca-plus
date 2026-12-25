// Custom build (hq-phone-press): «To chat» on a card. A chat the phone lists opens here; else the Mac opens
// the card's chat, or starts one about it.
import { useState } from 'react'
import { pressHqPlusPhoneCard } from './hq-plus-phone-press'
import { HqpCardSettling, useHqpCardSettling } from './hqp-card-settling'
import type { HqpFeedContext } from './mobile-hq-plus-feed-context'

export function useHqpCardChat(
  ctx: HqpFeedContext,
  /** The card's id in the feed; null for what has no card, which only a listed chat can serve. */
  cardId: string | null,
  sessionId: string | null
) {
  const [own] = useState(() => new HqpCardSettling())
  const settling = ctx.settling ?? own
  useHqpCardSettling(settling)
  const chat = ctx.chatOf(sessionId)
  const { client } = ctx
  const { busy, error, opened } = settling.chatPress(cardId ?? '')
  const onMac = (id: string): void =>
    void settling.pressChat(id, async () => {
      if (!client) {
        return 'Not connected to the Mac.'
      }
      const result = await pressHqPlusPhoneCard(client, { press: 'to-chat', card: id })
      if (result.ok) {
        ctx.onChanged()
      }
      return result.ok ? null : result.message
    })
  return {
    chat,
    open: chat ? () => ctx.openChat(chat) : cardId ? () => onMac(cardId) : null,
    busy: !chat && busy,
    error: chat ? null : error,
    note: chat
      ? null
      : busy
        ? 'Opening the chat on the Mac…'
        : opened
          ? 'The chat is open on the Mac.'
          : null
  }
}
