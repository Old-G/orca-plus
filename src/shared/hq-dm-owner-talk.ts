import type { HqDmBurstDraft, HqDmTalkLine } from './hq-dm-burst-parts'
import { hqDmQuestion, hqDmRefConflict, hqDmRequest } from './hq-dm-burst-topic'
import { ACTION_CUE, hqDmMayClose, hqDmOnlyThanks } from './hq-dm-noise'
import { hqLoopAsk } from './hq-open-loop-text'

/** The owner wrote by hand this recently (ms): he is talking, and gets as long again to answer. */
export const HQ_DM_OWNER_TALK_MS = 10 * 60_000
const WAIT_MAX_MS = 2 * HQ_DM_OWNER_TALK_MS

// Why verb forms, not a list of verbs: «will you…», «отправишь…?», «отправим…?» ask for a deed whatever the
// verb, and «спрошу», «I’ll check» promise one. A wrong hit costs a card; a miss loses the message.
const ASKS_DEED =
  /(?<!\p{L})(?:\p{L}{2,}(?:[еёи]шь(?:ся)?|[еёи]те(?:сь)?|[еёи]м(?:ся)?)|(?:will|would|could|can|shall|should|may) (?:you|we|i)|(?:are|were) (?:you|we) (?:going|able|planning) to|(?:do|did|have) (?:you|we))(?!\p{L})/iu
const PROMISES =
  /(?<!\p{L})(?:\p{L}{2,}[ую](?:сь)?|(?:i|we)(?:['’]ll| will| shall)|let me|(?:going|need|have) to|gonna|later|позже|потом)(?!\p{L})/iu

/** A request, or something to look at: his words alone do not finish it. */
function asks(burst: readonly HqDmBurstDraft[]): boolean {
  const text = burst.map((line) => line.text).join('\n')
  return (
    burst.some((line) => line.files.length > 0 || line.links.length > 0) ||
    hqDmRequest(text) ||
    // «I need to know whether…» asks for more than a word back.
    (hqDmQuestion(text) && !/[?？]/u.test(text)) ||
    ACTION_CUE.test(text.toLowerCase()) ||
    ASKS_DEED.test(text) ||
    hqLoopAsk(text.replace(/[?？]/gu, ' ')) !== null
  )
}

/** A question back, a bare promise or thanks, a picture or a link alone, or words about another task leave
 *  the question open. */
function answers(reply: string, asked: string): boolean {
  const said = reply.replace('[file]', ' ').replace(/https?:\/\/\S+|:[a-z0-9_+-]+:/gi, ' ')
  return (
    /\p{L}/u.test(said) &&
    !hqDmQuestion(reply) &&
    !PROMISES.test(reply) &&
    !hqDmMayClose(reply) &&
    !hqDmOnlyThanks(reply) &&
    !hqDmRefConflict(asked, reply)
  )
}

const inPlace = (line: HqDmTalkLine, root: string | null): boolean =>
  line.root === root || line.ts === root

/** While the owner writes in a DM himself, a message waits for his answer. `until`: ask again then, when
 *  all he said is in. `answered`: a plain question he answered. `spoke`: he wrote back under anything else
 *  — words cannot tell whether that settled it, so he gets a card and the router leaves it alone. Null:
 *  the usual way. */
export function hqDmOwnerTalk(
  burst: readonly HqDmBurstDraft[],
  talk: readonly HqDmTalkLine[] | undefined,
  now: number
): { until: number } | 'answered' | 'spoke' | null {
  if (!talk || !burst.length) {
    return null
  }
  const first = burst[0].at
  const last = Math.max(...burst.map((line) => line.lastAt ?? line.at))
  const root = burst[0].threadTs ?? null
  const lines = talk.toSorted((a, b) => a.at - b.at)
  const before = lines.filter((line) => line.mine && line.at < first)
  // Why: under his agent's message the person answers the agent, whatever he is writing elsewhere.
  const spoke = before.findLast((line) => inPlace(line, root))
  if (
    !before.some((line) => line.hand && line.at >= first - HQ_DM_OWNER_TALK_MS) ||
    (spoke && !spoke.hand)
  ) {
    return null
  }
  const until = Math.min(last + HQ_DM_OWNER_TALK_MS, first + WAIT_MAX_MS)
  if (now < until) {
    return { until }
  }
  const own = new Set(burst.map((line) => line.ts))
  const replies = lines.filter((line) => {
    if (!line.hand || line.at <= last) {
      return false
    }
    // Why the line right above: his words may answer a later message, not this one.
    const above = lines.findLast(
      (other) => !other.mine && other.at < line.at && inPlace(other, line.root)
    )
    return !!above && own.has(above.ts)
  })
  if (!replies.length) {
    return null
  }
  const said = burst.map((line) => line.text).join('\n')
  const question = hqDmQuestion(said) && !asks(burst)
  // Why not after an edit: his answer may be to the words before it.
  const edited = burst.some((line) => line.ownerSpoke)
  return question && !edited && replies.some((line) => answers(line.text, said))
    ? 'answered'
    : 'spoke'
}
