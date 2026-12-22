import type { HqDmBurstDraft, HqDmTalkLine } from './hq-dm-burst-parts'
import { hqDmQuestion, hqDmRequest } from './hq-dm-burst-topic'
import { hqDmOnlyThanks, hqDmWithoutOffer } from './hq-dm-noise'
import { hqLoopAsk } from './hq-open-loop-text'

// «One sec» leaves the question open: the answer is still to come.
const LATER =
  /^(?:\S+\s+){0,2}(?:секунд\S*|сек|минут\S*|мин|сейчас|щас|ща|позже|попозже|гляну|посмотрю|проверю|уточню|подумаю|later|checking|one sec|a sec|a moment|will check|let me check)(?=\s|$|[.,!)…])/iu

function asks(line: HqDmTalkLine, asked: ReadonlySet<string>, channel: string): boolean {
  const text = hqDmWithoutOffer(line.text)
  return (
    asked.has(`${channel}|${line.ts}`) ||
    hqDmQuestion(text) ||
    hqDmRequest(text) ||
    hqLoopAsk(text) === 'own'
  )
}

// An answer may quote the question it answers; a counter-question alone leaves ours open.
const STATEMENT_WORDS = 4

function answers(line: HqDmTalkLine): boolean {
  const text = line.text.trim()
  if (!/[\p{L}\p{N}]/u.test(text) || hqDmOnlyThanks(text) || LATER.test(text)) {
    return false
  }
  return (
    !hqDmQuestion(text) ||
    (text.match(/[^.!?？\n]+[.!?？\n]*/gu) ?? []).some(
      (part) => !hqDmQuestion(part) && part.trim().split(/\s+/).length >= STATEMENT_WORDS
    )
  )
}

function unanswered(
  lines: readonly HqDmTalkLine[],
  asked: ReadonlySet<string>,
  channel: string
): boolean {
  const at = lines.findLastIndex((line) => line.mine && asks(line, asked, channel))
  return at !== -1 && !lines.slice(at + 1).some((line) => !line.mine && answers(line))
}

/** Whether closing words may still answer the owner: his question before them is open, or nothing
 *  before them is visible. Bare thanks never answer; without a transcript the words decide alone. */
export function hqDmStillOpen(
  burst: readonly HqDmBurstDraft[],
  talk: readonly HqDmTalkLine[] | undefined,
  asked: () => ReadonlySet<string>
): boolean {
  if (!talk || burst.every((line) => hqDmOnlyThanks(line.text))) {
    return false
  }
  const { at, channel, threadTs } = burst[0]
  const before = talk.filter((line) => line.at < at).toSorted((a, b) => a.at - b.at)
  const here = before.filter((line) =>
    threadTs ? line.root === threadTs || line.ts === threadTs : line.root === null
  )
  if (!here.length) {
    return true
  }
  const known = asked()
  if (unanswered(here, known, channel)) {
    return true
  }
  // People answer a thread's question at the top level and the other way round.
  const last = before.findLastIndex((line) => line.mine)
  return last !== -1 && unanswered(before.slice(last), known, channel)
}
