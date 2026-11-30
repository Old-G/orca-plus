// Custom build (c6-input-lag): a follower woken by every pulse change runs at most once per gap.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDebouncedSingleFlight } from './debounced-single-flight'

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('createDebouncedSingleFlight', () => {
  it('runs once a burst settles, as before, without a gap', async () => {
    const run = vi.fn(async () => 1)
    const flight = createDebouncedSingleFlight(run, () => 0, 2_000)
    flight.schedule()
    await vi.advanceTimersByTimeAsync(1_000)
    flight.schedule()
    await vi.advanceTimersByTimeAsync(1_999)
    expect(run).toHaveBeenCalledTimes(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(run).toHaveBeenCalledTimes(1)
    flight.schedule()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(run).toHaveBeenCalledTimes(2)
    flight.dispose()
  })

  it('holds scheduled passes to one per gap, and never drops the last change', async () => {
    const starts: number[] = []
    const run = vi.fn(async () => {
      starts.push(Date.now())
      return 1
    })
    const flight = createDebouncedSingleFlight(run, () => 0, 2_000, 15_000)
    // A change every 3 s for a minute: the plain debounce would run 20 times.
    let lastChange = 0
    for (let i = 0; i < 20; i++) {
      flight.schedule()
      lastChange = Date.now()
      await vi.advanceTimersByTimeAsync(3_000)
    }
    await vi.advanceTimersByTimeAsync(15_000)
    expect(run.mock.calls.length).toBeLessThanOrEqual(5)
    for (let i = 1; i < starts.length; i++) {
      expect(starts[i] - starts[i - 1]).toBeGreaterThanOrEqual(15_000)
    }
    expect(starts.at(-1)).toBeGreaterThan(lastChange)
    flight.dispose()
  })

  it('does not hold back runNow', async () => {
    const run = vi.fn(async () => 1)
    const flight = createDebouncedSingleFlight(run, () => 0, 2_000, 15_000)
    await flight.runNow()
    await flight.runNow()
    expect(run).toHaveBeenCalledTimes(2)
    flight.dispose()
  })

  it('a change during a pass waits for the next slot instead of re-running at once', async () => {
    let release: () => void = () => {}
    const run = vi.fn(
      () =>
        new Promise<number>((resolve) => {
          release = () => resolve(1)
        })
    )
    const flight = createDebouncedSingleFlight(run, () => 0, 2_000, 15_000)
    const first = flight.runNow()
    flight.schedule()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(run).toHaveBeenCalledTimes(1)
    release()
    await first
    await vi.advanceTimersByTimeAsync(0)
    expect(run).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(run).toHaveBeenCalledTimes(2)
    release()
    flight.dispose()
  })
})
