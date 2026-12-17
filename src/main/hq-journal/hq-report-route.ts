import { hqSessionClosed } from '../../shared/hq-sessions'
import type { RelayDeps } from './hq-parent-reports'

const MAX_SKIP = 8
// A closed Lead is often replaced within seconds; give its successor time before giving up.
export const SUCCESSOR_GRACE = 10 * 60_000
export type ReportRoute = { target: string | null; skipped: string[] }

/** A report whose Lead closed goes up to the nearest open supervisor; never past an unconfirmed hop. */
export function reportRoute(deps: Pick<RelayDeps, 'parent' | 'pulse'>, child: string): ReportRoute {
  const closed = (id: string) => {
    const session = deps.pulse.getSession(id)
    return !!session && hqSessionClosed(session)
  }
  const skipped: string[] = []
  let target = deps.parent(child)?.sessionId ?? null
  while (target && closed(target)) {
    if (skipped.includes(target) || skipped.length >= MAX_SKIP) {
      return { target: null, skipped }
    }
    skipped.push(target)
    const up = deps.parent(target)?.sessionId ?? null
    target = up && up !== child ? up : null
  }
  return { target, skipped }
}

export function closedSince(pulse: RelayDeps['pulse'], ids: readonly string[]): number {
  return Math.max(0, ...ids.map((id) => pulse.getSession(id)?.closedAt ?? 0))
}

export function sameHostPath(sameHost: (a: string, b: string) => boolean, path: readonly string[]) {
  return path.every((id, i) => i === 0 || sameHost(path[i - 1], id))
}
