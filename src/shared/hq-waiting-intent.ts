import type { PulseWaiting } from './pulse-types'
import { hqDmQuestion, hqDmRequest, hqDmRefConflict, hqDmTopicBreak } from './hq-dm-burst-topic'
import { hqLoopAsk, HQ_LOOP_QUOTED_LINE } from './hq-open-loop-text'
import { hqIsDmNoise } from './hq-dm-noise'
import { hqRouterTopicWords } from './hq-router-topic-match'
import { parseSlackMessageRef } from './hq-waiting-replies'
import { parseClickUpWaitingRef } from './hq-clickup-waiting-source'

export function hqAskedAt(waiting: PulseWaiting): number {
  return waiting.sentAt ?? waiting.createdAt
}

export type HqReplyCandidate = {
  waiting: PulseWaiting
  asked?: string | null
  recipient: string | null
  addressed?: boolean
  place: 'thread' | 'conversation' | 'elsewhere'
}

export type HqReplyIntent =
  | { kind: 'answer' | 'mixed'; waiting: PulseWaiting }
  | { kind: 'question' }
  | { kind: 'ambiguous'; choices: PulseWaiting[]; why: string }

const QUESTION_START =
  /^(?:(?:и|а|and|but)\s+)?(?:когда|почему|зачем|куда|где|кто|что|сколько|как|можешь|можете|пришли|скинь|дай|открой|выдай|проверь|сделай|отправь|подскажи|уточни|what|why|where|when|who|how|please|send|check|share|review|give|grant|cancel|update)(?=\s|[,.?!]|$)/iu
const ANSWER =
  /(?:^|[\s,])(?:да|нет|ага|угу|ок|соглас(?:ен|на)|готов[оаы]?|сдела(?:л[аи]?|но)|выдал[аи]?|отправил[аи]?|закончил[аи]?|буду|завтра|yes|no|ok|okay|done|ready|agreed|sent|granted|fixed|confirmed|tomorrow)(?=\s|$|[,.!])/iu
const ORDINAL =
  /(?:^|\s)(?:(?:перв|втор|трет|друг)\p{L}*\s+вопрос|вопрос\p{L}*\s*№?\s*\d+|(?:first|second|third|other)\s+question|question\s*#?\s*\d+)/iu
const GENERIC = new Set(
  'вопро ответ готов второ перво сообщ прове выдал сдела задач обнов сутки отпра треде попра уточн done ready quest answe pleas sent share grant fixed corre updat'.split(
    ' '
  )
)

function ownText(text: string): string {
  return text
    .split('\n')
    .filter((line) => !HQ_LOOP_QUOTED_LINE.test(line))
    .join('\n')
    .replace(
      /«[^»\n]+»|“[^”\n]+”|"[^"\n]*"|<@[^>]+>|\[@[^\]]+\]\(#user_mention#\d+\)|(?:^|\s)@\S+/gu,
      ' '
    )
    .replace(/^[\s,.:!]+/u, '')
    .trim()
}

function asks(text: string): boolean {
  return (
    hqDmQuestion(text) ||
    hqDmRequest(text) ||
    hqLoopAsk(text) === 'own' ||
    QUESTION_START.test(text)
  )
}

/** Only a statement in the same message can turn a question into a mixed reply. */
export function hqReplySpeech(text: string): 'question' | 'mixed' | 'answer' | null {
  const own = ownText(text)
  if (asks(own)) {
    const statement = answerClause(own)
    return statement !== own &&
      !asks(statement) &&
      ANSWER.test(statement) &&
      !/^(?:ok|okay|ок)$/iu.test(statement)
      ? 'mixed'
      : 'question'
  }
  const thanks = /^(?:спасибо|благодарю|thanks|thank you)(?:[,.!]|$|\s+(?:за|for)\s)/iu.test(own)
  return !own || ((thanks || hqIsDmNoise(own)) && !ANSWER.test(own)) ? null : 'answer'
}

function answerClause(text: string): string {
  return text.split(/(?:[.!]\s+|,\s+|\s+[—–]\s+|\n)/u)[0] ?? text
}

function topics(text: string): Set<string> {
  const words = hqRouterTopicWords(ownText(text).replace(/\b[A-Z][A-Z0-9]+-\d+\b/gi, ' '))
  for (const word of ownText(text)
    .toLowerCase()
    .match(/\b(?:out|api|pdf|csv|sop|sql)\b/g) ?? []) {
    words.add(word)
  }
  for (const word of words) {
    if (GENERIC.has(word)) {
      words.delete(word)
    }
  }
  return words
}

