// Custom build (chat-auto-effort): a message's effort by plain rules on its text. A small model picked it
// before: every pick started its own process, 5 to 40 s on a busy Mac against a 6 s wait, so about half
// the messages kept an old effort. On the same 47 labelled messages the rules are exact as often (25, the
// model 24) and within one level more often (45 against 43); they answer at once and never miss.
import type { AutoEffortLevel } from './native-chat-auto-effort'

// Dictated tasks are long; a short message is a step of work already under way.
const HIGH_FROM = 265
const XHIGH_FROM = 400

const YES = '(?:да|ок|окей|ага|го|так|ну|давай|погнали|yes|ok|okay|go)'
const START =
  '(?:с?дела(?:й|ем)|запуска|продолжа|начина|катим|выкат|деплой|влива|вле[йи]|мерж|вариант|одобр|согласен|' +
  'start|continue|proceed|deploy|merge|ship|approve|option)'

/** Nothing to work out: «ок», «понял, спасибо». */
const THANKS =
  /^(?:(?:ок|окей|ok|okay|спасибо|понял|ясно|хорошо|супер|thanks|thank you|got it)[\s,.!)]*)+$/iu
/** Only to send what is already written: «да, отправь Ане». */
const SEND = new RegExp(`^(?:${YES}[,\\s]+)*(?:отправ|перешли|скинь|send)`, 'iu')
/** A go-ahead or an order to start: «да», «давай тогда вариант Б», «выкатывай»; never «не запускай». */
const GO = new RegExp(
  `^(?:${YES}[\\s,.!)]*)+$|^(?:${YES}[,\\s]+)*(?:(?!(?:не|not)\\s)\\p{L}+\\s+){0,2}${START}`,
  'iu'
)

export function effortByRules(message: string): AutoEffortLevel {
  const text = message.trim()
  if ((text.length < 60 && SEND.test(text)) || (text.length < 120 && THANKS.test(text))) {
    return 'low'
  }
  // Why high: a «yes» carries the whole plan it answers, not its own two letters.
  if (text.length < 120 && GO.test(text)) {
    return 'high'
  }
  return text.length < HIGH_FROM ? 'medium' : text.length < XHIGH_FROM ? 'high' : 'xhigh'
}
