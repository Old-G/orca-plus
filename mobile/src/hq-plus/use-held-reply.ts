// Custom build (DQ1): the answer typed on a phone card, held to the question it was begun under.
import { useEffect, useState, useSyncExternalStore } from 'react'
import type { HqPlusCard } from '../../../src/shared/hq-plus-log'
import { hqPlusDraftMoved } from '../../../src/shared/hq-plus-question'
import { HqpCardSettling, hqpReplyPlace } from './hqp-card-settling'

/** Whether no other question of this card's chat is among `rows`. */
export function hqpAsksAlone(card: HqPlusCard, rows: readonly HqPlusCard[]): boolean {
  const { chats } = hqpReplyPlace(card, false)
  return !rows.some(
    (row) =>
      row.id !== card.id && hqpReplyPlace(row, false).chats.some((chat) => chats.includes(chat))
  )
}

/** The answer typed on a card. Read here and never copied, as one question may be on view in two places. */
export function useHeldReply(
  settling: HqpCardSettling | undefined,
  card: HqPlusCard,
  takesLeft: boolean
) {
  const [own] = useState(() => new HqpCardSettling())
  const held = settling ?? own
  useSyncExternalStore(held.subscribe, held.replySnapshot, held.replySnapshot)
  const place = hqpReplyPlace(card, takesLeft)
  useEffect(() => held.followReply(place.ids))
  const reply = held.reply(place)
  return {
    text: reply?.text ?? '',
    /** Begun for another question; only `adopt` lets it answer this one. */
    moved: !!reply && hqPlusDraftMoved(reply, place.ids),
    sending: !!reply?.sending,
    unsure: !!reply?.unsure,
    adopt: (): void => held.adoptReply(place),
    type: (text: string): void => held.typeReply(place, text),
    send: (go: (text: string) => void): void => held.sendReply(place, go)
  }
}
