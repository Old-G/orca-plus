// Custom build (hq-sessions-short-cache, T4b): the window, `orca hq board` and the CLI ask for the chats
// list at once, and each answer walked every chat and plan anew. One read answers everyone waiting for
// it and stays good for a moment. The dispatcher, closes and handoffs read the chats themselves.

/**
 * How long an answer is good once read. Why 3 s: the HQ+ screen rereads 4 s after its last read began, so
 * it reuses its own answer only when that was slow. A change made outside the dispatcher can stay unseen
 * for the read plus this long, and on the screen until its next event or 20 s timer.
 */
const KEPT_MS = 3_000
/** Why a limit: a read that never ends must not keep everyone after it waiting. */
const JOINED_MS = 30_000

export type HqShortCache<T> = {
  /** The kept answer, the read under way, or a new one; `key` is the settings the answer depends on. */
  read: (key: string, load: () => Promise<T>) => Promise<T>
  /** Something changed: nothing kept, and a read under way answers only those already waiting. */
  drop: () => void
}

export function createHqShortCache<T>(now: () => number): HqShortCache<T> {
  let kept: { key: string; answer: Promise<T>; since: number; goodFor: number } | null = null
  return {
    read(key, load) {
      if (kept?.key === key) {
        const age = now() - kept.since
        // Why not below 0: a clock set back must not stretch the few seconds.
        if (age >= 0 && age < kept.goodFor) {
          return kept.answer
        }
      }
      const entry = { key, answer: load(), since: now(), goodFor: JOINED_MS }
      kept = entry
      entry.answer.then(
        () => {
          entry.since = now()
          entry.goodFor = KEPT_MS
        },
        () => {
          if (kept === entry) {
            kept = null
          }
        }
      )
      return entry.answer
    },
    drop() {
      kept = null
    }
  }
}
