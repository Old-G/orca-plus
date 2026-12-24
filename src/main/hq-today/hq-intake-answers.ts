// Custom build (hq-intake-one-card, T7): which Slack messages are a person's answer to a waiting — the
// answer's own card (REPLY) stands for them, so they raise no second «To work».
import { hqRouterMayForward } from './hq-router-mode'
import { hqReplySpeech } from '../../shared/hq-waiting-intent'
import { hqIntakeKey } from '../../shared/hq-slack-intake'
import { hqRouterByHand } from './hq-router-mode'
import type { HqIntakeDraft } from './hq-slack-intake-suggest'

const ANSWER_SPAN_MS = 15 * 60_000

/** A Slack answer to a waiting: its card is the answer's, not a second «To work». `channel` is null
 *  when the question was recorded with no place; `ts` is the answer's own Slack ts. */
export type HqIntakeAnswer = {
  channel: string | null
  authorSlackId: string | null
  at: number
  ts?: string | null
  /** Members or previously accepted parts suppress only the matching direct message. */
  parts?: readonly string[]
  /** Router v2 T7: the waiting this answers, so a 👾 on the answer can pass it to its chat. */
  waitingId?: string
  /** Router v3 T2b: the thread the answer is in, null at the top level; undefined when not known. */
  threadTs?: string | null
}

/** Router v3 T2b: the thread of an answer from its Slack link — a reply's link names `thread_ts`, a
 *  top-level message's does not; undefined with no link. */
export function hqAnswerThreadOf(link: string | null | undefined): string | null | undefined {
  if (!link) {
    return undefined
  }
  return /[?&]thread_ts=(\d+\.\d+)/.exec(link)?.[1] ?? null
}

/** The answer that is this very Slack message, by its own ts (the channel too when the waiting
 *  names one). */
export function hqAnswerOfMessage(
  draft: HqIntakeDraft,
  answers: readonly HqIntakeAnswer[]
): HqIntakeAnswer | null {
  return (
    answers.find(
      (answer) =>
        !!answer.ts &&
        (answer.ts === draft.ts || (draft.directRequest && answer.parts?.includes(draft.ts))) &&
        (!answer.authorSlackId || answer.authorSlackId === draft.authorSlackId) &&
        (!answer.channel || answer.channel === draft.channel)
    ) ?? null
  )
}

function isAnswerMessage(draft: HqIntakeDraft, answers: readonly HqIntakeAnswer[]): boolean {
  return hqAnswerOfMessage(draft, answers) !== null
}

export function answersWaiting(
  draft: HqIntakeDraft,
  answers: readonly HqIntakeAnswer[],
  { loose }: { loose: boolean } = { loose: true }
): boolean {
  if (isAnswerMessage(draft, answers)) {
    return true
  }
  // Why: a 👾 is a deliberate ask, so it yields to an answer only when it is that very message.
  return (
    loose &&
    hqReplySpeech(draft.text) !== 'question' &&
    answers.some(
      (answer) =>
        answer.channel === draft.channel &&
        (answer.threadTs === undefined || answer.threadTs === draft.threadTs) &&
        (answer.authorSlackId === null || answer.authorSlackId === draft.authorSlackId) &&
        draft.at >= answer.at - ANSWER_SPAN_MS &&
        draft.at <= answer.at + 2 * 60_000
    )
  )
}

/** Router v2 T7: the owner's 👾 on the answer itself is his «pass it on» — before, the mark gave way
 *  to the answer card and nothing went until he clicked it (28.11: a colleague's file sat there).
 *  Returns the ts of marked answers whose chat could not take them (closed): they are routed like
 *  any 👾 instead of waiting on the card.
 *  Fix 05.12 (owner: «роутер не отработал»): a 👾 on an answer Orca+ had already passed to its chat
 *  before the mark is routed like any 👾 too — once. A 👾 that passed the answer itself, or met a pass
 *  running at that moment, is settled in `answerMarks` and never routed; so is every such 👾 the first
 *  complete read finds (made before this record existed). Codex P1 05.12: one settled on a bound of its
 *  time alone is decided again when Slack's push brings the exact time. */
