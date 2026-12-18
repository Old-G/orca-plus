// Custom build (router DM burst, owner 18.12): a person's direct messages said close together are one
// card, and a burst of pure noise or one the owner already answered gets none (18.12: 9 cards for one
// person in a morning). Pure; the intake poll and scripts/hq-router-replay-dm.ts use the same functions.
import { HQ_INTAKE_TEXT_MAX, hqIntakeKey, type HqIntake } from './hq-slack-intake'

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
const FILLER_WORDS = new Set([
  // Codex 18.12 R2: English small talk («ok sounds good», «great work») stays noise.
  'sounds',
  'looks',
  'work',
  'job',
  'that',
  'this',
  'is',
  'it',
  'the',
  'so',
  'really',
  'too',
  'you',
  'все',
  'всё',
  'теперь',
  'уже',
  'очень',
  'тебе',
  'вам',
  'за',
  'помощь',
  'быстро',
  'и',
  'я',
  'тоже',
  'так',
  'now',
  'all',
  'very',
  'so',
  'much',
  'it',
  'is',
  'works',
  'for',
  'the',
  'help'
])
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
  if (/[?？]|https?:|www\.|\d|`|@|#/.test(plain)) {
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

export type HqDmBurstDraft = Pick<
  HqIntake,
  | 'channel'
  | 'ts'
  | 'threadTs'
  | 'authorSlackId'
  | 'author'
  | 'venue'
  | 'text'
  | 'links'
  | 'files'
  | 'at'
  | 'via'
  | 'directRequest'
  | 'more'
  | 'lastAt'
> & {
  /** The owner's own messages seen in this DM, with their thread root (null: top level); not drafts. */
  ownerReplies?: HqDmOwnerReply[]
}

export type HqDmOwnerReply = { at: number; root: string | null }

/** Codex 18.12 (missing-thread-scope): a DM's top level and each of its threads are separate talks. */
export function hqDmThreadKey(channel: string, root: string | null | undefined): string {
  return `${channel}|${root ?? ''}`
}

/** The owner's newest message (ms) in the talk of a DM card: its thread, or for a top-level card the top
 *  level and the threads of its own messages. */
export function hqDmOwnerLatest(
  ownerLatest: ReadonlyMap<string, number>,
  card: { channel: string; ts: string; threadTs?: string | null; more?: string[] }
): number {
  const roots = card.threadTs ? [card.threadTs] : [null, card.ts, ...(card.more ?? [])]
  return Math.max(
    0,
    ...roots.map((root) => ownerLatest.get(hqDmThreadKey(card.channel, root)) ?? 0)
  )
}

function isDm(draft: HqDmBurstDraft): boolean {
  // Why (Codex R1): a G-id may be a private channel, not a group DM — only a one-to-one DM folds.
  return draft.directRequest === true && draft.venue === 'dm'
}

function joined<T extends HqDmBurstDraft>(burst: T[]): T {
  const { ownerReplies: _owner, ...head } = burst[0]
  if (burst.length === 1) {
    return head as unknown as T
  }
  return {
    ...head,
    text: burst
      .map((draft) => draft.text)
      .join('\n')
      .slice(0, HQ_INTAKE_TEXT_MAX),
    links: [...new Set(burst.flatMap((draft) => draft.links))],
    files: [...new Set(burst.flatMap((draft) => draft.files))],
    more: [...new Set([...(head.more ?? []), ...burst.slice(1).map((draft) => draft.ts)])],
    lastAt: Math.max(...burst.map((draft) => draft.at))
  } as unknown as T
}

/**
 * Folds direct-message drafts into one draft per burst (first message's ts is the anchor, the rest are in
 * `more`). A burst of only noise, or one the owner wrote after, is left out. Other drafts pass through.
 * `keep`: keys of drafts that stand alone (a 👾-marked message has its own card).
 * `closed`: intake keys of bursts already sent or handled — their head stands alone (as before), the rest
 * of their messages are left out, so a message that comes after is a burst of its own, not folded under
 * a key the intake no longer looks at (Codex R1).
 * `ownerLatest`: per DM talk (hqDmThreadKey), the owner's newest message (ms), for cards raised before it.
 * Why the owner split: his reply in the middle of a burst ends it; what the person says after is new.
 */
export function hqFoldDmBursts<T extends HqDmBurstDraft>(
  drafts: readonly T[],
  keep: ReadonlySet<string> = new Set(),
  closed: { heads: ReadonlySet<string>; members: ReadonlySet<string> } = {
    heads: new Set(),
    members: new Set()
  }
): {
  drafts: T[]
  ownerLatest: Map<string, number>
  /** Bursts left without a card, with why (the replay prints them). */
  dropped: { burst: T[]; reason: 'noise' | 'owner_after' }[]
} {
  const out: T[] = []
  const dropped: { burst: T[]; reason: 'noise' | 'owner_after' }[] = []
  const ownerLatest = new Map<string, number>()
  const lanes = new Map<string, T[]>()
  for (const draft of drafts) {
    const key = hqIntakeKey(draft)
    // Why (Codex R1): the owner's reply counts even when it follows a burst already sent.
    if (isDm(draft)) {
      for (const { at, root } of draft.ownerReplies ?? []) {
        const talk = hqDmThreadKey(draft.channel, root)
        ownerLatest.set(talk, Math.max(ownerLatest.get(talk) ?? 0, at))
      }
    }
    // A message folded into a sent or handled burst never comes back as its own card.
    if (closed.members.has(key) && !keep.has(key)) {
      continue
    }
    if (!isDm(draft) || keep.has(key) || closed.heads.has(key)) {
      out.push(draft)
      continue
    }
    // Why the thread (Codex 18.12): two threads of one DM are two requests, never one card.
    const lane = `${hqDmThreadKey(draft.channel, draft.threadTs)}|${draft.authorSlackId ?? draft.author}`
    lanes.set(lane, [...(lanes.get(lane) ?? []), draft])
  }
  for (const lane of lanes.values()) {
    // The owner's messages in this talk: its thread, or the top level and the threads of its messages.
    const roots = new Set<string | null>(
      lane[0].threadTs ? [lane[0].threadTs] : [null, ...lane.map((draft) => draft.ts)]
    )
    const owner = [
      ...new Set(
        lane.flatMap((draft) =>
          (draft.ownerReplies ?? [])
            .filter((reply) => roots.has(reply.root))
            .map((reply) => reply.at)
        )
      )
    ]
    const bursts: T[][] = []
    for (const draft of [...lane].sort((a, b) => a.at - b.at)) {
      const burst = bursts.at(-1)
      const prev = burst?.at(-1)
      if (
        burst &&
        prev &&
        draft.at - prev.at <= HQ_DM_BURST_GAP_MS &&
        !owner.some((at) => at > prev.at && at < draft.at)
      ) {
        burst.push(draft)
      } else {
        bursts.push([draft])
      }
    }
    for (const burst of bursts) {
      const last = burst.at(-1)?.at ?? 0
      const answered = owner.some((at) => at > last)
      const onlyNoise = burst.every(
        (draft) => !draft.files.length && !draft.links.length && hqIsDmNoise(draft.text)
      )
      if (answered || onlyNoise) {
        dropped.push({ burst, reason: answered ? 'owner_after' : 'noise' })
      } else {
        out.push(joined(burst))
      }
    }
  }
  return { drafts: out, ownerLatest, dropped }
}
