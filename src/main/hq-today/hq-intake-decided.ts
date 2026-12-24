// Custom build (hq-router T8): a 👾 the owner already decided raises no card of its own. A message folded
// into a card, or taken and finished by a chat, has no inbox row — its decision is kept elsewhere.
import { hqIntakeKey, readHqIntake } from '../../shared/hq-slack-intake'
import { INBOX_GONE_ACTION } from '../orca-plus/pulse/pulse-inbox'

type Row = { refId: string | null; doneAt: number | null; doneAction: string | null }

/** Keys of the messages folded into closed cards → when the last of those cards closed. One the bell
 *  closed by itself (`gone`) decided nothing. */
function hqDecidedInBursts(rows: readonly Row[]): Map<string, number> {
  const decided = new Map<string, number>()
  for (const { refId, doneAt, doneAction } of rows) {
    const card = doneAt === null || doneAction === INBOX_GONE_ACTION ? null : readHqIntake(refId)
    for (const ts of card?.more ?? []) {
      const key = hqIntakeKey({ channel: card!.channel, ts })
      decided.set(key, Math.max(decided.get(key) ?? 0, doneAt!))
    }
  }
  return decided
}

export type HqDecidedMark = {
  /** When its card's burst was decided, or the chat that had it finished; null when neither. */
  at: number | null
  /** When a pass first saw a 👾 on it. */
  seenAt: number | null
}

/** `closed`: the closed cards of a pass; `timesOf`: the message's own records (aiMarkTimes). */
export function hqDecidedMarks(
  closed: readonly Row[],
  timesOf: (channel: string, ts: string) => { seenAt: number | null; doneAt: number | null }
): (draft: { channel: string; ts: string }) => HqDecidedMark {
  const bursts = hqDecidedInBursts(closed)
  return (draft) => {
    const { seenAt, doneAt } = timesOf(draft.channel, draft.ts)
    return { at: Math.max(bursts.get(hqIntakeKey(draft)) ?? 0, doneAt ?? 0) || null, seenAt }
  }
}

/** `old`: the 👾 was there before the decision; `again`: put after it, so it asks anew. `madeAfter`: what
 *  is known of the 👾 on it now — lost with a restart, and then the first sighting tells. */
export function hqDecidedState(
  { at, seenAt }: HqDecidedMark,
  madeAfter: number | null
): 'open' | 'old' | 'again' {
  if (at === null) {
    return 'open'
  }
  const made = madeAfter ?? seenAt
  return made !== null && made <= at ? 'old' : 'again'
}
