import type { HqDmBurstDraft, HqDmTalkLine } from './hq-dm-burst-parts'
import { hqDmQuestion, hqDmRequest } from './hq-dm-burst-topic'
import { ACTION_CUE, hqDmCloses, hqDmMayClose, hqDmRefusal } from './hq-dm-noise'
import { hqLoopAsk } from './hq-open-loop-text'

/** The owner wrote by hand this recently (ms): he is talking, and gets as long again to answer. */
export const HQ_DM_OWNER_TALK_MS = 10 * 60_000
const WAIT_MAX_MS = 2 * HQ_DM_OWNER_TALK_MS

/** A request, or something to look at: his words alone do not finish it. */
function asks(burst: readonly HqDmBurstDraft[]): boolean {
  const text = burst.map((line) => line.text).join('\n')
  return (
    burst.some((line) => line.files.length > 0 || line.links.length > 0) ||
    hqDmRequest(text) ||
    // «I need to know whether…» asks for more than a word back.
    (hqDmQuestion(text) && !/[?？]/u.test(text)) ||
    ACTION_CUE.test(text.toLowerCase()) ||
    hqLoopAsk(text.replace(/[?？]/gu, ' ')) !== null
  )
}

/** A question back, a bare promise, a picture or a link alone leaves the message open; a bare «ok» or
 *  «no» answers only a question. */
function answers(reply: string, question: boolean): boolean {
  const said = reply.replace('[file]', ' ').replace(/https?:\/\/\S+|:[a-z0-9_+-]+:/gi, ' ')
  return (
    /\p{L}/u.test(said) &&
    !hqDmQuestion(reply) &&
    !hqDmMayClose(reply) &&
    (question || !(hqDmCloses(reply) || hqDmRefusal(reply)))
  )
}

const inPlace = (line: HqDmTalkLine, root: string | null): boolean =>
  line.root === root || line.ts === root

/** While the owner writes in a DM himself, a message waits for his answer. `until`: ask again then, when
 *  all he said is in. `answered`: he did, and nothing in it is left to do. Null: the usual way. */
export function hqDmOwnerTalk(
  burst: readonly HqDmBurstDraft[],
  talk: readonly HqDmTalkLine[] | undefined,
  now: number
): { until: number } | 'answered' | null {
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
  if (asks(burst)) {
    return null
  }
  const own = new Set(burst.map((line) => line.ts))
  const question = hqDmQuestion(burst.map((line) => line.text).join('\n'))
  const answered = lines.some((line) => {
    if (!line.hand || line.at <= last || !answers(line.text, question)) {
      return false
    }
    // Why the line right above: his words may answer a later message, not this one.
    const above = lines.findLast(
      (other) => !other.mine && other.at < line.at && inPlace(other, line.root)
    )
    return !!above && own.has(above.ts)
  })
  return answered ? 'answered' : null
}
