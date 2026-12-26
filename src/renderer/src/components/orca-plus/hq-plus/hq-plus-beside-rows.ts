// Custom build (P8, owner 26.12): Progress stands beside the chat tree — which projects' goals stand in
// which row. Pure. Every goal's project gets exactly one row, or none during a search that misses it.
import type { BoardProject } from './hq-plus-board-projects'

type Goals = { repoId: string; name: string }

export function hqPlusBesideRows(
  goals: readonly Goals[],
  /** The cards on view, in the tree's order. */
  cards: readonly BoardProject[],
  /** Every project of the tree, also those without an open chat. */
  all: readonly BoardProject[],
  needle: string
): { ofCard: ReadonlyMap<string, readonly string[]>; alone: string[] } {
  const names = new Map(goals.map(({ repoId, name }) => [repoId, name.toLowerCase()]))
  const goalsOf = ({ repoId, partIds }: BoardProject): string[] =>
    [repoId, ...(partIds ?? [])].filter((id) => names.has(id))
  const ofCard = new Map(cards.map((card) => [card.repoId, goalsOf(card)]))
  const placed = new Set([...ofCard.values()].flat())
  const rest = new Set([...all.flatMap(goalsOf), ...names.keys()])
  return {
    ofCard,
    alone: [...rest].filter((id) => !placed.has(id) && names.get(id)?.includes(needle))
  }
}
