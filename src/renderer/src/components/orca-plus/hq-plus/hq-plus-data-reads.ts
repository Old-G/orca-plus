// Custom build (hq-plus-ui): which of the HQ+ screen's reads a pulse write may change, when the next
// write-driven read may run, and whether an answer is the same as last time. Its own file since C6b.
import type { PulseEntity } from '../../../../../shared/pulse-types'
import {
  pulseBellChangeTouches,
  type PulseBellChange
} from '../../../../../shared/pulse-bell-change'

/**
 * Custom build (c6b-hq-read-gap): with live agents pulse writes come back to back, and rereading the
 * feed on each kept the main process busy ~10 s a minute. A write-driven read waits this long after
 * the last one began; the screen's own buttons still read at once.
 */
export const HQ_PLUS_READ_GAP_MS = 4_000

/** How long a write-driven read still waits: 0 when the last one began at least `gap` ago. */
export function hqPlusReadWait(lastStart: number, now: number, gap = HQ_PLUS_READ_GAP_MS): number {
  return Math.max(0, lastStart + gap - now)
}

/** Custom build (p1c-feed-delta): the screen's reads, each reread only on a write that may change it. */
export type HqPlusRead =
  | 'feed'
  | 'waits'
  | 'people'
  | 'sessions'
  | 'stats'
  | 'upcoming'
  | 'chatLinks'

const ACTIVITY: readonly PulseEntity[] = ['journal', 'inbox', 'conversation', 'waiting']
// Why: null — no pulse write changes it (the automations); the 20 s timer rereads it.
const READ_ENTITIES: Record<HqPlusRead, readonly PulseEntity[] | null> = {
  feed: ACTIVITY,
  waits: ['waiting'],
  people: ['person', 'waiting'],
  sessions: ACTIVITY,
  stats: ACTIVITY,
  upcoming: null,
  chatLinks: ACTIVITY
}
export const ALL_READS = Object.keys(READ_ENTITIES) as HqPlusRead[]
/** Which reads a bell change may concern; no change (the timer, a button) — all of them. */
export function hqPlusReadsFor(change?: PulseBellChange | null): HqPlusRead[] {
  if (!change || !change.entities) {
    return ALL_READS
  }
  return ALL_READS.filter((read) => {
    const wanted = READ_ENTITIES[read]
    return wanted !== null && pulseBellChangeTouches(change, wanted)
  })
}

/**
 * Custom build (hq-plus-feed-trim, owner 13.11): the same answer again sets nothing, so the screen does
 * not redraw a week of rows on every pulse write. `skip` names fields that change on every call.
 */
export function hqPlusSameAs(
  last: { current: Map<string, string> },
  key: string,
  value: unknown,
  skip?: string
): boolean {
  const text = JSON.stringify(
    value,
    skip ? (field, inner) => (field === skip ? undefined : inner) : undefined
  )
  if (last.current.get(key) === text) {
    return true
  }
  last.current.set(key, text)
  return false
}
