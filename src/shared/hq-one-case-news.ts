// Custom build (hq-one-case): a line that joined an open card is news to the owner. What of a card's
// new words raises it again, and when the last such line came.
import { ACTION_CUE, EMOJI_SAYS, hqIsDmNoise } from './hq-dm-noise'
import { hqDmParts, type HqDmBurstDraft } from './hq-dm-burst-parts'
import { hqDmQuestion, hqDmRequest } from './hq-dm-burst-topic'
import { hqLoopAsk } from './hq-open-loop-text'
import { hqCutVoice } from './hq-voice-message'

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

/** Whether the line raises the card it joins: any line but thanks, «ok» and the like. Why not only what
 *  reads as a request: no list of words knows them all, and a request joined in silence is lost. */
export function hqCaseAsks(draft: Pick<HqDmBurstDraft, 'text' | 'links' | 'files'>): boolean {
  const { text } = draft
  return asksOrBrings(draft) || EMOJI_SAYS.test(text) || hqCutVoice(text) || !hqIsDmNoise(text)
}

const joinedAsks = (card: HqDmBurstDraft) =>
  hqDmParts(card).filter((part) => part.joined && hqCaseAsks(part))

/** What joined the card since `before`, in its own words; null when nothing but thanks did. A line whose
 *  words were edited is not new; an «ok» edited into more is. */
export function hqCaseNews(before: HqDmBurstDraft | null, now: HqDmBurstDraft): string | null {
  if (!before) {
    return null
  }
  const known = new Set(
    hqDmParts(before)
      .filter(hqCaseAsks)
      .flatMap((part) => [part.ts, ...(part.more ?? [])])
  )
  const news = joinedAsks(now).filter((part) => !known.has(part.ts))
  const words = news.map((part) => part.text.trim() || [...part.links, ...part.files].join('\n'))
  return news.length > 0 ? words.join('\n') : null
}

/** When the last line that raised the card was written; null when none did. */
export function hqCaseAskedAt(card: HqDmBurstDraft): number | null {
  const asks = joinedAsks(card)
  return asks.length > 0 ? Math.max(...asks.map((part) => part.at)) : null
}
