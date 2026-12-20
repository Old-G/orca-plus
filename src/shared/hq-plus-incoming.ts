import { isIncomingReview } from './hq-incoming-review'
import { hqPlusIsFyi, hqPlusNeedsOwner } from './hq-plus-kinds'
import { HQ_PLUS_ANY_ROOM, type HqPlusCard, type HqPlusLogItem } from './hq-plus-log'
import { hqPlusMapProjectOf } from './hq-plus-map'
import type { HqPlusProjectCard } from './hq-plus-project-cards'
import { hqPlusProjectLine, type HqPlusProjectChatLine } from './hq-plus-project-lines'

/** A previously folded row can contain a stale copy of the held item with legacy actions. */
export function incomingConversation(item: HqPlusCard) {
  const parts = item.conversation?.parts
  if (!parts) {
    return null
  }
  const reviews = parts.filter((part) => isIncomingReview(part.inbox))
  if (!reviews.length) {
    return null
  }
  const held = new Set(reviews.map((part) => part.inbox?.id))
  const siblings = parts.filter(
    (part) =>
      (!part.inbox || !held.has(part.inbox.id)) &&
      part.room === item.room &&
      part.project === item.project &&
      (item.room !== HQ_PLUS_ANY_ROOM || (!!item.project && !item.conversation?.guessed))
  )
  return { reviews, siblings }
}

export function placeHqPlusRows(
  items: readonly HqPlusLogItem[],
  cardOf: (slug: string) => HqPlusProjectCard
) {
  const chatLines = new Map<string, HqPlusProjectChatLine>()
  const held = new Set<string>()
  // A protected part keeps its inbox identity even in a previously folded feed.
  const rows = items.flatMap((item): readonly HqPlusLogItem[] => {
    const mixed = item.kind === 'card' ? incomingConversation(item) : null
    return mixed ? [...mixed.reviews, ...mixed.siblings] : [item]
  })
  for (const item of rows) {
    if (item.kind === 'line' && item.tone === 'agent' && item.sessionId) {
      const known = chatLines.get(item.sessionId)
      if (!known || known.at <= item.at) {
        chatLines.set(item.sessionId, item)
      }
    }
    if (item.kind !== 'card') {
      continue
    }
    if (item.inbox && isIncomingReview(item.inbox)) {
      if (!held.has(item.inbox.id)) {
        held.add(item.inbox.id)
        cardOf(hqPlusMapProjectOf(item)).approve.push(hqPlusProjectLine(item))
      }
    } else if (hqPlusNeedsOwner(item)) {
      const card = cardOf(hqPlusMapProjectOf(item))
      ;(item.type === 'approve' ? card.approve : card.you).push(hqPlusProjectLine(item))
    } else if (hqPlusIsFyi(item)) {
      cardOf(hqPlusMapProjectOf(item)).fyi.push(hqPlusProjectLine(item))
    }
  }
  return chatLines
}