export async function hqPassMarkedAnswers(
  deps: {
    passAnswer?: HqPassAnswer
    noteMark?: (key: string, outcome: string) => void
    now: () => number
    /** Router v3 T1: the 🤖 on an answer passed to its waiting's chat. */
    taken?: (message: { channel: string; ts: string }, on: boolean) => void
    answerMarks?: HqAnswerMarks
    /** Fix 05.12 (Codex P1): when each 👾 was made, as far as the reads tell. */
    sightings?: HqMarkSightings
    /** Owner 09.12 (Codex): a chat already has this exact message — routed to «Already in work». */
    aiHas?: (draft: HqIntakeDraft) => boolean
  },
  drafts: readonly HqIntakeDraft[],
  answers: readonly HqIntakeAnswer[],
  windowMs: number,
  /** `full`: the regular read (all reaction pages it reads, even when Slack caps them), not a quick one
   *  — the first one starts the record. `toEnd`: it reached the owner's oldest reaction. `at`: when it
   *  began. `marked`: every mark it saw, when `drafts` leaves some out; `held`: keys of 👾 with no draft yet. */
  read: {
    full: boolean
    toEnd: boolean
    at: number
    marked?: readonly HqIntakeDraft[]
    held?: readonly string[]
  } = { full: false, toEnd: false, at: 0 }
): Promise<Set<string>> {
  const toRoute = new Set<string>()
  const marks = deps.answerMarks
  const started = marks?.started() ?? false
  // Why (Codex P2 05.12): the timing is the 👾's — a 🆕-only message is no sighting of one.
  deps.sightings?.observe(
    [
      ...(read.marked ?? drafts)
        .filter((draft) => !draft.newMark || draft.intakeMark)
        .map((draft) => hqIntakeKey(draft)),
      ...(read.held ?? [])
    ],
    read.at,
    read.toEnd
  )
  for (const draft of drafts) {
    const answer = hqAnswerOfMessage(draft, answers)
    if (!answer?.waitingId || !deps.passAnswer || deps.now() - draft.at > windowMs) {
      continue
    }
    // Why: 🆕 asks for a new chat, whatever the message answers.
    if (draft.newMark) {
      toRoute.add(draft.ts)
      continue
    }
    const key = hqIntakeKey(draft)
    // Why (fix 05.12): a settled 👾 asks nothing more; a routed one stays a 👾 card with no second pass
    // try (each try writes a feed line).
    const known = marks?.of(key) ?? null
    if (known === 'routed') {
      toRoute.add(draft.ts)
      continue
    }
    // Why (Codex P1 05.12): a 👾 settled on a bound of its time is decided again, once, when Slack's
    // push brings the exact one after the read that settled it.
    const again = known === 'settled' && (deps.sightings?.recheck(key) ?? false)
    if (known === 'settled' && !again) {
      continue
    }
    if (deps.aiHas?.(draft)) {
      toRoute.add(draft.ts)
      continue
    }
    // Why: a 👾 is no press of a button — in Manual the answer stays on its own card.
    if (!hqRouterMayForward(draft.at)) {
      continue
    }
    // Why before the pass: a push landing while it runs must still find the 👾 doubted.
    const exact = deps.sightings?.exact(key) ?? false
    const pass = await deps
      .passAnswer(answer.waitingId, draft.ts, {
        channel: draft.channel,
        ts: draft.ts,
        threadTs: draft.threadTs,
        markedAfter: deps.sightings?.madeAfter(key) ?? null
      })
      .catch(() => 'failed' as const)
    // Why no record of the 👾: the answer's own card has it, and the owner passes it from there.
    if (pass === 'by-hand') {
      continue
    }
    if (pass === 'chat-closed' || pass === 'no-chat') {
      toRoute.add(draft.ts)
    }
    if (pass === 'passed') {
      deps.taken?.(draft, true)
    }
    // Why: this 👾 is answered by its own pass, or by the one running now (Pass in the card, the bell).
    if (pass === 'passed' || pass === 'gone') {
      marks?.mark(key, 'settled')
    }
    if (pass === 'gone' && !exact) {
      deps.sightings?.doubt(key)
    }
    if (pass === 'delivered') {
      if (!marks) {
        deps.noteMark?.(key, HQ_ANSWER_PASS_NOTE.gone)
        continue
      }
      // Why: with no record yet, a delivered answer's 👾 may be one that passed it before this fix —
      // unless Slack's push gave its exact time in this run (Codex P2 05.12): that 👾 is live.
      if (!started && !exact) {
        marks.mark(key, 'settled')
        deps.noteMark?.(key, 'answer passed before, 👾 made before the record')
        continue
      }
      if (again) {
        marks.correct(key)
      } else {
        marks.mark(key, 'routed')
      }
      toRoute.add(draft.ts)
    }
    deps.noteMark?.(
      key,
      again ? `${HQ_ANSWER_PASS_NOTE[pass]} (Slack's push, late)` : HQ_ANSWER_PASS_NOTE[pass]
    )
  }
  // Why full, not complete (Codex P1): Slack may never let a read reach its oldest reaction, and the
  // marks past the pages read are never read later either.
  if (marks && !started && read.full) {
    marks.start()
  }
  return toRoute
}

