import { hqDmQuestion, hqDmRequest } from '../../../shared/hq-dm-burst-topic'
import { ACTION_CUE } from '../../../shared/hq-dm-noise'
import { hqLoopAsk } from '../../../shared/hq-open-loop-text'

// What the recognisers of Orca+ miss. They only add a card there; here a missed ask stays under another
// matter, so doubt goes the other way: a word of work inside a talk is taken for an ask.
const word = (stems: string): RegExp =>
  new RegExp(`(?:^|[^\\p{L}])(?:${stems})(?=$|[^\\p{L}])`, 'iu')

const WORK = word(
  [
    '(?:за)?таск(?:а|и|у|е|ой|ов|ам|ами|ах|ом)?',
    'таск[оу]?ч?к\\p{L}*|задач\\p{L}*',
    'тикет\\p{L}*|тудушк\\p{L}*|бэклог\\p{L}*|баг(?:а|и|у|ов|ом)?|фич[аеиу]',
    'tasks?|tickets?|issues?|todos?|bugs?'
  ].join('|')
)
const PROPOSED = word(
  [
    // «Let's publish it», «come on, ping him»; a lone «давай» is a yes.
    'давай(?:те)?(?:[ ,]+(?:ещ[её]|тогда|уже|лучше|на|в|с|по|отдельн\\p{L}*))*[ ,]+\\p{L}{4,}',
    '\\p{L}{2,}уй(?:те)?',
    '(?:хорошо|неплохо|здорово|классно) (?:было )?бы',
    '(?:я )?(?:бы )?хо(?:чу|тел[аи]?|тим)(?: бы)?',
    '(?:мне|нам|тебе|вам|тут|ещ[её]) (?:бы|нужн\\p{L}*|надо)',
    "надо бы|нужно бы|let[’']?s|we need|i need"
  ].join('|')
)
const TROUBLE = word(
  [
    'не (?:работа|открыва|запуска|груз|приход|отвеча|пуска|находи|показыва|отобража)\\p{L}*',
    'не (?:ответил|приш[её]л|пришл|могу|можем|получа|удал|вижу)\\p{L}*',
    "слома\\p{L}*|упал[аои]?|ошибк\\p{L}*|(?:does|is|did)(?: not|n[’']t) \\p{L}+|broken|fail(?:s|ed)"
  ].join('|')
)
// A question said as a guess, its mark forgotten or sent as the next line.
const GUESSED =
  /^(?:(?:так|а|и|ну)[ ,]+)?(?:получается|то есть|т\.\s?е\.|значит|правильно понимаю|so)[ ,]+(?:\S+\s+){2,}\S/iu

export const asks = (text: string): boolean =>
  hqDmQuestion(text) ||
  hqDmRequest(text) ||
  ACTION_CUE.test(text.toLowerCase()) ||
  hqLoopAsk(text) !== null ||
  [WORK, PROPOSED, TROUBLE, GUESSED].some((cue) => cue.test(text))
