// Custom build (hq-one-case): a request that joined an open card is news to the owner. What of a card's
// new words raises it again, and when the last such request came.
import { ACTION_CUE } from './hq-dm-noise'
import { hqDmParts, type HqDmBurstDraft } from './hq-dm-burst-parts'
import { hqDmQuestion, hqDmRequest } from './hq-dm-burst-topic'
import { hqLoopAsk } from './hq-open-loop-text'

/** «What do you mean?» with at least eight words of the person's own after it. Why a closed list: any
 *  other short question may be the request itself. */
const ECHO = /^\s*в\s+(?:плане|смысле)\?(?=(?:\s+\S+){8})/iu

/** Whether the message asks, names a ticket or brings a link or a file. */
export function asksOrBrings(draft: Pick<HqDmBurstDraft, 'text' | 'links' | 'files'>): boolean {
  // Why: «в плане? …» and then an explanation is a word of the talk; the question is answered on the spot.
  const text = draft.text.replace(ECHO, '')
  return (
    draft.files.length > 0 ||
    draft.links.length > 0 ||
    /[?？]|https?:|\b[A-Z][A-Z0-9]+-\d+\b|\d{6,}/u.test(text) ||
    hqDmQuestion(text) ||
    hqDmRequest(text) ||
    ACTION_CUE.test(text.toLowerCase()) ||
    hqLoopAsk(text) !== null
  )
}

const word = (body: string): RegExp =>
  new RegExp(`(?<![\\p{L}\\p{N}])(?:${body})(?![\\p{L}\\p{N}])`, 'iu')

/** Requests said without a question or a word of the rules above: a need, a wait, an order, a fault. */
const ASK_FORMS = [
  // A need or a wait: «Нужен ещё доступ», «Жду смету до пятницы».
  "нуж(?:ен|на|но|ны)|надо|необходим[аоы]?|требу[ею]тся|понадобит?ся|хочу|хотим|хоте(?:л|ла|ли|лось)\\s+бы|просьба|прошу|просим|жду|жд[её]м|ожида(?:ю|ем)|не\\s+забудь(?:те)?|need(?:s|ed)?|want|must|waiting\\s+for|don['’]?t\\s+forget|remind",
  'давай(?:те)?|плиз|плз|пожалуйста|pls|please|нельзя',
  // «Запускай», «присылай», «не отключай»; no noun of a chat ends so.
  '\\p{L}{2,}(?:[ыи]вай|щай|ючай|[клнр]ай|[нл]яй)',
  // An order to several, or politely to one: «пришлите», «созвонитесь».
  '\\p{L}{2,}(?:айте|яйте|уйте|ейте|ойте|ите|ьте)(?:сь)?',
  // An order to one: a closed list, since no ending tells it from other words.
  '(?:по|со|пере|на|вы|до|об|с|за|от|под|при|про|раз|из|у|в|о)?(?:звони(?:сь)?|делай|пиши|правь|смотри|гляди|считай|читай|шли|дай|веди|неси|бери|ложи|грузи|кажи|меняй|мени|ключи|строй|пусти|верь|верни|бери(?:сь)?|думай|мести|ставь|крой|чисти|говори|двинь|проси|дели|пусти|работай|тяни|ходи|йди|лей|мотай|кати|тверди)',
  'создай|узнай|спроси|уточни|сообщи|помоги|реши|сравни|оплати|закажи|купи|займись|разберись|обсуди|добавь|удали|убери|отмени|назначь|подготовь|организуй|согласуй|задеплой|влей|почини|исправь|проверь|скачай|пройдись|глянь|скинь|кинь|вышли|пришли|отправь|ответь|напомни|найди|оформи|обнови|запланируй|опубликуй|протестируй|посоветуй|учти|имей\\s+в\\s+виду',
  '(?:call|create|add|change|remove|delete|make|finish|write|tell|ask|move|set|open|close|look|find|prepare|remember)\\s+(?:me|him|her|them|the|a|an|it|this|that|to|up|\\p{Lu}\\p{L}+)',
  // A fault: «Ещё не работает оплата».
  'не\\s+(?:работа|открыва|груз|загружа|приход|приш[её]?л|отправля|запуска|сохраня|отобража|показыва|видн|вид(?:ит|но|ят)|могу|можем|получа|уда[её]тся|удалось|обновля|проход|счита)\\p{L}*',
  "слома(?:н|л)\\p{L}*|ошибк[аиу]|ошибок|пропал[аои]?|завис(?:ла|ло|ли)?|слетел[аои]?|упал[аои]?|broken|(?:doesn|isn|can|won)['’]?t|not\\s+working|fails?|failed|error|crash(?:ed|es)?"
].map(word)

/** Whether the line is worth raising its card for. Wider than `asksOrBrings`, which also decides where a
 *  line may join: a needless raise costs a glance, a request joined in silence is lost. */
export function hqCaseAsks(draft: Pick<HqDmBurstDraft, 'text' | 'links' | 'files'>): boolean {
  return asksOrBrings(draft) || ASK_FORMS.some((form) => form.test(draft.text))
}

const joinedAsks = (card: HqDmBurstDraft) =>
  hqDmParts(card).filter((part) => part.joined && hqCaseAsks(part))

/** The requests that joined the card since `before`, in their own words; null when none did. A request
 *  whose words were edited is not new; talk edited into a request is. */
export function hqCaseNews(before: HqDmBurstDraft | null, now: HqDmBurstDraft): string | null {
  if (!before) {
    return null
  }
  const known = new Set(
    hqDmParts(before)
      .filter(hqCaseAsks)
      .flatMap((part) => [part.ts, ...(part.more ?? [])])
  )
  const news = joinedAsks(now).filter((part) => !known.has(part.ts))
  const words = news.map((part) => part.text.trim() || [...part.links, ...part.files].join('\n'))
  return news.length > 0 ? words.join('\n') : null
}

/** When the last request that joined the card was written; null when none did. */
export function hqCaseAskedAt(card: HqDmBurstDraft): number | null {
  const asks = joinedAsks(card)
  return asks.length > 0 ? Math.max(...asks.map((part) => part.at)) : null
}