/** Fix 05.12 (Codex P1): when a 👾 was made. Exact from Slack's push; else a lower bound — a mark the last
 *  read to the end lacked was made after that read began. Any other read (quick, cut short, capped) proves no
 *  absence: the next one may go deeper, and a reaction taken off lifts older marks into its reach (24.12:
 *  51 decided cards came back). Null when neither tells: such a 👾 counts as old. */
export type HqMarkSightings = {
  observe: (keys: readonly string[], at: number, toEnd: boolean) => void
  pushed: (key: string, at: number | null) => void
  madeAfter: (key: string) => number | null
  /** True when `madeAfter` is Slack's own reaction time, not a bound. */
  exact: (key: string) => boolean
  /** Codex P1 05.12: a 👾 settled on a bound alone — the answer may have reached its chat after that
   *  bound yet before the 👾. Slack can list the mark before its push lands; `recheck` lets the push decide. */
  doubt: (key: string) => void
  /** True once for a doubted 👾 whose exact time has come since. */
  recheck: (key: string) => boolean
}

/** `takenOff`: a read to the end begun at `at` no longer has this 👾 (kept past a restart). */
export function hqMarkSightings(takenOff?: (key: string, at: number) => void): HqMarkSightings {
  let previous: { at: number; keys: Set<string> } | null = null
  const after = new Map<string, number | null>()
  const exact = new Map<string, number>()
  // Why in memory: a push lands seconds after its mark, so a restart in between is the rare loss — the
  // 👾 then stays settled, as before this fix.
  const doubted = new Set<string>()
  return {
    observe: (keys, at, toEnd) => {
      for (const key of keys) {
        if (!after.has(key)) {
          after.set(key, previous && !previous.keys.has(key) ? previous.at : null)
        }
      }
      if (toEnd) {
        previous = { at, keys: new Set(keys) }
        // Why: this read proves a 👾 not in it was taken off, so one put again gets a time of its own; a
        // push newer than the read is that new one already.
        for (const key of after.keys()) {
          if (!previous.keys.has(key)) {
            takenOff?.(key, at)
            after.delete(key)
          }
        }
        for (const [key, pushedAt] of exact) {
          if (pushedAt <= at && !previous.keys.has(key)) {
            exact.delete(key)
          }
        }
      }
    },
    pushed: (key, at) => {
      if (at !== null) {
        // Why: in Manual a 👾 put again on a settled answer asks for its card back; the first push after a
        // restart may be such a one, and its time against the answer's closing tells.
        if (at > (exact.get(key) ?? 0) && hqRouterByHand()) {
          doubted.add(key)
        }
        exact.set(key, at)
      }
    },
    madeAfter: (key) => exact.get(key) ?? after.get(key) ?? null,
    exact: (key) => exact.has(key),
    doubt: (key) => void doubted.add(key),
    recheck: (key) => exact.has(key) && doubted.delete(key)
  }
}

/** Fix 05.12: what became of each 👾 on an answer (persisted, so a restart neither re-routes nor loses one). */
export type HqAnswerMarkState = 'settled' | 'routed'

export type HqAnswerMarks = {
  /** `settled`: a pass answered the 👾, never routed; `routed`: passed before the 👾, routed as one. */
  of: (key: string) => HqAnswerMarkState | null
  /** The first state stays. */
  mark: (key: string, state: HqAnswerMarkState) => void
  /** Codex P1 05.12: a 👾 settled on a bound of its time turned out made after the answer's delivery. */
  correct: (key: string) => void
  /** False until the first complete read has settled the 👾s made before the record existed. */
  started: () => boolean
  start: () => void
}

/** `gone`: not passable now (a pass of it is running, or a newer answer took its place); `delivered`
 *  (fix 05.12): the answer already reached its chat before this call. `by-hand`: the router mode leaves it
 *  on its card. */
export type HqAnswerPass =
  | 'passed'
  | 'delivered'
  | 'gone'
  | 'chat-closed'
  | 'no-chat'
  | 'failed'
  | 'by-hand'

/** Passes a marked answer to its waiting's chat; `place` is the marked message (R5a: its ✅ and thanks). */
export type HqPassAnswer = (
  waitingId: string,
  replyTs: string,
  place?: {
    channel: string
    ts: string
    threadTs: string | null
    /** Fix 05.12 (Codex P1): the 👾 was made after this time (ms); null when not known. */
    markedAfter?: number | null
  }
) => Promise<HqAnswerPass>

const HQ_ANSWER_PASS_NOTE: Record<HqAnswerPass, string> = {
  passed: 'answer passed to the waiting chat',
  gone: 'answer passed before',
  delivered: 'answer passed before the 👾, routed as a 👾',
  'chat-closed': 'answer: the waiting chat is closed, routed instead',
  'no-chat': 'answer: the waiting has no chat, routed instead',
  failed: 'answer not passed (error)',
  'by-hand': 'answer left on its card by the router mode'
}
