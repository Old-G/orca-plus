import type { HqDmBurstDraft, HqDmTalkLine } from './hq-dm-burst-parts'
import { hqDmCloses, hqDmOnlyThanks, hqDmWithoutOffer } from './hq-dm-noise'

// Every list here names what is safe to pass over; wording it misses keeps the card.
const DONE =
  /^(?:(?:(?:всё|все|уже|я) )?(?:(?!(?:не|ни|ты|вы|бы|кто|что|чтобы|когда|если|как|где|будет|будут|должен|должна|почти|пока|скоро|сколько) )\p{L}+ )?(?:готов[аоы]?|сделано|(?:сделал|запустил|включил|выключил|выкатил|исправил|починил|обновил|отправил|закрыл|проверил)[аи]?|прош[её]л|прошл[аио])|(?:(?:it is|it[’']s|all|the \p{L}+ is) )?(?:done|ready|fixed|deployed|live)|(?:ошибок|расхождений|замечаний) нет|(?:спасибо|thanks) (?:за|for) \p{L}+)$/iu

function closesOrReports(text: string): boolean {
  if (!text.trim() || /[?？❓]/u.test(text)) {
    return false
  }
  return (
    hqDmCloses(text) ||
    text
      .split(/[.!…,;\n]+/u)
      .map((part) => part.trim())
      .every((part) => !part || DONE.test(part) || hqDmCloses(part))
  )
}

const YES_NO =
  /^(?:да|нет|ага|угу|ок|окей|хорошо|yes|yep|no|ok|okay|sure)(?:[\s,.!]+(?:запускай|выкатывай|делай|давай|go ahead))?[\s.!)…]*$/iu

/** A reply that starts with a yes or a no, after a line of ours that did not just report a thing done. */
export function hqDmAnswersOpenLine(reply: string, ours: readonly string[]): boolean {
  const first = /^\p{L}+/u.exec(reply.trim())?.[0] ?? ''
  return YES_NO.test(first) && ours.some((line) => !closesOrReports(line))
}

// «Thanks, write if you need anything» answers nothing; «thanks, обращайся» may be a yes.
// A smile made of brackets says nothing either; «+» and «?» do.
const courtesy = (text: string): boolean =>
  /^[\s().!…]+$/u.test(text) ||
  hqDmOnlyThanks(text) ||
  (/(?:^|[^\p{L}])(?:если|if)(?=\s)/iu.test(text) && hqDmOnlyThanks(hqDmWithoutOffer(text)))

/** Whether closing words may still answer the owner. They may not only when his last line before them
 *  closes the talk or reports a thing done, and every other line of his got a plain yes or no.
 *  Bare thanks never answer; without a transcript the words decide alone. */
export function hqDmStillOpen(
  burst: readonly HqDmBurstDraft[],
  talk: readonly HqDmTalkLine[] | undefined,
  asked: () => ReadonlySet<string>
): boolean {
  const words = burst.filter((line) => !courtesy(line.text))
  if (!talk || !words.length) {
    return false
  }
  const waiting = asked()
  const { channel } = burst[0]
  const lines = talk.toSorted((a, b) => a.at - b.at)
  const settles = (line: HqDmTalkLine): boolean =>
    !waiting.has(`${channel}|${line.ts}`) && closesOrReports(line.text)

  return words.some(({ at, threadTs }) => {
    const root = threadTs ?? null
    const before = lines.filter((line) => line.at < at)
    const own = before.filter((line) => line.mine)
    const last = own.at(-1)
    if (!last || !settles(last) || !own.some((line) => line.root === root || line.ts === root)) {
      return true
    }
    // One «yes» answers one line: the nearest of his before it in that place.
    const answered = new Set(
      before
        .filter((line) => !line.mine && YES_NO.test(line.text.trim()))
        .map((yes) =>
          own.findLast(
            (line) => line.at < yes.at && (line.root === yes.root || line.ts === yes.root)
          )
        )
    )
    return own.some(
      (line) => !settles(line) && (waiting.has(`${channel}|${line.ts}`) || !answered.has(line))
    )
  })
}
