// The one place that decides whether a reply in a thread we already handled may start a chat. It drops
// nothing: only closing words lose their card, and the DM fold decides that (hqDmStillOpen).
import { hqRouterRefs } from '../../shared/hq-router-refs'
import { ACTION_CUE } from '../../shared/hq-dm-noise'
import { hqDmNegativeStatus, hqDmQuestion, hqDmRequest } from '../../shared/hq-dm-burst-topic'
import { hqLoopAsk } from '../../shared/hq-open-loop-text'
import type { HqDmTalkLine } from '../../shared/hq-dm-burst-parts'
import { hqIntakeKey } from '../../shared/hq-slack-intake'
import type {
  RouterThreadLookup,
  RouterThreadState
} from '../orca-plus/pulse/pulse-router-thread-state'
import type { HqIntakeDraft } from './hq-slack-intake-suggest'

// «давай(те)» with a verb of joint action proposes a step; with anything else it is a figure of speech.
const PROPOSAL =
  /(?:^|\s)(?:(?:давай(?:те)?)\s+(?:\p{L}+\s+)?\p{L}{2,}(?:ем|ём|им)(?:ся)?|let'?s\s+\p{L}+)(?=$|[^\p{L}])/iu

/** Our words that leave the person something to answer; the same words from them are a request. */
const asks = (text: string): boolean =>
  hqDmQuestion(text) ||
  hqDmRequest(text) ||
  hqLoopAsk(text) === 'own' ||
  ACTION_CUE.test(text.toLowerCase())

/** The words show a request. False only means «not clear from the words»: the card stays either way. */
export function hqAsksForWork({
  text,
  links,
  files
}: Pick<HqIntakeDraft, 'text' | 'links' | 'files'>): boolean {
  const refs = hqRouterRefs(text)
  return (
    links.length > 0 ||
    files.length > 0 ||
    refs.tasks.length > 0 ||
    refs.mrs.length > 0 ||
    asks(text) ||
    hqDmNegativeStatus(text) ||
    PROPOSAL.test(text)
  )
}

/** A reply with no clear request, in a thread our records show as settled and with no question of ours. */
function startsNoChat(
  draft: HqIntakeDraft,
  read: (input: RouterThreadLookup) => RouterThreadState | null,
  talk: readonly HqDmTalkLine[] = []
): boolean {
  const { channel, ts, threadTs, at } = draft
  if (!threadTs || threadTs === ts || hqAsksForWork(draft)) {
    return false
  }
  const state = read({ channel, threadTs, ts: [ts, ...(draft.more ?? [])], at })
  if (!state?.handled || state.waiting) {
    return false
  }
  // Why the DM lines too: a question the owner typed himself is not in our records.
  const ours = talk
    .filter((line) => line.mine && line.at < at && (line.root === threadTs || line.ts === threadTs))
    .toSorted((a, b) => a.at - b.at)
    .at(-1)
  return ![state.ours, ours?.text].some((text) => !!text && asks(text))
}

/** Every reply of a poll, with `noStart` decided anew: a saved card's part may carry an older answer. */
export function hqAdmitReplies(
  drafts: readonly HqIntakeDraft[],
  facts: {
    /** The messages as read: folding takes the DM lines off them. */
    seen: readonly HqIntakeDraft[]
    /** The owner's mark stands over the rule. */
    marked: ReadonlySet<string>
    threadState?: (input: RouterThreadLookup) => RouterThreadState | null
  }
): HqIntakeDraft[] {
  const { marked, threadState } = facts
  const talks = new Map(facts.seen.map(({ channel, talk }) => [talk ? channel : '', talk]))
  return drafts.map(({ noStart: _before, ...draft }) =>
    threadState &&
    !marked.has(hqIntakeKey(draft)) &&
    startsNoChat(draft, threadState, talks.get(draft.channel))
      ? { ...draft, noStart: true as const }
      : draft
  )
}
