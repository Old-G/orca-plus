// Custom build (hq-stopped-line): which card the Headquarters panel shows. Opening the line of a chat that
// ended clears it everywhere, so the picked card keeps it while the owner reads.
import type { HeadquartersCard } from '../../../../../shared/hq-headquarters'
import { hqPlusCall } from './use-hq-plus-data'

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
  room: string | null
): HeadquartersCard | undefined {
  const card = cards.find((item) => item.workId === selection?.workId)
  const ended = !room || selection?.ended?.room === room ? selection?.ended : undefined
  if (!card || !ended || card.chatOpen || card.stopped || card.lead !== ended.lead) {
    return card ?? ended
  }
  return { ...card, stopped: ended.stopped }
}

export function clearEndedLine(card: HeadquartersCard | undefined, reload: () => void): void {
  if (card?.stopped && card.lead) {
    void hqPlusCall('hq.stoppedSeen', { sessionId: card.lead }).then(reload, (error: unknown) =>
      console.warn('[hq-stopped-line] the line was not cleared:', error)
    )
  }
}
