// Custom build (hq-stopped-line): which card the Headquarters panel shows, on the Mac and the phone. Opening
// the line of a chat that ended clears it everywhere, so the picked card keeps it while the owner reads.
import type { HeadquartersCard } from './hq-headquarters'

export type HeadquartersSelection = {
  workId: string
  lead: string | null
  ended?: HeadquartersCard
}

export function selectCard(card: HeadquartersCard): HeadquartersSelection {
  return { workId: card.workId, lead: card.lead, ...(card.stopped ? { ended: card } : {}) }
}

export function selectedCard(
  cards: readonly HeadquartersCard[],
  selection: HeadquartersSelection | null,
  room: string | null,
  /** The lead's chat says it better: the Mac shows it beside, the phone only once it works on. */
  chatSpeaks: (lead: string) => boolean
): HeadquartersCard | undefined {
  const card = cards.find((item) => item.workId === selection?.workId)
  const ended = !room || selection?.ended?.room === room ? selection?.ended : undefined
  if (!card) {
    // Only a chat's own card goes with its line; a work that left the overview is gone.
    return ended?.workId.startsWith('chat:') ? ended : undefined
  }
  if (!ended || card.stopped || !card.lead || card.lead !== ended.lead || chatSpeaks(card.lead)) {
    return card
  }
  return { ...card, stopped: ended.stopped }
}
