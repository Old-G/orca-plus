// Custom build (pulse-main-stalls, 15.12): how often the Slack answer reader reads each open question.
// Every question was read every minute — a thread read and a reactions read each, about 4,000 Slack
// calls an hour for some 25 open questions, most of them days old. A question asked or answered within
// the hour is still read every minute; an older one every few minutes.
import { parseSlackThreadRef } from '../../shared/hq-waiting-replies'
import type { PulseWaiting } from '../../shared/pulse-types'

const HOUR_MS = 60 * 60_000
const DAY_MS = 24 * HOUR_MS
/** Why: the poll fires once a minute, so «a minute since» may land a few seconds short. */
const TICK_SLACK_MS = 5_000

/** How long after its last read a question is read again; 0 = on every pass. */
export function hqSlackWaitingReadEveryMs(waiting: PulseWaiting, now: number): number {
  const lastMove = Math.max(waiting.createdAt, waiting.repliedAt ?? 0)
  const age = now - lastMove
  if (age <= HOUR_MS) {
    return 0
  }
  return age <= DAY_MS ? 5 * 60_000 : 15 * 60_000
}

/** Where a question waits for its answer: its person and its thread. Questions sharing either are read
 *  together, so a message is never judged against only some of the questions it may answer. */
function placesOf(waiting: PulseWaiting): string[] {
  const places: string[] = []
  if (waiting.personId) {
    places.push(`person:${waiting.personId}`)
  }
  const thread = parseSlackThreadRef(waiting.sourceRef)
  if (thread) {
    places.push(`thread:${thread.channel}:${thread.threadTs}`)
    if (thread.channel.startsWith('D')) {
      places.push(`dm:${thread.channel}`)
    }
  }
  return places
}

/** The ids of the open questions this pass reads: each one due by its cadence, with every question
 *  that shares a person or a thread with a due one. */
export function hqSlackWaitingDueIds(
  open: readonly PulseWaiting[],
  lastRead: ReadonlyMap<string, number>,
  now: number
): Set<string> {
  const due = new Set<string>()
  const duePlaces = new Set<string>()
  for (const waiting of open) {
    const read = lastRead.get(waiting.id)
    if (
      read === undefined ||
      now - read + TICK_SLACK_MS >= hqSlackWaitingReadEveryMs(waiting, now)
    ) {
      due.add(waiting.id)
      for (const place of placesOf(waiting)) {
        duePlaces.add(place)
      }
    }
  }
  // Why repeat: a question pulled in by its person may share a thread with another person's question.
  for (let grew = true; grew;) {
    grew = false
    for (const waiting of open) {
      const places = placesOf(waiting)
      if (due.has(waiting.id) || !places.some((place) => duePlaces.has(place))) {
        continue
      }
      due.add(waiting.id)
      places.forEach((place) => duePlaces.add(place))
      grew = true
    }
  }
  return due
}
