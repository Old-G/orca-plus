import { hqDmNegativeStatus, hqDmQuestion } from './hq-dm-burst-topic'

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
// A message that starts like this is an acknowledgement; the rest may be a remark on it (SOFT_REMARK).
const SOFT_START =
  /^(?:(?:да|ну|ага)\s+)?(?:(?:все|всё)\s+)?(?:хорошо|отлично|ладно|понятно|ясно|супер|ок|окей|ok|okay|good|great|fine)(?=\s|$)/
// Why only these: after «ок» any other free words may be news («ок, тоже оплатили счёт») or a date.
const SOFT_REMARK =
  /(?:^|\s)(?:тоже не (?:считал|думал)[аи]?(?=\s|$)|(?:хорошо|отлично|супер) что (?:ты |вы )?(?:уточнил|сказал|написал|спросил|предупредил|напомнил|заметил|подсказал)[аи]?(?: мне| это| об этом)?(?: (?:большое )?спасибо(?: большое)?)?$)/
const WHEN_CUE =
  /(?:^|\s)(?:понедельник|вторник|сред[ауые]|четверг|пятниц|суббот|воскресень|недел|месяц|январ|феврал|март|апрел|ма[йя]|июн|июл|август|сентябр|октябр|ноябр|декабр|утр|вечер|обед|час|минут|послезавтра)/
const PROPOSE_CUE = /(?:^|\s)давай\S*(?=\s|$)/
const REQUEST_CUE =
  /(?:^|\s)(?:пожалуйста|плиз|можешь\S*|можно|нужн\S*|надо|сделай\S*|проверь\S*|посмотри\S*|поправь\S*|напиши\S*|скинь\S*|пришли\S*|завтра|сегодня|позже|потом|когда|но|а|если|будем|будет|буду|please|can|could|need|let)(?=\s|$)|(?:йте|ите|ьте|мся|мся)(?=\s|$)/

// Codex 18.12: an imperative after the acknowledgement («хорошо, вышли договор») is a request.
export const ACTION_CUE =
  /(?:^|\s)(?:вышли|пришли|перешли|отправь|кинь|скинь|дай|глянь|добавь|обнови|поставь|запусти|открой|закрой|удали|верни|подскажи|скажи|ответь|почини|исправь|залей|выложи|расскажи|покажи|напомни|найди|поменяй|убери|оформи|согласуй|подготовь|зайди|прошу)\S*(?=\s|$)/

// «Write if you need anything» offers help and asks for nothing. The clause must end there: «дай знать,
// когда…» or «…если нужен доступ» still says something. Deliberately no «если что-то не так» (a review ask).
const THING =
  '(?:что|чего)(?:[- ]?(?:то|нибудь|либо))?(?: (?:ещ[её]|вдруг))?(?: (?:будет )?(?:надо|нужно|понадобится|потребуется|непонятно))?(?: будет)?(?: (?:уточнить|спросить|подсказать|помочь))?'
const IF_NEEDED = `если (?:вдруг )?(?:${THING}|(?:надо|нужно)(?: будет)?(?: (?:уточнить|помочь))?|(?:будут|появятся|есть|возникнут) (?:ещ[её] )?вопросы)`
const OFFER_VERB =
  '(?:ты |вы )?(?:дай(?:те)? (?:мне )?знать|(?:на)?пиши(?:те)?|говори(?:те)?|скажи(?:те)?|обращайся|обращайтесь|спрашивай(?:те)?|зови(?:те)?|маякни(?:те)?)(?: мне)?'
const EN_NEEDED =
  "(?:you need (?:anything|something)(?: else)?|(?:there is |there'?s )?anything(?: else)?(?: is needed)?|you have (?:any )?(?:more |other |further )?questions)"
const clause = (phrases: string[]): RegExp =>
  new RegExp(
    `(?<=^|[\\s,.!…)—–-])(?:${phrases.join('|')})(?=\\s*(?:$|[.,!…)\\n:;]|\\p{Extended_Pictographic}))`,
    'giu'
  )
const OFFER = clause([
  `${OFFER_VERB}[ ,]+${IF_NEEDED}`,
  `${IF_NEEDED}[ ,—–-]+${OFFER_VERB}`,
  'обращайся|обращайтесь|не за что|всегда пожалуйста|на здоровье|взаимно',
  `(?:please )?(?:just )?let me know if ${EN_NEEDED}`,
  `if ${EN_NEEDED},? (?:please )?(?:just )?let me know`,
  "you(?:'|’)?re welcome|you are welcome"
])
// A courtesy after thanks, but a «yes» after «can you cover Friday?»: only the conversation tells.
const CONSENT = clause([
  'без проблем|рада? (?:был[аи]? )?помочь|no problem|my pleasure|happy to help'
])

function without(text: string, phrases: RegExp): string {
  const rest = text.replace(phrases, ' ')
  return rest === text ? text : rest.replace(/^[\s,.!…—–-]+/u, '').trim()
}

/** The text with its «let me know if you need anything» taken out; the same text when it has none. */
export function hqDmWithoutOffer(text: string): string {
  return without(text, OFFER)
}

