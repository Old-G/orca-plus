import type { HqDmBurstDraft, HqDmTalkLine } from './hq-dm-burst-parts'
import { hqDmQuestion, hqDmRequest, hqDmUncertain } from './hq-dm-burst-topic'
import { ACTION_CUE, WHEN_CUE, hqDmCloses, hqDmRefusal } from './hq-dm-noise'
import { hqLoopAsk } from './hq-open-loop-text'

/** The owner wrote by hand this recently (ms): he is talking, and gets as long again to answer. */
export const HQ_DM_OWNER_TALK_MS = 10 * 60_000
const WAIT_MAX_MS = 2 * HQ_DM_OWNER_TALK_MS
/** Longer than this is a report, not talk. */
const TALK_MAX = 160

const word = (list: string): RegExp => new RegExp(`(?<!\\p{L})(?:${list})(?!\\p{L})`, 'iu')

// Every list below errs one way: a word it catches by mistake only keeps the card.
const NEED = word(
  'нуж(?:ен|на|но|ны)|надо|необходим\\p{L}*|срочн\\p{L}*|хочу|хотим|хотел\\p{L}*|хочется|прос(?:ит|ят|ил|ила|или|ьба)|прошу|жд[уеё]\\p{L}*|бы|давай\\p{L}*|предлага\\p{L}*|можно|стоит|' +
    'need\\p{L}*|want\\p{L}*|wait\\p{L}*|should|would|asap|urgent|please'
)
const TROUBLE = word(
  'не|ни|без|ошиб\\p{L}*|упа[лд]\\p{L}*|пада\\p{L}*|слом\\p{L}*|баг\\p{L}*|проблем\\p{L}*|завис\\p{L}*|жал\\p{L}*|' +
    'error\\p{L}*|fail\\p{L}*|broke\\p{L}*|down|bugs?|issues?|problems?|stuck|complain\\p{L}*'
)
const FOR_YOU = word(
  'на (?:подпис|оплат|ревью|проверк|согласован|апрув)\\p{L}*|review|approv\\p{L}*'
)
const DUE = word(
  'сегодня|завтра|срок\\p{L}*|дедлайн\\p{L}*|today|tonight|tomorrow|deadline|\\p{L}+day|week|month'
)
// «зачем», «совсем» end like a verb and are none.
const WE_DO =
  '(?!(?:зачем|совсем|всем|этим|своим|самим|таким|каким|другим)(?!\\p{L}))\\p{L}{2,}(?:ем|ём|им)(?:ся)?'
const YOU_OR_WE_DO = word(`\\p{L}{2,}(?:ешь|ёшь|ишь|ете|ёте|ите|йте|ьте)(?:ся|сь)?|${WE_DO}`)
const TO_DO_FIRST = /(?:^|\n)\s*\p{L}+(?:ть|ти)(?:ся|сь)?(?!\p{L})/iu

