// Custom build: runs a job once a burst of triggers settles, never two at a time, and once more
// when a trigger lands mid-run — the shape the HQ followers (roster sync, pulse mirror) share.

export type DebouncedSingleFlight<T> = {
  /** A change happened; run once the burst settles. */
  schedule(): void
  /** Run now, or join the running pass and have it read once more. */
  runNow(): Promise<T>
  /** Resolves when nothing is running (tests). */
  idle(): Promise<T | null>
  dispose(): void
}

export function createDebouncedSingleFlight<T>(
  run: () => Promise<T>,
  onError: (error: unknown) => T,
  debounceMs: number,
  /**
   * Custom build (c6-input-lag): scheduled passes start at least this long after the previous
   * start; a trigger landing mid-run waits for the next slot instead of re-running at once.
   * `runNow` is not held back. 0 keeps the plain debounce.
   */
  minGapMs = 0
): DebouncedSingleFlight<T> {
  let timer: ReturnType<typeof setTimeout> | null = null
  let running: Promise<T> | null = null
  let rerun = false
  let lastStartAt = Number.NEGATIVE_INFINITY
  let scheduleAfterRun = false

  const drain = async (): Promise<T> => {
    let outcome: T
    do {
      rerun = false
      outcome = await run().catch(onError)
    } while (rerun)
    return outcome
  }

  const start = (): Promise<T> => {
    lastStartAt = Date.now()
    running = drain().finally(() => {
      running = null
      if (scheduleAfterRun) {
        scheduleAfterRun = false
        schedule()
      }
    })
    return running
  }

  function schedule(): void {
    if (timer) {
      clearTimeout(timer)
    }
    const wait = Math.max(debounceMs, lastStartAt + minGapMs - Date.now())
    timer = setTimeout(() => {
      timer = null
      if (running) {
        // Why: the running pass may have read its inputs before this change.
        if (minGapMs > 0) {
          scheduleAfterRun = true
        } else {
          rerun = true
        }
        return
      }
      void start()
    }, wait)
  }

  return {
    schedule,

    runNow(): Promise<T> {
      if (running) {
        rerun = true
        return running
      }
      return start()
    },

    async idle(): Promise<T | null> {
      return running ? running : null
    },

    dispose(): void {
      scheduleAfterRun = false
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
    }
  }
}
