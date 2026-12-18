import {
  hqDmNegativeStatus,
  hqDmQuestion,
  hqDmRefConflict,
  hqDmSharesTopic,
  hqDmTopicBreak,
  hqDmUncertain
} from './hq-dm-burst-topic'
import { HQ_INTAKE_TEXT_MAX, hqIntakeKey } from './hq-slack-intake'
import {
  hqDmParts,
  hqDmThreadKey,
  hqIsDirectDm,
  hqJoinDm,
  type HqDmBurstDraft,
  type HqDmOwnerReply
} from './hq-dm-burst-parts'

export {
  hqDmThreadKey,
  hqDmReadyAt,
  hqIsDirectDm,
  hqDmParts,
  hqJoinDm,
  type HqDmBurstDraft,
  type HqDmOwnerReply
} from './hq-dm-burst-parts'

/** Messages of one author in one DM this close together (ms, between consecutive ones) are one burst. */
export const HQ_DM_BURST_GAP_MS = 180000

const NOISE_WORDS = new Set([
  'ок',
  'ok',
  'okay',
  'окей',
  'спасибо',
  'спасибочки',
  'спс',
  'благодарю',
  'thanks',
  'thank',
  'you',
  'thx',
  'да',
  'ага',
  'угу',
  'понял',
  'поняла',
  'понятно',
  'ясно',
  'привет',
  'здравствуйте',
  'hi',
  'hello',
  'хорошо',
  'ладно',
  'супер',
  'отлично',
  'класс',
  'круто',
  'вроде',
  'ну',
  'почитал',
  'почитала',
  'большое',
  'огромное'
])
const NOISE_MAX_WORDS = 4
const SOFT_MAX_WORDS = 10

// Extra ack/praise words; with the filler below a short message made only of these is small talk.
const ACK_WORDS = new Set([
  'лучше',
  'отличный',
  'отлично',
  'прекрасно',
  'замечательно',
  'здорово',
  'шикарно',
  'great',
  'good',
  'nice',
  'perfect',
  'awesome',
  'cool',
  'sure',
  'fine',
  'благодарна',
  'благодарен',
  'выручил',
  'выручила',
  'помог',
  'помогла'
])
const FILLER_WORDS = new Set(
  (
    'sounds looks work job that this is it the so really too you now all very much works for help ' +
    'все всё теперь уже очень тебе вам за помощь быстро и я тоже так'
  ).split(' ')
)
// A message that starts like this is an acknowledgement; the rest may be free talk if it asks nothing.
const SOFT_START =
  /^(?:(?:да|ну|ага)\s+)?(?:(?:все|всё)\s+)?(?:хорошо|отлично|ладно|понятно|ясно|супер|ок|окей|ok|okay|good|great|fine)(?=\s|$)/
const REQUEST_CUE =
  /(?:^|\s)(?:давай\S*|пожалуйста|плиз|можешь\S*|можно|нужн\S*|надо|сделай\S*|проверь\S*|посмотри\S*|поправь\S*|напиши\S*|скинь\S*|пришли\S*|завтра|сегодня|позже|потом|когда|но|а|если|будем|будет|буду|please|can|could|need|let)(?=\s|$)|(?:йте|ите|ьте|мся|мся)(?=\s|$)/

// Codex 18.12: an imperative after the acknowledgement («хорошо, вышли договор») is a request.
const ACTION_CUE =
  /(?:^|\s)(?:вышли|пришли|перешли|отправь|кинь|скинь|дай|глянь|добавь|обнови|поставь|запусти|открой|закрой|удали|верни|подскажи|скажи|ответь|почини|исправь|залей|выложи|расскажи|покажи|напомни|найди|поменяй|убери|оформи|согласуй|подготовь|зайди|прошу)\S*(?=\s|$)/