function wants(burst: readonly HqDmBurstDraft[]): boolean {
  const text = burst.map((line) => line.text).join('\n')
  return (
    burst.some((line) => line.files.length > 0 || line.links.length > 0) ||
    text.length > TALK_MAX ||
    /https?:|[@#`\d]/.test(text) ||
    text.split(/[?？]+/u).filter((part) => part.trim()).length > 2 ||
    hqDmRequest(text) ||
    hqLoopAsk(text.replace(/[?？]/gu, ' ')) !== null ||
    ACTION_CUE.test(text.toLowerCase()) ||
    WHEN_CUE.test(text.toLowerCase()) ||
    [NEED, TROUBLE, FOR_YOU, DUE, YOU_OR_WE_DO, TO_DO_FIRST].some((cue) => cue.test(text)) ||
    (!hqDmQuestion(text) && hqDmUncertain(text))
  )
}

// «-ку» is left out: it ends nouns («таску»), not verbs.
const I_WILL = word(
  `\\p{L}+(?:[^\\P{L}к]у|ю)(?:сь)?|${WE_DO}|в работе|will|going to|gonna|let me|on it|in progress|\\p{L}+ing`
)
const LATER = word(
  'ща|щас|сейчас|сегодня|завтра|позже|попозже|потом|скоро|чуть|чутка|пока|почти|ещ[её] нет|надо|нужно|later|soon|today|tonight|tomorrow|shortly|now|yet|almost|need to|should|(?:min|minute|sec|second|bit)s?'
)
const OTHERS_NOW =
  /(?<!\p{L})(?:ща|щас|сейчас)\s+(?:\p{L}+\s+){0,2}?(?!будет|будут)\p{L}+(?:ет|ёт|ит|ут|ют|ат|ят)(?!\p{L})/giu

/** «I'll check», «on it», «later»: the ask is still ahead of him. */
function promises(text: string, question: boolean): boolean {
  const said = text.replace(/https?:\/\/\S+/g, ' ')
  const own = question ? said : said.replace(OTHERS_NOW, ' ')
  return (
    /[’']ll(?!\p{L})/iu.test(own) ||
    I_WILL.test(own) ||
    LATER.test(own) ||
    WHEN_CUE.test(own.toLowerCase())
  )
}

const YES_NO = /^(?:да|нет|неа|ага|угу|yes|yep|yeah|no|nope)[\s.,!)]*$/iu
const OPEN_QUESTION = word(
  'где|когда|как|куда|откуда|кто|кому|кого|что|чего|чем|почему|зачем|сколько|чь[яеёи]|чей|или|как(?:ой|ая|ое|ие|ую|их)|what|who|whose|why|where|when|which|how|or'
)
const LAUGHTER = word('[ахеиоъы]{3,}|lol|(?:ha){2,}|\\[file\\]')

function answers(reply: string, asked: string | null): boolean {
  if (YES_NO.test(reply.trim()) || hqDmRefusal(reply)) {
    return asked !== null && !OPEN_QUESTION.test(asked)
  }
  const said = reply
    .replace(/:[a-z0-9_+-]+:/gi, ' ')
    .replace('[file]', ' ')
    .replace(new RegExp(LAUGHTER.source, 'giu'), ' ')
    .replace(/<?https?:\/\/\S+/g, asked ? '$&' : ' ')
  return /\p{L}/u.test(said) && !hqDmQuestion(reply) && !hqDmCloses(reply)
}

const inPlace = (line: HqDmTalkLine, root: string | null): boolean =>
  line.root === root || line.ts === root

/** While the owner writes in a DM himself, a message waits for his answer. `until`: ask again then, when
 *  all he said is in. `answered`: he did, and nothing in it is left to do. Null: the usual way. */
export function hqDmOwnerTalk(
  burst: readonly HqDmBurstDraft[],
  talk: readonly HqDmTalkLine[] | undefined,
  now: number
): { until: number } | 'answered' | null {
  if (!talk || !burst.length) {
    return null
  }
  const first = burst[0].at
  const last = Math.max(...burst.map((line) => line.lastAt ?? line.at))
  const root = burst[0].threadTs ?? null
  const lines = talk.toSorted((a, b) => a.at - b.at)
  const before = lines.filter((line) => line.mine && line.at < first)
  // Why: under his agent's message the person answers the agent, whatever he is writing elsewhere.
  const spoke = before.findLast((line) => inPlace(line, root))
  if (
    !before.some((line) => line.hand && line.at >= first - HQ_DM_OWNER_TALK_MS) ||
    (spoke && !spoke.hand)
  ) {
    return null
  }
  const until = Math.min(last + HQ_DM_OWNER_TALK_MS, first + WAIT_MAX_MS)
  if (now < until) {
    return { until }
  }
  if (wants(burst)) {
    return null
  }
  const said = burst.map((line) => line.text).join('\n')
  const question = hqDmQuestion(said)
  const own = new Set(burst.map((line) => line.ts))
  const replies = lines.filter((line) => {
    if (!line.hand || line.at <= last || !(line.root === root || own.has(line.root ?? ''))) {
      return false
    }
    // His «yes» answers the line right above it, not a question further up.
    const above = lines.findLast(
      (other) => !other.mine && other.at < line.at && inPlace(other, line.root)
    )
    return !question || (!!above && own.has(above.ts))
  })
  return !replies.some((line) => promises(line.text, question)) &&
    replies.some((line) => answers(line.text, question ? said : null))
    ? 'answered'
    : null
}
