// Custom build (board-workers-open, owner 21.12): a lead's «N workers» on the Board is open by default;
// only the owner folds it. A fold is kept per lead with when it happened and the chats it held, so a
// worker opened after the fold is counted as new instead of hiding unseen.
const KEY = 'orca-plus.hq-plus-board-folds'
const MAX_FOLDS = 100

/** When the owner folded a lead and the chat keys under it then. */
export type HqPlusBoardFold = { at: number; keys: string[] }
export type HqPlusBoardFolds = Record<string, HqPlusBoardFold>

export function parseHqPlusBoardFolds(raw: unknown): HqPlusBoardFolds {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {}
  }
  const entries = Object.entries(raw).flatMap(([run, fold]) => {
    const { at, keys } = (fold ?? {}) as { at?: unknown; keys?: unknown }
    return typeof at === 'number' && Array.isArray(keys)
      ? [[run, { at, keys: keys.filter((key): key is string => typeof key === 'string') }] as const]
      : []
  })
  return Object.fromEntries(entries.slice(-MAX_FOLDS))
}

export function readHqPlusBoardFolds(): HqPlusBoardFolds {
  try {
    return parseHqPlusBoardFolds(JSON.parse(localStorage.getItem(KEY) ?? 'null'))
  } catch {
    return {}
  }
}

/** Saves the run's fold, or forgets it when `fold` is null (unfolded). */
export function saveHqPlusBoardFold(run: string, fold: HqPlusBoardFold | null): void {
  const { [run]: _dropped, ...rest } = readHqPlusBoardFolds()
  const next = fold ? { ...rest, [run]: fold } : rest
  try {
    localStorage.setItem(KEY, JSON.stringify(parseHqPlusBoardFolds(next)))
  } catch {
    // Storage full or off: the fold still holds until the Board remounts.
  }
}
