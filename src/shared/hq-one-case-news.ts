// Custom build (hq-one-case): a request that joined an open card is news to the owner. What of a card's
// new words raises it again, and when the last such request came.
import { ACTION_CUE } from './hq-dm-noise'
import { hqDmParts, type HqDmBurstDraft } from './hq-dm-burst-parts'
import { hqDmQuestion, hqDmRequest } from './hq-dm-burst-topic'
import { hqLoopAsk } from './hq-open-loop-text'

/** «What do you mean?» with at least eight words of the person's own after it. Why a closed list: any
 *  other short question may be the request itself. */
const ECHO = /^\s*в\s+(?:плане|смысле)\?(?=(?:\s+\S+){8})/iu

/** Whether the message asks, names a ticket or brings a link or a file. */
export function asksOrBrings(draft: Pick<HqDmBurstDraft, 'text' | 'links' | 'files'>): boolean {
  // Why: «в плане? …» and then an explanation is a word of the talk; the question is answered on the spot.
  const text = draft.text.replace(ECHO, '')
  return (
    draft.files.length > 0 ||
    draft.links.length > 0 ||
    /[?？]|https?:|\b[A-Z][A-Z0-9]+-\d+\b|\d{6,}/u.test(text) ||
    hqDmQuestion(text) ||
    hqDmRequest(text) ||
    ACTION_CUE.test(text.toLowerCase()) ||
    hqLoopAsk(text) !== null
  )
}

const joinedAsks = (card: HqDmBurstDraft) =>
  hqDmParts(card).filter((part) => part.joined && asksOrBrings(part))

/** The requests that joined the card since `before`, in their own words; null when none did. A request
 *  whose words were edited is not new; talk edited into a request is. */
export function hqCaseNews(before: HqDmBurstDraft | null, now: HqDmBurstDraft): string | null {
  if (!before) {
    return null
  }
  const known = new Set(
    hqDmParts(before)
      .filter(asksOrBrings)
      .flatMap((part) => [part.ts, ...(part.more ?? [])])
  )
  const news = joinedAsks(now).filter((part) => !known.has(part.ts))
  const words = news.map((part) => part.text.trim() || [...part.links, ...part.files].join('\n'))
  return news.length > 0 ? words.join('\n') : null
}

/** When the last request that joined the card was written; null when none did. */
export function hqCaseAskedAt(card: HqDmBurstDraft): number | null {
  const asks = joinedAsks(card)
  return asks.length > 0 ? Math.max(...asks.map((part) => part.at)) : null
}
