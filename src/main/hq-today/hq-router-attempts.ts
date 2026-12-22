import { hqRouterStopRetries, type HqRouterStop } from '../../shared/hq-router-stop'

export const HQ_ROUTER_START_TRIES = 3
export const HQ_ROUTER_RETRY_MS = 2 * 60_000

type Attempt = { count: number; next: number }

/** Which messages the router already tried to place, and when one may be tried again. */
export function hqRouterAttempts() {
  const tried = new Map<string, Attempt>()
  return {
    has: (id: string) => tried.has(id),
    /** Free for a first try, or due for another one. */
    open: (keys: readonly string[], now: number) =>
      keys.every((id) => now >= (tried.get(id)?.next ?? 0)),
    /** The card was tried and may go again; a message that joined it since does not hold it back. */
    due: (keys: readonly string[], now: number) =>
      keys.some((id) => tried.has(id)) && keys.every((id) => now >= (tried.get(id)?.next ?? 0)),
    /** Taken before the asynchronous start, so an overlapping poll cannot start a second one. */
    reserve(keys: readonly string[]): number {
      const count = Math.max(0, ...keys.map((id) => tried.get(id)?.count ?? 0)) + 1
      keys.forEach((id) => tried.set(id, { count, next: Infinity }))
      return count
    },
    /** True when the stop is temporary and a try is left. */
    again(keys: readonly string[], stop: HqRouterStop, now: number): boolean {
      const count = Math.max(0, ...keys.map((id) => tried.get(id)?.count ?? 0))
      if (!hqRouterStopRetries(stop) || count >= HQ_ROUTER_START_TRIES) {
        return false
      }
      keys.forEach((id) => tried.set(id, { count, next: now + HQ_ROUTER_RETRY_MS }))
      return true
    }
  }
}