function matchesLink(link: string, waiting: PulseWaiting): boolean {
  const ref = waiting.questionLink ?? (waiting.sourceRef || waiting.source)
  const slack = parseSlackMessageRef(link)
  if (slack) {
    const source = parseSlackMessageRef(ref)
    return slack.channel === source?.channel && Number(slack.ts) === Number(source.ts)
  }
  const named = parseClickUpWaitingRef(link)
  const source = parseClickUpWaitingRef(ref)
  if (
    !named ||
    !source ||
    (named.workspaceId && source.workspaceId && named.workspaceId !== source.workspaceId)
  ) {
    return false
  }
  return 'channelId' in named
    ? 'channelId' in source &&
        named.channelId === source.channelId &&
        !!named.messageId &&
        named.messageId === source.messageId
    : 'taskRef' in source &&
        !!named.commentId &&
        named.commentId === source.commentId &&
        named.taskRef === source.taskRef
}

const ticket = (text: string): string[] => text.toUpperCase().match(/\b[A-Z][A-Z0-9]+-\d+\b/g) ?? []

function evidence(text: string, candidate: HqReplyCandidate) {
  const { asked, waiting } = candidate
  const question = [asked, waiting.title, waiting.detail].filter(Boolean).join(' ')
  const source = candidate.waiting.sourceRef || candidate.waiting.source
  const refs = ticket(`${question} ${source}`)
  const tasks = ticket(text)
  const links = text.match(/https:\/\/[^\s|<>]+/gu) ?? []
  const linked = links.some((link) => matchesLink(link, candidate.waiting))
  const quotes = [
    ...text
      .split('\n')
      .filter((line) => HQ_LOOP_QUOTED_LINE.test(line))
      .map((line) => line.replace(HQ_LOOP_QUOTED_LINE, '')),
    ...Array.from(text.matchAll(/[«“"]([^»”"\n]+)[»”"]/gu), (match) => match[1])
  ]
  const quoted = quotes.some(
    (quote) =>
      quote.trim().length >= 5 && question.toLowerCase().includes(quote.trim().toLowerCase())
  )
  const words = topics(question)
  const common = [...topics(text)].filter((word) => words.has(word))
  const conflict =
    tasks.some((id) => !refs.includes(id)) ||
    hqDmRefConflict(question.replace(/<@[^>]+>/g, ''), text.replace(/<@[^>]+>/g, ''))
  const matched = tasks.some((id) => refs.includes(id))
  return { candidate, linked: linked || quoted, matched, common, conflict }
}

/** An alternative source may veto a guess. It never acquires a claim on a message it did not read. */
export function hqReplyCandidates(
  local: HqReplyCandidate[],
  others: readonly HqReplyCandidate[],
  at: number
): HqReplyCandidate[] {
  const peers = others.filter(
    ({ waiting: other, recipient }) =>
      other.direction === 'on-them' &&
      other.status === 'open' &&
      hqAskedAt(other) < at &&
      !local.some(({ waiting }) => waiting.id === other.id) &&
      local.some(({ waiting, recipient: own }) => {
        const samePerson =
          (recipient && recipient === own) ||
          (waiting.personId && other.personId === waiting.personId)
        const sameWork =
          (waiting.agentSessionId && other.agentSessionId === waiting.agentSessionId) ||
          (waiting.project && other.project === waiting.project)
        const slack = parseSlackMessageRef(waiting.sourceRef || waiting.source)
        const sameSlack =
          slack && slack.channel === parseSlackMessageRef(other.sourceRef || other.source)?.channel
        return !!((samePerson || (!own && !recipient && sameSlack)) && (sameWork || sameSlack))
      })
  )
  return [...local, ...peers]
}

export function hqReplyIntent(
  text: string,
  author: string | null,
  candidates: readonly HqReplyCandidate[]
): HqReplyIntent | null {
  const kind = hqReplySpeech(text)
  if (!kind || kind === 'question') {
    return kind ? { kind } : null
  }
  const statement = kind === 'mixed' ? answerClause(text) : text
  const assessment = candidates.map((item) => evidence(statement, item))
  const local = assessment.filter(({ candidate }) => candidate.place !== 'elsewhere')
  const compatible = local.filter(
    ({ candidate }) =>
      author &&
      (candidate.recipient
        ? author === candidate.recipient
        : !candidate.waiting.personId && candidate.place === 'thread')
  )
  const own = compatible.filter(({ candidate }) => candidate.place === 'thread')
  const byLink = assessment.filter((item) => item.linked)
  const byText = assessment.filter((item) => item.common.length)
  const byTask = assessment.filter((item) => item.matched)
  const hits = byLink.length ? byLink : byText.length ? byText : byTask
  const review = (why: string): HqReplyIntent => ({
    kind: 'ambiguous',
    why,
    choices: [...new Set([...hits, ...local].map(({ candidate }) => candidate.waiting))]
  })
  if (
    !byLink.length &&
    statement.match(/https:\/\/[^\s|<>]+/gu)?.some((link) => {
      const ref = parseClickUpWaitingRef(link)
      return !!parseSlackMessageRef(link) || ref?.kind === 'message' || ref?.kind === 'comment'
    })
  ) {
    return review('Check the referenced conversation.')
  }
  if (!compatible.length) {
    return review('Check who answered this question.')
  }
  const place = own.length ? own : compatible
  const unique = hits.length === 1 ? hits[0] : null
  if (unique && !place.includes(unique)) {
    return review('The subject and the original conversation point to different questions.')
  }
  if (byLink.length && byText.length && !byText.some((item) => byLink.includes(item))) {
    return review('The quoted question and the message disagree.')
  }
  if (ORDINAL.test(statement) && !unique?.common.length && !unique?.linked) {
    return review('Confirm which question the number refers to.')
  }
  const continuation = /^(?:and|also|дополнение|точнее|уточнение|и ещё|поправка)(?:\s|[,:])/iu.test(
    ownText(text)
  )
    ? place.filter(
        ({ candidate: { waiting } }) => waiting.replyTs && waiting.replyAuthorId === author
      )
    : []
  const chosen =
    unique ?? (place.length === 1 ? place[0] : continuation.length === 1 ? continuation[0] : null)
  if (!chosen || chosen.conflict || (hits.length && !hits.includes(chosen))) {
    return review('Confirm which question this answers.')
  }
  const unrecognized = topics(statement).size
  if (
    !hits.length &&
    !own.length &&
    !chosen.candidate.addressed &&
    !continuation.length &&
    unrecognized > 0 &&
    (unrecognized > 1 || ANSWER.test(ownText(statement)))
  ) {
    return review('Check whether this message answers the question.')
  }
  return { kind, waiting: chosen.candidate.waiting }
}

/** The words themselves name the question: its link, a quote of it or its ticket. */
export const hqReplyNames = (text: string, candidates: readonly HqReplyCandidate[]): boolean =>
  candidates.map((item) => evidence(text, item)).some(({ linked, matched }) => linked || matched)

export type HqReplyPart = {
  text: string
  at: number
  place: string
  author: string | null
  candidates: HqReplyCandidate[]
}

function separates(before: string, next: string, candidates: readonly HqReplyCandidate[]): boolean {
  if (/^[?？]+$/u.test(next.trim())) {
    return false
  }
  const left = ownText(before)
  const right = ownText(next)
  if (asks(left) || asks(right)) {
    if (
      !/[?？]/u.test(left) &&
      !/\s/u.test(right) &&
      (QUESTION_START.test(left) || (!ANSWER.test(left) && !/\s/u.test(left)))
    ) {
      return false
    }
    return true
  }
  if (!hqReplySpeech(before) || !hqReplySpeech(next) || hqDmTopicBreak(before, next)) {
    return true
  }
  const prior = candidates.filter((item) => evidence(before, item).common.length)
  return (
    prior.length > 0 &&
    candidates.some((item) => !prior.includes(item) && evidence(next, item).common.length)
  )
}

/** Participants and the set of questions already asked may change inside a single quiet minute. */
export function hqReplyGroups<T extends HqReplyPart>(parts: readonly T[]): T[][] {
  const groups: T[][] = []
  const last = new Map<string, T[]>()
  for (const part of parts.toSorted((a, b) => a.at - b.at)) {
    const group = last.get(part.place)
    const prior = group?.at(-1)
    if (
      !group ||
      !prior ||
      prior.author !== part.author ||
      part.at - prior.at > 60_000 ||
      prior.candidates.length !== part.candidates.length ||
      prior.candidates.some((item, i) => item.waiting.id !== part.candidates[i]?.waiting.id) ||
      separates(group.map((item) => item.text).join('\n'), part.text, part.candidates)
    ) {
      const next = [part]
      groups.push(next)
      last.set(part.place, next)
    } else {
      group.push(part)
    }
  }
  return groups
}