const THANKS =
  /^(?:спасибо|спасибочки|спс|благодарю|thanks|thank|you|thx|привет|здравствуйте|hi|hello|большое|огромное|за|помощь|for|help|the|и|тебе|вам|so|very|much)$/

/** Only thanks or a greeting: it answers no question, whatever was asked before it. */
export function hqDmOnlyThanks(text: string): boolean {
  const words = text.toLowerCase().match(/:[a-z0-9_+-]+:|[\p{L}\p{N}]+/gu) ?? []
  const said = words.filter((word) => !word.startsWith(':'))
  return said.length > 0 && said.every((word) => THANKS.test(word))
}

const MENTION = /<@[^>]+>/g
const RECEIPT =
  /^(?:(?:да|ну|и|все|всё|остальное|привет|сейчас|щас|ща|конечно|хорошо|ладно|ок|окей|ok|okay|понял[аи]?|понятно|ясно|принял[аи]?|ага|угу|got it|sure|я|сделаю|посмотрю|гляну|проверю|займусь|will do|will check|on it)(?=\s|$)\s*)+$/
const PROMISE =
  /(?:^|\s)(?:остальное|сделаю|посмотрю|гляну|проверю|займусь|will do|will check|on it)(?=\s|$)/

// A refusal, a question or an alarm said with an emoji.
export const EMOJI_SAYS =
  /:(?:x|-1|thumbsdown|no_entry(?:_sign)?|question|grey_question|sos|warning):|[👎❌⛔🚫❓❔🆘⚠]/u

const REFUSAL_EMOJI = /:(?:x|-1|thumbsdown|no_entry(?:_sign)?):(?::skin-tone-\d:)?|[👎❌⛔🚫]/gu
const NO =
  '(?:no|nope|нет|неа|not (?:now|yet|today|needed|necessary)|don t|do not|не (?:надо|нужно|сейчас|сегодня|стоит)|нельзя)'
const REFUSAL = new RegExp(
  `^(?=(?:.*\\s)?${NO}(?:\\s|$))(?:(?:${NO}|thanks|thank you|спасибо|sorry|пока)(?:\\s+|$))+$`
)

/** A plain «no» the owner underlined with an emoji. Anything said besides the refusal is not one:
 *  the rest may be a new ask. */
export function hqDmRefusal(text: string): boolean {
  const rest = text.replace(REFUSAL_EMOJI, ' ')
  return !/:[a-z0-9_+-]+:|\p{Extended_Pictographic}/iu.test(rest) && REFUSAL.test(plainWords(rest))
}

function plainWords(text: string): string {
  const said = text
    .toLowerCase()
    .replace(MENTION, ' ')
    .replace(/:[a-z0-9_+-]+:/g, ' ')
  return /[?？]/.test(said) || EMOJI_SAYS.test(text)
    ? ''
    : (said.match(/[\p{L}\p{N}]+/gu) ?? []).join(' ')
}

/** Closing words only while the conversation shows no open question: a bare promise, thanks by name. */
export function hqDmMayClose(text: string): boolean {
  const words = plainWords(text)
  const unnamed = text.replace(MENTION, ' ')
  return (
    (RECEIPT.test(words) && PROMISE.test(words)) ||
    (unnamed !== text &&
      /(?:^|\s)(?:спасибо|спс|благодарю|thanks|thank|thx)(?=\s|$)/.test(words) &&
      hqDmCloses(unnamed))
  )
}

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
    .replace(/^\s*(\p{Lu}[\p{L}-]*)\s*[,—–-]\s+/u, (address, name: string) =>
      NOISE_WORDS.has(name.toLowerCase()) || ACK_WORDS.has(name.toLowerCase()) ? address : ''
    )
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
  const remark = flat.search(SOFT_REMARK)
  // Why only Russian free talk (Codex 18.12): an English word we do not know after «ok» may be a verb
  // («ok send me the file») — the whole text must be small talk.
  const freeEnglish = sentence.some((word) => /^[a-z]+$/.test(word) && !known(word))
  return (
    SOFT_START.test(flat) &&
    remark !== -1 &&
    flat.slice(0, remark).split(' ').filter(Boolean).every(known) &&
    !freeEnglish &&
    !WHEN_CUE.test(flat) &&
    !PROPOSE_CUE.test(flat) &&
    !REQUEST_CUE.test(flat) &&
    !ACTION_CUE.test(flat)
  )
}

/** A word that often comes with a request or a date. «Давай» alone is not one: it also opens a remark. */
export function hqDmCue(text: string): boolean {
  const flat = (text.toLowerCase().match(/\p{L}+/gu) ?? []).join(' ')
  return WHEN_CUE.test(flat) || REQUEST_CUE.test(flat)
}

/** Noise, or an offer to write if anything is needed: closing words in a DM. */
export function hqDmCloses(said: string): boolean {
  const text = without(hqDmWithoutOffer(said), CONSENT)
  return !EMOJI_SAYS.test(said) && (!text || hqIsDmNoise(text))
}
