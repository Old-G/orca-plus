// Custom build (hq-stopped-line): the owner opened the line of a chat that ended.
import type { HeadquartersCard } from '../../../../../shared/hq-headquarters'
import { hqPlusCall } from './use-hq-plus-data'

export function clearEndedLine(card: HeadquartersCard | undefined, reload: () => void): void {
  if (card?.stopped && card.lead) {
    void hqPlusCall('hq.stoppedSeen', { sessionId: card.lead }).then((result) => {
      if (!result.ok) {
        console.warn('[hq-stopped-line] the line was not cleared:', result)
      }
      reload()
    })
  }
}
