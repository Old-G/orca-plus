import type { HeadquartersCard } from '../../../../../shared/hq-headquarters'
import { setHqPlusLayout } from './hq-plus-layout'
export type BoardSelection = { room: string | null; workId?: string; lead?: string | null }
let selection: BoardSelection | null = null

export function boardSelection() {
  return selection
}

export function rememberBoard(value: BoardSelection | null) {
  selection = value
}

export function reviewOnBoard(card: HeadquartersCard, room: string | null) {
  rememberBoard({ room, workId: card.workId, lead: card.lead })
  setHqPlusLayout('board')
}
