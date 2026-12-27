// Custom build (router DM burst, owner 18.12): whether a message is about a chat's own topic — a signal
// («waits», bound thread, open topic) stands only then. Kept apart from hq-router.ts for its size.
import type { HqRouterChat } from './hq-router'

// Words that carry no topic: greetings, fillers and glue words of Russian and English chat.
const TOPIC_STOP = new Set(
  (
    'привет здравствуйте спасибо пожалуйста посмотри посмотрите плиз пока тогда потом также чтобы ' +
    'который которые которая когда потому почему только можно нужно надо будет была были было есть ' +
    'если еще ещё очень этого этот эта эти этом того тоже просто вообще сейчас сегодня вчера ' +
    'хорошо ладно давай давайте скажи скажите вроде может могу нужен нужна нужны там тут здесь ' +
    'сама сами само сами самой самом самих себя тебя меня нас вас них его неё наш наша наши ваш ваша ' +
    'ваши свои свой своей мне тебе нам вам ним ними всех всем всего весь эту этой этих этим этому ' +
    'такой такая такие такое уже тут мы вот тоже даже ведь или либо ' +
    'hello thanks thank please this that with from have will would could should about there their ' +
    'what when where which just also very some more into your they them then than'
  ).split(' ')
)
/** A message with fewer topic words than this shows no topic of its own; a signal's chat is kept. */
const TOPIC_MIN_WORDS = 3
/** Topic words a chat's own text must share with the message for the match (one is a coincidence). */
const TOPIC_MIN_SHARED = 2

/** The topic words of a text as five-letter stems («работа», «работы» → one), links and emoji left out. */
export function hqRouterTopicWords(text: string): Set<string> {
  const words = text
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/<[@#!][^>]*>/g, ' ')
    .replace(/:[a-z0-9_+-]+:/g, ' ')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length >= 4 && !/^\d+$/.test(word) && !TOPIC_STOP.has(word))
  return new Set(words.map((word) => word.slice(0, 5)))
}

/**
 * Whether a message is about a chat's own topic (DM burst, owner 18.12): the chat's title, what it waits
 * on, what it last reported or said share at least two topic words with the message. A message with too
 * few topic words of its own («да, сделаю») cannot show another topic, so it matches: the signal stands.
 */
export function hqRouterTopicMatch(text: string, chat: HqRouterChat, said?: string): boolean {
  return hqRouterTopicWords(text).size < TOPIC_MIN_WORDS || hqRouterTopicNamed(text, chat, said)
}

/** Whether the chat's one open question to the author may take the message: asked in this very place, or
 *  named by the author's own words — a thread's other lines are ours and name whatever we wrote. */
export function hqRouterQuestionStands(
  { text, ownText = text }: { text: string; ownText?: string },
  chat: HqRouterChat
): boolean {
  return chat.waitsHere ? hqRouterTopicMatch(text, chat) : hqRouterTopicNamed(ownText, chat)
}

/** The message's own words name the chat's topic; one with too few of them names none. */
export function hqRouterTopicNamed(text: string, chat: HqRouterChat, said?: string): boolean {
  const own = hqRouterTopicWords(text)
  const theirs = hqRouterTopicWords(
    [chat.title, chat.taskRef, ...chat.waitsOnAuthor, chat.lastReport, said]
      .filter(Boolean)
      .join(' ')
  )
  let shared = 0
  for (const word of own) {
    if (theirs.has(word)) {
      shared += 1
    }
  }
  return shared >= TOPIC_MIN_SHARED
}
