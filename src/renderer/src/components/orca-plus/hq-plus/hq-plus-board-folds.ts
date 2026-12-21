// Custom build (board-workers-open, owner 21.12): a lead's «N workers» on the Board is open by default;
// only the owner folds it. A fold is kept per lead with the chats it held, so a worker started after the
// fold is counted as new instead of hiding unseen.
const KEY = 'orca-plus.hq-plus-board-folds'
const MAX_FOLDS = 100

/** A folded lead's key → the chat keys under it when the owner folded it. */
export type HqPlusBoardFolds = Record<string, string[]>

export function parseHqPlusBoardFolds(raw: unknown): HqPlusBoardFolds {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {}
  }
  const entries = Object.entries(raw).flatMap(([run, keys]) =>
    Array.isArray(keys)
      ? [[run, keys.filter((key): key is string => typeof key === 'string')] as const]
      : []
  )
  return Object.fromEntries(entries.slice(-MAX_FOLDS))
}

export function readHqPlusBoardFolds(): HqPlusBoardFolds {
  try {
    return parseHqPlusBoardFolds(JSON.parse(localStorage.getItem(KEY) ?? 'null'))
  } catch {
    return {}
  }
}

/** Folds the run with the chats it holds now, or unfolds it when `seen` is null. */
export function saveHqPlusBoardFold(run: string, seen: readonly string[] | null): void {
  const { [run]: _dropped, ...rest } = readHqPlusBoardFolds()
  const next = seen ? { ...rest, [run]: [...seen] } : rest
  try {
    localStorage.setItem(KEY, JSON.stringify(parseHqPlusBoardFolds(next)))
  } catch {
    // Storage full or off: the fold still holds until the Board remounts.
  }
}
