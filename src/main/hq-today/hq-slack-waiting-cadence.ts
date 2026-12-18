// Custom build (pulse-main-stalls, 15.12): how often the Slack answer reader reads each open question.
// Every question was read every minute — a thread read and a reactions read each, about 4,000 Slack
// calls an hour for some 25 open questions, most of them days old. A question asked or answered within
// the hour is still read every minute; an older one every few minutes.
import { parseSlackThreadRef } from '../../shared/hq-waiting-replies'
import type { PulseWaiting } from '../../shared/pulse-types'

// Why: an old question would claim every later DM from that person as its answer.
export const HQ_SLACK_DM_WATCH_MS = 7 * 24 * 60 * 60_000
// Why two weeks: a reaction comes late more often than text, but each open question costs a read a minute.
export const HQ_SLACK_REACTION_WATCH_MS = 14 * 24 * 60 * 60_000

const HOUR_MS = 60 * 60_000
const DAY_MS = 24 * HOUR_MS
/** Why: the poll fires once a minute, so «a minute since» may land a few seconds short. */
const TICK_SLACK_MS = 5_000

const SOON_EVERY_MS = 5 * 60_000
const OLD_EVERY_MS = 15 * 60_000

/** How long after its last read a question is read again; 0 = on every pass. */
export function hqSlackWaitingReadEveryMs(waiting: PulseWaiting, now: number): number {
  const lastMove = Math.max(waiting.createdAt, waiting.repliedAt ?? 0)
  const age = now - lastMove
  if (age <= HOUR_MS) {
    return 0
  }
  const every = age <= DAY_MS ? SOON_EVERY_MS : OLD_EVERY_MS
  // Why every pass: the reader measures both cutoffs from createdAt and stops reading DMs, then
  // reactions, past them; a slow cadence could skip the last read before one and lose an answer.
  const sinceCreated = now - waiting.createdAt
  for (const cutoff of [HQ_SLACK_DM_WATCH_MS, HQ_SLACK_REACTION_WATCH_MS]) {
    if (sinceCreated <= cutoff && sinceCreated + every + TICK_SLACK_MS > cutoff) {
      return 0
    }
  }
  return every
}

/** Where a question waits for its answer: its person and its thread. Questions sharing either are read
 *  together, so a message is never judged against only some of the questions it may answer. */
function placesOf(
  waiting: PulseWaiting,
  joinUnresolvedDms: boolean,
  hasSlackId: (waiting: PulseWaiting) => boolean
): string[] {
  const places: string[] = []
  if (waiting.personId) {
    places.push(`person:${waiting.personId}`)
  }
  const thread = parseSlackThreadRef(waiting.sourceRef || waiting.source)
  // Why one shared place: a person with no thread ref may resolve to the very DM another question names
  // by ref alone; that DM is unknown without a Slack call, so both kinds are read together — but only
  // while a question of the second kind is open, or every question with a person would be tied up.
  if (
    joinUnresolvedDms &&
    ((waiting.personId && !thread) || (thread?.channel.startsWith('D') && !hasSlackId(waiting)))
  ) {
    places.push('dm:unresolved')
  }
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
  now: number,
  slackIdOf?: (personId: string) => string | null
): Set<string> {
  // Why the Slack id, not the person: a contact known only from ClickUp has a person but no sender,
  // so its DM is read like one with no person at all. Looked up once per person, only for DM refs.
  const slackIds = new Map<string, boolean>()
  const hasSlackId = (waiting: PulseWaiting): boolean => {
    if (!waiting.personId) {
      return false
    }
    if (!slackIdOf) {
      return true
    }
    let known = slackIds.get(waiting.personId)
    if (known === undefined) {
      known = Boolean(slackIdOf(waiting.personId))
      slackIds.set(waiting.personId, known)
    }
    return known
  }
  const isDmRef = (waiting: PulseWaiting): boolean =>
    Boolean(parseSlackThreadRef(waiting.sourceRef || waiting.source)?.channel.startsWith('D'))
  // Why both kinds: the wildcard only bridges a DM ref to a person-only question that may resolve to it.
  const joinUnresolvedDms =
    open.some((waiting) => isDmRef(waiting) && !hasSlackId(waiting)) &&
    open.some((waiting) => waiting.personId && !waiting.sourceRef && hasSlackId(waiting))
  const due = new Set<string>()
  const duePlaces = new Set<string>()
  for (const waiting of open) {
    const read = lastRead.get(waiting.id)
    if (
      read === undefined ||
      now - read + TICK_SLACK_MS >= hqSlackWaitingReadEveryMs(waiting, now)
    ) {
      due.add(waiting.id)
      for (const place of placesOf(waiting, joinUnresolvedDms, hasSlackId)) {
        duePlaces.add(place)
      }
    }
  }
  // Why repeat: a question pulled in by its person may share a thread with another person's question.
  for (let grew = true; grew;) {
    grew = false
    for (const waiting of open) {
      const places = placesOf(waiting, joinUnresolvedDms, hasSlackId)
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
