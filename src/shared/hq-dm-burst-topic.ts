import { HQ_DM_QUIET_MS, HQ_DM_WAIT_MAX_MS } from './hq-dm-burst-parts'
import { hqRouterRefs } from './hq-router-refs'
import { hqRouterTopicWords } from './hq-router-topic-match'

const QUESTION =
  /(?:^|[\n.!]\s*)(?:(?:а|и|но|and|but)\s+)?(?:когда|почему|зачем|куда|откуда|отчего|где|кто|что|сколько|как|како[еймя]|можно ли|можешь|можете|what|who|why|where|when|how|can you|could you)(?:\s+\S|$)/iu
const INDIRECT_QUESTION =
  /(?:^|[\s,])(?:(?:или|либо)\s+нет|or\s+not)(?=\s*$|[.!…\n])|(?:^|\s)(?:понять|уточнить|выяснить|узнать)\s*[,—:]?\s+(?:когда|почему|как|где|кто|что|\p{L}+\s+ли)(?=\s|$)|\b(?:know|check|confirm)\s+(?:if|whether)\b/iu
const REQUEST =
  /(?:^|[\n.!?,]\s*)(?:(?:и|а|ещ[её]|пожалуйста|please|also|and)\s+)*(?:проверь|сделай|посмотри|отправь|выдай|пришли|дай|открой|обнови|поправь|нужно|надо|подскажи|скинь|check|send|review|cancel|update|fix|grant|share)\s+\S/iu
const SEPARATE =
  /^(?:(?:и|а)\s+)?(?:кстати|отдельно|другая тема|по другой|ещ[её] (?:один )?вопрос|другой вопрос|новый вопрос|смена темы|by the way|separately|another question|different topic|unrelated)(?:[.,:!?]|\s|$)/iu
const DETAIL =
  /^(?:вот|там|это|то есть|например|уточнение|дополнение|точнее|вдогонку|вдобавок|к нему|к ней|к этому|в приложении|here|specifically|for example|attachment|one more detail)(?:[.,:!?]|\s|$)/iu

export function hqDmQuestion(text: string): boolean {
  const plain = text.replace(/https?:\/\/\S+/gi, ' ').trim()
  return /[?？]/u.test(plain) || QUESTION.test(plain) || INDIRECT_QUESTION.test(plain)
}

export function hqDmNegativeStatus(text: string): boolean {
  return /(?:^|[^\p{L}])(?:нет|нету|не\s+\p{L}+(?=\s*$|[.,!…\n])|не\s+(?:могу|можем|получается|удалось|работает|готов[ыао]?|доступ(?:ен|н[аоы]))|no|not|failed|missing)(?=$|[^\p{L}])/iu.test(
    text
  )
}

/** Even an ambiguous negation is insufficient evidence for an automatic handoff. */
export function hqDmUncertain(text: string): boolean {
  const plain = text.replace(/https?:\/\/\S+/gi, ' ')
  return hqDmQuestion(plain) || hqDmNegativeStatus(plain) || /(?:^|[^\p{L}])не\s/iu.test(plain)
}

/** The person says a new subject starts here. */
export function hqDmSeparate(text: string): boolean {
  return SEPARATE.test(text.trim())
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
export function hqDmTopicBreak(
  before: string,
  next: string,
  pending?: { previous: string; gapMs: number; thread: boolean; source: boolean }
): boolean {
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
  const priorAsk = hqDmQuestion(before) || REQUEST.test(before)
  const nextAsk = hqDmQuestion(next) || REQUEST.test(next)
  if (priorAsk && nextAsk) {
    // An opening word may reach the quiet deadline before the rest of the question.
    if (QUESTION.test(before) && !/[?？]/u.test(before) && !hqRouterTopicWords(before).size) {
      return QUESTION.test(next) || REQUEST.test(next) || INDIRECT_QUESTION.test(next)
    }
    return true
  }
  if (DETAIL.test(next.trim())) {
    return false
  }
  // After a pause, sharing words with an earlier explanation need not answer the last question.
  if (
    pending &&
    pending.gapMs > HQ_DM_WAIT_MAX_MS &&
    hqDmQuestion(pending.previous) &&
    !hqDmSharesTopic(pending.previous, next) &&
    hqRouterTopicWords(next).size >= 2
  ) {
    return true
  }
  if (hqDmSharesTopic(before, next)) {
    return false
  }
  const left = hqRouterTopicWords(before).size
  const right = hqRouterTopicWords(next).size
  // These exceptions are for display only. They cannot authorize a continuation or a waiting reply.
  if (
    pending &&
    !priorAsk &&
    pending.gapMs <= HQ_DM_QUIET_MS &&
    !/https?:\/\//iu.test(next) &&
    !references(next).some((group) => group.length)
  ) {
    const words = next.match(/[\p{L}\p{N}]+/gu) ?? []
    if (pending.thread && !nextAsk && !hqDmUncertain(next) && left >= 4 && words.length <= 4) {
      return false
    }
    if (pending.source && INDIRECT_QUESTION.test(next) && !/[?？]/u.test(next)) {
      return false
    }
  }
  return (left >= 2 && right >= 2) || (left >= 2 && right >= 1 && nextAsk)
}

/** A short unspecific line can join a pending card. Sending it on needs positive evidence. */
export function hqDmContinuation(before: string, next: string): boolean {
  if (hqDmUncertain(next) || REQUEST.test(next) || hqDmTopicBreak(before, next)) {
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
