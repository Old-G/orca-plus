// Custom build (p1c-feed-delta): the feed read as a delta against the copy the screen holds — only new
// and changed rows cross from main, unchanged rows stay the same objects, and an unchanged feed sets
// nothing. A delta that does not fit the copy (main restarted, the version evicted) is asked again whole.
import {
  applyHqFeedDelta,
  readHqFeedDelta,
  type HqFeedDeltaCopy
} from '../../../../../shared/hq-feed-delta'

export type HqPlusFeedRead =
  /** The host sends deltas: `copy` is the screen's next copy (the same object — nothing changed). */
  | { kind: 'delta'; copy: HqFeedDeltaCopy }
  /** An older host answered the whole feed; the screen reads it as before. */
  | { kind: 'whole'; value: unknown }

export async function readHqPlusFeed(
  call: (method: string, params: Record<string, unknown>) => Promise<unknown>,
  params: Record<string, unknown>,
  copy: HqFeedDeltaCopy | null
): Promise<HqPlusFeedRead> {
  const answer = await call('hq.feed', { ...params, delta: copy?.version ?? '' })
  const delta = readHqFeedDelta(answer)
  if (!delta) {
    return { kind: 'whole', value: answer }
  }
  const next = applyHqFeedDelta(delta, copy)
  if (next) {
    return { kind: 'delta', copy: next }
  }
  const answerAgain = await call('hq.feed', { ...params, delta: '' })
  const whole = readHqFeedDelta(answerAgain)
  if (!whole) {
    return { kind: 'whole', value: answerAgain }
  }
  const fresh = applyHqFeedDelta(whole, null)
  if (!fresh) {
    throw new Error('hq.feed sent a delta that does not apply')
  }
  return { kind: 'delta', copy: fresh }
}
