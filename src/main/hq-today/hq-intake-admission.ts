// The one place that decides whether a reply in a thread we already handled is work for a chat.
// Words only lower a message in a thread our own records show as handled; anything unknown goes on as before.
import { hqIntakeKey } from '../../shared/hq-slack-intake'
import { hqRouterRefs } from '../../shared/hq-router-refs'
import { ACTION_CUE, hqDmCloses, hqDmCue } from '../../shared/hq-dm-noise'
import { hqDmNegativeStatus, hqDmQuestion, hqDmRequest } from '../../shared/hq-dm-burst-topic'
import { hqLoopAsk } from '../../shared/hq-open-loop-text'
import type { HqDmTalkLine } from '../../shared/hq-dm-burst-parts'
import type {
  RouterThreadLookup,
  RouterThreadState
} from '../orca-plus/pulse/pulse-router-thread-state'
import type { HqIntakeDraft } from './hq-slack-intake-suggest'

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

/** Our words that leave the person something to answer. */
function awaitsAnswer(text: string): boolean {
  return (
    hqDmQuestion(text) ||
    hqDmRequest(text) ||
    hqLoopAsk(text) === 'own' ||
    ACTION_CUE.test(text.toLowerCase())
  )
}

/** Where a message goes: on as before, to a card that starts no chat, or nowhere but the router's log. */
export function hqIntakeAdmission(
  said: Said,
  facts: {
    thread: HqThreadState | null
    /** Our last line in the thread was read in Slack, so a question the owner typed himself was too. */
    talkSeen: boolean
  }
): HqAdmission {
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

/** The rule for one Slack reply: the thread's records, and the lines of the DM the poll read. */
function replyAdmission(
  draft: HqIntakeDraft,
  read: (input: RouterThreadLookup) => RouterThreadState | null,
  talk: readonly HqDmTalkLine[] = []
): HqAdmission {
  const { channel, ts, threadTs, at } = draft
  if (!threadTs || threadTs === ts) {
    return { step: 'route' }
  }
  const state = read({ channel, threadTs, ts: [ts, ...(draft.more ?? [])], at })
  const ours = talk
    .filter((line) => line.mine && line.at < at && (line.root === threadTs || line.ts === threadTs))
    .toSorted((a, b) => a.at - b.at)
    .at(-1)
  const asked =
    !!state &&
    (state.waiting || [state.ours, ours?.text].some((text) => !!text && awaitsAnswer(text)))
  return hqIntakeAdmission(draft, {
    thread: state && { handled: state.handled, asked },
    talkSeen: !!ours
  })
}

/** The replies of a poll that go on: the ones with nothing to do are left out, unclear ones start no chat. */
export function hqAdmitReplies(
  drafts: readonly HqIntakeDraft[],
  facts: {
    /** The messages as read: folding takes the DM lines off them. */
    seen: readonly HqIntakeDraft[]
    /** The owner's mark stands over the rule. */
    marked: ReadonlySet<string>
    up: ReadonlySet<string>
    say: (draft: HqIntakeDraft, outcome: string) => void
    threadState?: (input: RouterThreadLookup) => RouterThreadState | null
  }
): HqIntakeDraft[] {
  const { threadState } = facts
  if (!threadState) {
    return [...drafts]
  }
  const talks = new Map(facts.seen.map(({ channel, talk }) => [talk ? channel : '', talk]))
  return drafts.flatMap((draft) => {
    const key = hqIntakeKey(draft)
    if (facts.marked.has(key)) {
      return [draft]
    }
    const admission = replyAdmission(draft, threadState, talks.get(draft.channel))
    if (admission.step === 'route') {
      return [draft]
    }
    if (admission.step === 'drop' && !facts.up.has(key)) {
      facts.say(draft, `no card: ${admission.why}`)
      return []
    }
    return [{ ...draft, noStart: true as const }]
  })
}
