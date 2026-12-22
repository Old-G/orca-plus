// Custom build (chat-auto-effort): a message's effort by plain rules on its text. A small model picked it
// before: every pick started its own process, 5 to 40 s on a busy Mac against a 6 s wait, so about half
// the messages kept an old effort. On the same 47 labelled messages the rules are exact as often (24 both)
// and within one level more often (46 against 43); they answer at once and never miss.
import type { AutoEffortLevel } from './native-chat-auto-effort'

// Dictated tasks are long; a short message is a step of work already under way.
const HIGH_FROM = 265
const XHIGH_FROM = 400

const YES = '(?:да|ок|окей|ага|го|так|ну|давай|погнали|yes|ok|okay|go)'
const SHIP = '(?:выкат|деплой|влива|вле[йи]|мерж|deploy|merge|ship)'

/** Nothing to work out: «ок», «понял, спасибо». */
const THANKS = new RegExp(
  `^(?:(?:${YES}|спасибо|понял|ясно|хорошо|супер|thanks|thank you|got it)[\\s,.!)]*)+$`,
  'iu'
)
/** Only to send what is already written: «да, отправь Ане». */
const SEND = new RegExp(`^(?:${YES}[,\\s]+)*(?:отправ|напиши|перешли|скинь|send)`, 'iu')
/** A go-ahead or an order to start: «да», «давай вариант Б», «выкатывай». */
const GO = new RegExp(
  `^(?:${YES}(?!\\p{L})|${SHIP}|сделай|делай|запускай|катим|кати|согласен|одобр)`,
  'iu'
)
const SHIPS = new RegExp(SHIP, 'iu')
/** The agent waits for the word this message gives. */
const ASKED = /\?|жду тво|waiting for your/iu
const ASKED_CHARS = 600

export function effortByRules(input: {
  message: string
  previousAgentMessage: string | null
}): AutoEffortLevel {
  const text = input.message.trim()
  if (text.length < 60 && SEND.test(text)) {
    return 'low'
  }
  // Why high: a «yes» carries the whole plan it answers, not its own two letters.
  if (
    text.length < 120 &&
    GO.test(text) &&
    (SHIPS.test(text) || ASKED.test((input.previousAgentMessage ?? '').slice(-ASKED_CHARS)))
  ) {
    return 'high'
  }
  if (THANKS.test(text)) {
    return 'low'
  }
  return text.length < HIGH_FROM ? 'medium' : text.length < XHIGH_FROM ? 'high' : 'xhigh'
}
