// Keep the provider's normal polling budget. A wake replaces a missed tick, never an extra full sweep.
const readers = new Set<() => void>()

export function resumeHqReaders(): void {
  for (const wake of readers) {
    wake()
  }
}

export function hqReaderInterval(run: () => void, interval: number): () => void {
  let last = Date.now()
  let recovery: ReturnType<typeof setTimeout> | undefined
  const tick = () => {
    const now = Date.now()
    if (now >= last && now - last < Math.min(interval / 2, 30_000)) {
      return
    }
    last = now
    run()
  }
  const timer = setInterval(tick, interval)
  timer.unref?.()
  const delay = 500 + readers.size * 350
  const wake = () => {
    if (Date.now() - last < interval || recovery) {
      return
    }
    recovery = setTimeout(() => {
      recovery = undefined
      tick()
    }, delay)
    recovery.unref?.()
  }
  readers.add(wake)
  return () => {
    readers.delete(wake)
    clearInterval(timer)
    clearTimeout(recovery)
  }
}
