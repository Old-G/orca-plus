// Custom build (headquarters): the work a link names, among the works last read.
import { readHeadquarters } from '../../../src/shared/hq-headquarters'

export function linkedOverviewWork(snapshot: unknown, room: string | null, workId: string) {
  const previous = readHeadquarters(snapshot)
  if (!previous || previous.room !== null) {
    return null
  }
  const linked = previous.cards.find(
    (card) => card.workId === workId && (!room || card.room === room)
  )
  return linked?.workId ?? null
}
