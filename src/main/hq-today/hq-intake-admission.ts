// The one place that decides whether a message from Slack, ClickUp, GitLab or mail is work for a chat.
// Words only lower a message in a thread our own records show as handled; anything unknown goes on as before.
import { hqRouterRefs } from '../../shared/hq-router-refs'
import { ACTION_CUE, hqDmCloses, hqDmCue } from '../../shared/hq-dm-noise'
import { hqDmNegativeStatus, hqDmQuestion, hqDmRequest } from '../../shared/hq-dm-burst-topic'
import { hqLoopAsk } from '../../shared/hq-open-loop-text'
import type { HqIntakeDraft } from './hq-slack-intake-suggest'

/** `unknown`: the service did not say who wrote it. Never taken for our own. */
export type HqMessageAuthor = 'own' | 'person' | 'unknown'

/** What our records say of the thread a reply came to; null when they could not be read. */
export type HqThreadState = {
  /** Every earlier message there was settled or answered by us before this one. */
  handled: boolean
  /** Our last words there wait for an answer. */
  asked: boolean
}

export type HqAdmission = { step: 'route' } | { step: 'card' | 'drop'; why: string }

type Said = Pick<HqIntakeDraft, 'text' | 'links' | 'files'>

const REMARK_MAX_WORDS = 12
// «давай(те)» with a verb of joint action proposes a step; with anything else it is a figure of speech.
const PROPOSAL =
  /(?:^|\s)(?:(?:давай(?:те)?)\s+(?:\p{L}+\s+)?\p{L}{2,}(?:ем|ём|им)(?:ся)?|let'?s\s+\p{L}+)(?=$|[^\p{L}])/iu
// A report that something is done can unblock a chat that waits on it.
const REPORT = /(?:^|[^\p{L}])\p{L}{2,}(?:л|ла|ло|ли|лся|лась|лось|лись|тов[оаы]?)(?=$|[^\p{L}])/iu
// Why this wide: imperatives and infinitives are not a closed list, and a noun with this ending only costs a card.
const VERB_LIKE = /(?:^|[^\p{L}])(?!давай(?:$|[^\p{L}]))\p{L}{3,}[ийь](?:те)?(?=$|[^\p{L}])/iu
const MORE = /(?:^|[^\p{L}])(?:тоже|также|ещ[её]|опять|снова|только|не|без|или)(?=$|[^\p{L}])/iu
const FOREIGN = /[^\P{L}\p{Script=Cyrillic}]/u

/** Does the text ask for something: yes, no, or not clear from the words. */
export function hqAsksForWork({ text, links, files }: Said): 'yes' | 'no' | 'unclear' {
  const said = text.trim()
  const lower = said.toLowerCase()
  if (links.length || files.length) {
    return 'yes'
  }
  if (!said) {
    return 'unclear'
  }
  if (hqDmCloses(said)) {
    return 'no'
  }
  const refs = hqRouterRefs(said)
  if (
    hqDmQuestion(said) ||
    hqDmRequest(said) ||
    hqDmNegativeStatus(said) ||
    hqLoopAsk(said) === 'own' ||
    ACTION_CUE.test(lower) ||
    PROPOSAL.test(said) ||
    refs.tasks.length > 0 ||
    refs.mrs.length > 0
  ) {
    return 'yes'
  }
  const plain = said.replace(/<@[^>]+>|:[a-z0-9_+-]+:/gi, ' ')
  const words = plain.match(/[\p{L}\p{N}]+/gu) ?? []
  return words.length === 0 ||
    words.length > REMARK_MAX_WORDS ||
    /\p{N}|[@#`]/u.test(plain) ||
    FOREIGN.test(plain) ||
    hqDmCue(plain) ||
    REPORT.test(plain) ||
    VERB_LIKE.test(plain) ||
    MORE.test(plain)
    ? 'unclear'
    : 'no'
}

/** Where a message goes: on as before, to a card that starts no chat, or nowhere but the router's log. */
export function hqIntakeAdmission(
  said: Said,
  facts: {
    author: HqMessageAuthor
    /** The owner marked it or pasted its link: his word stands over every rule here. */
    ownerPut?: boolean
    thread: HqThreadState | null
    /** The owner's own lines in the thread were read, so a question he typed himself would be seen. */
    talkSeen: boolean
  }
): HqAdmission {
  if (facts.ownerPut) {
    return { step: 'route' }
  }
  if (facts.author === 'own') {
    return { step: 'drop', why: 'written by the owner, our agents or our bots' }
  }
  if (!facts.thread?.handled || facts.thread.asked) {
    return { step: 'route' }
  }
  const asks = hqAsksForWork(said)
  if (asks === 'yes') {
    return { step: 'route' }
  }
  return asks === 'no' && facts.talkSeen
    ? { step: 'drop', why: 'no request in a handled thread' }
    : { step: 'card', why: 'unclear reply in a handled thread, starts no chat' }
}
