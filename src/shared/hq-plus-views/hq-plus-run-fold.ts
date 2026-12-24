// Custom build (hq-plus-views): a lead's fold on the Board, one rule for the Mac and the phone page. Open by
// default (owner 21.12); only the owner folds it, and where the fold is kept comes in.
import { useState } from 'react'

/** When the owner folded a lead and the chat keys under it then. */
export type HqPlusBoardFold = { at: number; keys: string[] }

export type HqPlusFoldStore = {
  read: (run: string) => HqPlusBoardFold | null
  /** Null: unfolded. */
  save: (run: string, fold: HqPlusBoardFold | null) => void
}

export type HqPlusFoldRow = { key: string; foldable: boolean; placedAt: number }

export function useHqPlusRunFold({
  run,
  rows,
  clock,
  store
}: {
  run: string
  rows: readonly HqPlusFoldRow[]
  /** The clock `placedAt` is told by: the phone's own may differ from the Mac's. */
  clock: () => number
  store: HqPlusFoldStore
}): {
  hidden: ReadonlySet<string>
  fold: { expanded: boolean; fresh: number; toggle: () => void } | null
} {
  const [fold, setFold] = useState(() => store.read(run))
  const foldable = rows.filter((row) => row.foldable)
  if (!foldable.length) {
    return { hidden: new Set(), fold: null }
  }
  const expanded = fold === null
  const known = new Set(fold?.keys)
  return {
    hidden: new Set(expanded ? [] : foldable.map(({ key }) => key)),
    fold: {
      expanded,
      // New = opened after the fold; a chat that already existed and only joined the lead later is not.
      fresh: fold
        ? foldable.filter((row) => !known.has(row.key) && row.placedAt > fold.at).length
        : 0,
      toggle: () => {
        const next = expanded ? { at: clock(), keys: rows.map(({ key }) => key) } : null
        store.save(run, next)
        setFold(next)
      }
    }
  }
}
