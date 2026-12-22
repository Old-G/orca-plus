import type { HqDmBurstDraft, HqDmTalkLine } from './hq-dm-burst-parts'
import { hqDmQuestion, hqDmRequest } from './hq-dm-burst-topic'
import { hqDmOnlyThanks, hqDmReceipt, hqDmWithoutOffer } from './hq-dm-noise'
import { hqLoopAsk } from './hq-open-loop-text'

// «One sec» leaves the question open: the answer is still to come.
const LATER =
  /^(?:\S+\s+){0,2}(?:секунд\S*|сек|минут\S*|мин|сейчас|щас|ща|позже|попозже|гляну|посмотрю|проверю|уточню|подумаю|later|checking|one sec|a sec|a moment|will check|let me check)(?=\s|$|[.,!)…])/iu

// An instruction («проверь выгрузку») is taken in with an «ok»; these want the «ok» itself.
const WANTS_REPLY =
  /соглас|подтверд|разреш|одобр|утверд|предлага|(?:^|[^\p{L}])(?:скажи|подскажи|ответь|напиши|сообщи|выбери|реши|дай|давай|жду|можно|если|\p{L}+ ли)(?:те)?(?=$|[^\p{L}])|\b(?:confirm|approve|agree|let me know|let'?s|tell|reply|answer|choose|if|whether)\b/iu

// «Когда закончу, напишу.» inside a report and a heading «Откуда разница:» are no questions.
const CONJUNCTION =
  /^\s*(?:(?:и|а|но|and|but)\s+)?(?:когда|откуда|куда|где|кто|что|как|сколько|почему|when|where|what|who|how|why)(?=\s)/iu

function withoutStatements(text: string): string {
  const parts = text.match(/[^.!?？\n]+[.!?？\n]*/gu) ?? []
  const states = (part: string): boolean =>
    CONJUNCTION.test(part) &&
    !/[?？]/.test(part) &&
    (/:\s*$/.test(part) || (parts.length > 1 && part.includes(',')))
  return parts.filter((part) => !states(part)).join('')
}

function asks(line: HqDmTalkLine, receipt: boolean): boolean {
  const text = withoutStatements(hqDmWithoutOffer(line.text))
  if (receipt && !hqDmQuestion(text) && !WANTS_REPLY.test(text)) {
    return false
  }
  return hqDmQuestion(text) || hqDmRequest(text) || hqLoopAsk(text) === 'own'
}

// An answer may quote the question it answers; a counter-question alone leaves ours open.
const STATEMENT_WORDS = 4

function answers(line: HqDmTalkLine): boolean {
  const text = hqDmWithoutOffer(line.text).trim()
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

/** The owner's last ask in `place` that nobody answered there or in the thread under it. */
function unanswered(
  before: readonly HqDmTalkLine[],
  place: (line: HqDmTalkLine) => boolean,
  isAsked: (line: HqDmTalkLine) => boolean,
  receipt: boolean
): boolean {
  const here = before.filter((line) => line.mine && place(line))
  const ask = here.findLast((line) => isAsked(line) || asks(line, receipt))
  return (
    !!ask &&
    !before.some(
      (line) =>
        !line.mine && line.at > ask.at && (place(line) || line.root === ask.ts) && answers(line)
    )
  )
}

const inThread =
  (root: string | null) =>
  (line: HqDmTalkLine): boolean =>
    root ? line.root === root || line.ts === root : line.root === null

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
  const here = inThread(threadTs ?? null)
  if (!before.some(here)) {
    return true
  }
  const known = asked()
  const isAsked = (line: HqDmTalkLine): boolean => known.has(`${channel}|${line.ts}`)
  const receipt = burst.every((line) => hqDmReceipt(line.text) || hqDmOnlyThanks(line.text))
  if (unanswered(before, here, isAsked, receipt)) {
    return true
  }
  // People answer a thread's question at the top level and the other way round.
  const last = before.findLast((line) => line.mine)
  return (
    !!last && unanswered(before.slice(before.indexOf(last)), inThread(last.root), isAsked, receipt)
  )
}