/** True for a message that asks for nothing: a greeting, thanks, praise, «ok», a lone «?», only emoji. */
export function hqIsDmNoise(text: string): boolean {
  const plain = text.toLowerCase().replace(/:[a-z0-9_+-]+:/g, ' ')
  const words = plain
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean)
  if (words.length <= NOISE_MAX_WORDS && words.every((word) => NOISE_WORDS.has(word))) {
    return true
  }
  // Small talk: no question, link, file or number, and short.
  if (
    /[?？]|https?:|www\.|\d|`|@|#/.test(plain) ||
    hqDmNegativeStatus(plain) ||
    hqDmQuestion(plain)
  ) {
    return false
  }
  // Drop a leading address like «Анна,» (only when written with a comma/dash after it).
  const body = text
    .replace(/^\s*[\p{Lu}][\p{L}-]*\s*[,—–-]\s+/u, '')
    .toLowerCase()
    .replace(/:[a-z0-9_+-]+:/g, ' ')
  const sentence = body
    .replace(/[^\p{L}\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean)
  if (sentence.length === 0 || sentence.length > SOFT_MAX_WORDS) {
    return false
  }
  const known = (word: string): boolean =>
    NOISE_WORDS.has(word) || ACK_WORDS.has(word) || FILLER_WORDS.has(word)
  const hasAck = sentence.some((word) => NOISE_WORDS.has(word) || ACK_WORDS.has(word))
  if (hasAck && sentence.every(known)) {
    return true
  }
  const flat = sentence.join(' ')
  // Why only Russian free talk (Codex 18.12): an English word we do not know after «ok» may be a verb
  // («ok send me the file») — the whole text must be small talk.
  const freeEnglish = sentence.some((word) => /^[a-z]+$/.test(word) && !known(word))
  return SOFT_START.test(flat) && !freeEnglish && !REQUEST_CUE.test(flat) && !ACTION_CUE.test(flat)
}

function addresses(reply: HqDmOwnerReply, burst: HqDmBurstDraft[]): boolean {
  if (
    reply.at <= (burst.at(-1)?.at ?? 0) ||
    !reply.text ||
    hqIsDmNoise(reply.text) ||
    hqDmQuestion(reply.text)
  ) {
    return false
  }
  const said = burst.map((line) => line.text).join('\n')
  if (hqDmRefConflict(said, reply.text)) {
    return false
  }
  const linked = burst.some(({ ts }) =>
    reply.text?.includes(`/archives/${burst[0].channel}/p${ts.replace('.', '')}`)
  )
  if (linked || burst.some((line) => line.ts === reply.root)) {
    return true
  }
  return !!reply.root && reply.root === burst[0].threadTs && hqDmSharesTopic(said, reply.text)
}

function subject(line: HqDmBurstDraft): string {
  return [line.text, ...line.links].join('\n')
}

/** A short remark can share the display card without sharing its permission to send. */
export function hqDmNeedsReview(card: HqDmBurstDraft, internalReview = false): boolean {
  if (!internalReview && hqDmUncertain(card.text)) {
    return true
  }
  if (!card.dmParts || !card.threadTs) {
    return false
  }
  const prior: string[] = []
  for (const part of hqDmParts(card)) {
    if (hqIsDmNoise(part.text)) {
      continue
    }
    const next = subject(part)
    if (prior.length && hqDmTopicBreak(prior.join('\n'), next)) {
      return true
    }
    prior.push(next)
  }
  return false
}

function sameThought(
  burst: HqDmBurstDraft[],
  next: HqDmBurstDraft,
  owner: HqDmOwnerReply[]
): boolean {
  const prev = burst.at(-1)
  if (!prev || next.at - (prev.lastAt ?? prev.at) > HQ_DM_BURST_GAP_MS) {
    return false
  }
  if (
    owner.some(
      ({ root, at }) =>
        at > prev.at &&
        at < next.at &&
        (root === prev.threadTs || burst.some((line) => line.ts === root))
    )
  ) {
    return false
  }
  const text = burst.map((line) => line.text).join('\n')
  if (text.length + next.text.length + 1 > HQ_INTAKE_TEXT_MAX) {
    return false
  }
  const prior = burst.filter((line) => !hqIsDmNoise(line.text))
  return (
    !prior.length ||
    hqIsDmNoise(next.text) ||
    !hqDmTopicBreak(prior.map(subject).join('\n'), subject(next), {
      previous: prev.text,
      gapMs: next.at - (prev.lastAt ?? prev.at),
      thread: !!prev.threadTs && !next.files.length && !ACTION_CUE.test(next.text.toLowerCase()),
      source: prior.some((line) => line.links.length > 0 || line.files.length > 0)
    })
  )
}

/** A mark stands alone. Sent members never reappear as independent requests. */
export function hqFoldDmBursts<T extends HqDmBurstDraft>(
  drafts: readonly T[],
  keep: ReadonlySet<string> = new Set(),
  closed: { heads: ReadonlySet<string>; members: ReadonlySet<string> } = {
    heads: new Set(),
    members: new Set()
  }
): {
  drafts: T[]
  dropped: { burst: T[]; reason: 'noise' | 'owner_after' }[]
} {
  const out: T[] = []
  const dropped: { burst: T[]; reason: 'noise' | 'owner_after' }[] = []
  const lanes = new Map<string, T[]>()
  const replies = new Map<string, Set<HqDmOwnerReply>>()
  for (const draft of drafts) {
    const key = hqIntakeKey(draft)
    if (hqIsDirectDm(draft) && draft.ownerReplies?.length) {
      const seen = replies.get(draft.channel) ?? new Set()
      for (const reply of draft.ownerReplies) {
        seen.add(reply)
      }
      replies.set(draft.channel, seen)
    }
    if (closed.members.has(key) && !keep.has(key)) {
      continue
    }
    if (!hqIsDirectDm(draft) || keep.has(key) || closed.heads.has(key)) {
      out.push(draft.ownerReplies ? hqJoinDm([draft]) : draft)
      continue
    }
    const lane = `${hqDmThreadKey(draft.channel, draft.threadTs)}|${draft.authorSlackId ?? draft.author}`
    const messages = lanes.get(lane) ?? []
    messages.push(draft)
    lanes.set(lane, messages)
  }
  const byChannel = new Map<string, T[][]>()
  for (const lane of lanes.values()) {
    const owner = [...(replies.get(lane[0].channel) ?? [])]
    const bursts: T[][] = []
    for (const draft of lane.sort((a, b) => a.at - b.at || a.ts.localeCompare(b.ts))) {
      const burst = bursts.at(-1)
      if (burst && sameThought(burst, draft, owner)) {
        burst.push(draft)
      } else {
        bursts.push([draft])
      }
    }
    const saved = byChannel.get(lane[0].channel) ?? []
    saved.push(...bursts)
    byChannel.set(lane[0].channel, saved)
  }
  // An answer in a thread can also name a top-level card. Ambiguous evidence closes neither.
  for (const [channel, bursts] of byChannel) {
    const owner = replies.get(channel) ?? []
    const answered = new Set<T[]>()
    for (const reply of owner) {
      const matches = bursts.filter((burst) => addresses(reply, burst))
      if (matches.length === 1) {
        answered.add(matches[0])
      }
    }
    for (const burst of bursts) {
      const onlyNoise = burst.every(
        (draft) => !draft.files.length && !draft.links.length && hqIsDmNoise(draft.text)
      )
      if (answered.has(burst) || onlyNoise) {
        dropped.push({ burst, reason: answered.has(burst) ? 'owner_after' : 'noise' })
      } else {
        out.push(hqJoinDm(burst))
      }
    }
  }
  return { drafts: out, dropped }
}
