// Custom build (owner-asks, F1 25.12; F3): when an answer counts as read, the same on the Mac and on the phone:
// its end stood on screen for three seconds. Opening the chat is not enough: a long answer starts above.
import { hqOwnerAskOutcome, type HqOwnerAskSeen } from './hq-owner-asks'

export const HQ_ANSWER_LOOK_MS = 1_000
const READ_AFTER_MS = 3_000
/** Looks further apart than this were not one stretch of reading: the screen slept in between. */
const LOOK_GAP_MS = 2_500
/** Half a line of text: the last line itself, not the space under it. */
const LAST_LINE_PX = 10
/** What the transcript itself takes for its end. */
const AT_END_PX = 24

export type HqChatSight = {
  scroller: Element | null
  /** Pixels scrolled up from the chat's end; null when what is shown does not end where the chat does. */
  fromEnd: number | null
  /** The drawn answer: its row, and its words without the row's own buttons under them. */
  answer: { row: Element; words: Element } | null
}

/** The strip along the element's bottom is on screen: not scrolled away, folded, or under another panel. */
function bottomInSight(element: Element, within: Element = element): boolean {
  const box = element.getBoundingClientRect()
  if (box.height === 0) {
    return false
  }
  const y = box.bottom - Math.min(LAST_LINE_PX, box.height / 2)
  // Why three points: a floating button may cover one of them.
  return [0.1, 0.5, 0.9].some((part) => {
    const hit = element.ownerDocument.elementFromPoint(box.left + box.width * part, y)
    return hit !== null && within.contains(hit)
  })
}

/** How long the owner must look before this one is read; null while there is nothing to read in sight. */
export function hqAnswerReadAfter(
  ask: Pick<HqOwnerAskSeen, 'state' | 'answerItemId'>,
  { scroller, fromEnd, answer }: HqChatSight
): number | null {
  const onScreen = scroller !== null && bottomInSight(scroller)
  if (ask.state !== 'answered' || !ask.answerItemId) {
    // Nothing was answered, so there are no words to reach: he is in the chat and sees how it stands.
    return onScreen ? 0 : null
  }
  // Why the chat's end too: half of the answers have later turns under them, and he reads from the end.
  const atEnd = onScreen && fromEnd !== null && fromEnd <= AT_END_PX
  return atEnd || (answer !== null && bottomInSight(answer.words, answer.row))
    ? READ_AFTER_MS
    : null
}

const keyOf = (ask: HqOwnerAskSeen): string =>
  `${ask.sessionId} ${ask.askId} ${hqOwnerAskOutcome(ask)}`

/** One look a second: counts how long each unread answer stays in sight and notes the ones that were read. */
export function createHqAnswerReader(
  note: (sessionId: string, asks: readonly HqOwnerAskSeen[]) => Promise<unknown>
): (
  unread: readonly HqOwnerAskSeen[],
  readAfter: (ask: HqOwnerAskSeen) => number | null,
  now: number
) => void {
  let since = new Map<string, number>()
  let lookedAt = -Infinity
  const sending = new Set<string>()
  return (unread, readAfter, now) => {
    if (now - lookedAt > LOOK_GAP_MS || now < lookedAt) {
      since = new Map()
    }
    lookedAt = now
    const inSight = new Map<string, number>()
    const read = new Map<string, HqOwnerAskSeen[]>()
    for (const ask of unread) {
      const key = keyOf(ask)
      const after = sending.has(key) ? null : readAfter(ask)
      if (after === null) {
        continue
      }
      const from = since.get(key) ?? now
      inSight.set(key, from)
      if (now - from >= after) {
        read.set(ask.sessionId, [...(read.get(ask.sessionId) ?? []), ask])
      }
    }
    since = inSight
    for (const [sessionId, asks] of read) {
      const keys = asks.map(keyOf)
      keys.forEach((key) => sending.add(key))
      void note(sessionId, asks).finally(() => keys.forEach((key) => sending.delete(key)))
    }
  }
}
