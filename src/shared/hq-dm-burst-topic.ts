import { hqRouterRefs } from './hq-router-refs'
import { hqRouterTopicWords } from './hq-router-topic-match'

const QUESTION =
  /(?:^|[\n.!]\s*)(?:(?:а|и|но|and|but)\s+)?(?:когда|почему|зачем|куда|откуда|отчего|где|кто|что|сколько|как|како[еймя]|можно ли|можешь|можете|what|who|why|where|when|how|can you|could you)\s+\S/iu
const REQUEST =
  /(?:^|[\n.!?,]\s*)(?:(?:и|а|ещ[её]|пожалуйста|please|also|and)\s+)*(?:проверь|сделай|посмотри|отправь|выдай|пришли|дай|открой|обнови|поправь|нужно|надо|подскажи|скинь|check|send|review|cancel|update|fix|grant|share)\s+\S/iu
const SEPARATE =
  /^(?:(?:и|а)\s+)?(?:кстати|отдельно|другая тема|по другой|ещ[её] (?:один )?вопрос|другой вопрос|новый вопрос|смена темы|by the way|separately|another question|different topic|unrelated)(?:[.,:!?]|\s|$)/iu
const DETAIL =
  /^(?:вот|там|это|то есть|например|уточнение|дополнение|точнее|вдогонку|вдобавок|к нему|к ней|к этому|в приложении|here|specifically|for example|attachment|one more detail)(?:[.,:!?]|\s|$)/iu

export function hqDmQuestion(text: string): boolean {
  const plain = text.replace(/https?:\/\/\S+/gi, ' ').trim()
  return /[?？]/u.test(plain) || QUESTION.test(plain)
}

export function hqDmRequest(text: string): boolean {
  return REQUEST.test(text)
}

function references(text: string): string[][] {
  const { tasks, mrs, branches } = hqRouterRefs(text)
  tasks.push(...Array.from(text.matchAll(/\bDEV-\d\b/gi), (hit) => hit[0].toUpperCase()))
  const recipients = Array.from(text.matchAll(/<@([a-z0-9]+)(?:\|[^>]*)?>/gi), (hit) => hit[1])
  const clickup = Array.from(
    text.matchAll(/clickup\.com\/t\/(?:\d+\/)?([a-z0-9-]+)/gi),
    (hit) => hit[1]
  )
  return [tasks, mrs, branches, recipients, clickup]
}

export function hqDmRefConflict(before: string, next: string): boolean {
  const ids = references(before)
  return references(next).some(
    (group, i) => ids[i].length > 0 && group.some((id) => !ids[i].includes(id))
  )
}

export function hqDmSharesTopic(before: string, next: string): boolean {
  const words = hqRouterTopicWords(before)
  return [...hqRouterTopicWords(next)].some((word) => words.has(word))
}

/** Two independent asks stay separate even if both concern the same ticket. */
export function hqDmTopicBreak(before: string, next: string): boolean {
  if (hqDmRefConflict(before, next) || SEPARATE.test(next.trim())) {
    return true
  }
  const lines = before.split('\n')
  if (
    !/[?？]/u.test(before) &&
    lines.every((line) => !/\s/.test(line.trim())) &&
    !/\s/.test(next.trim())
  ) {
    return false
  }
  const priorAsk = lines.some((line) => hqDmQuestion(line) || REQUEST.test(line))
  const nextAsk = hqDmQuestion(next) || REQUEST.test(next)
  if (priorAsk && nextAsk) {
    return true
  }
  if (DETAIL.test(next.trim()) || hqDmSharesTopic(before, next)) {
    return false
  }
  const left = hqRouterTopicWords(before).size
  const right = hqRouterTopicWords(next).size
  return (left >= 2 && right >= 2) || (left >= 2 && right >= 1 && nextAsk)
}

/** A short unspecific line can join a pending card. Sending it on needs positive evidence. */
export function hqDmContinuation(before: string, next: string): boolean {
  if (hqDmQuestion(next) || REQUEST.test(next) || hqDmTopicBreak(before, next)) {
    return false
  }
  const previous = references(before)
  const later = references(next)
  if (later.some((group, i) => group.some((id) => !previous[i].includes(id)))) {
    return false
  }
  return (
    later[0].length > 0 ||
    hqDmSharesTopic(before, next) ||
    /^(?:вот (?:файл|лог|ссылка|скрин)|дополнение|уточнение|вдогонку|в приложении|here (?:it is|is the file)|one more detail)(?:\s|[.,:]|$)/iu.test(
      next.trim()
    )
  )
}
