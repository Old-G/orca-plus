// Custom build (router v3 T2, owner 03.12): what a Router card shows once its message is someone's work.
// A5 — a card the router sent by itself closes by itself when the chat finished its turn on it without
// «не моё»: no «OK» to press (03.12 12:42: the chat was done at 12:45, the card kept asking). A2 — a 👾
// on a message a chat already has (the router's own send, or a message of the same series as an answer
// already passed to its waiting's chat) raises «Already in work», not a card that sends it again.
import {
  HQ_ROUTER_NOT_MINE_WINDOW_MS,
  hqRouterMessageRef,
  hqRouterNotMine,
  hqRouterNotMineRef,
  type HqIntakeSent
} from '../../shared/hq-router-send-first'
import { hqIntakeBellItem, readHqIntake, type HqIntake } from '../../shared/hq-slack-intake'
import type { HqIntakeTaken } from '../../shared/hq-router-send-first'
import type { HqIntakeAnswer } from './hq-intake-answers'
import { hqRouterLogKey } from './hq-intake-close-route'
import type { HqRouterFinishedTurn, HqRouterSend } from './hq-router-send-first'
import type { HqIntakeDraft } from './hq-slack-intake-suggest'

/** A chat counts as done with a message once it stayed idle this long after its last turn — the gap
 *  between a finished turn and the next queued one starting is shorter. */
export const HQ_ROUTER_IDLE_GRACE_MS = 60_000
/** Messages of one person in one thread or DM this close together are one series (owner 03.12). */
export const HQ_ROUTER_TAKEN_SERIES_MS = 10 * 60_000
const REPORT_MAX = 200

export type HqRouterSentState =
  | { state: 'working' }
  | { state: 'refused' }
  | { state: 'done'; at: number; report: string }

/** The first non-empty line of a chat's turn, clipped, for the card and the Done line. */
export function hqRouterReportLine(text: string | null | undefined): string {
  const first =
    (text ?? '')
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? ''
  return first.length > REPORT_MAX ? `${first.slice(0, REPORT_MAX - 1)}…` : first
}

/**
 * Where a message the router sent stands: `refused` when the chat's «не моё» answers it (its #ref names
 * it, or the router sent that chat nothing newer), `done` once the chat finished a turn after the send
 * and has stayed idle since — a queue ahead of it, or behind it, has run out, so the chat had its turn
 * on it (Codex 03.12: a «busy at the send» flag missed a second queued turn) — else `working`.
 */
export function hqRouterSentState(
  sent: HqIntakeSent,
  key: string,
  turns: readonly HqRouterFinishedTurn[],
  opts: {
    lastSendTo: (chat: string, at: number) => string | null
    busy: boolean
    now: number
  }
): HqRouterSentState {
  const ref = hqRouterMessageRef(key)
  const after = turns
    .filter((turn) => turn.chat === sent.chat && turn.at > sent.at)
    .sort((a, b) => a.at - b.at)
  const refused = after.some((turn) => {
    if (hqRouterNotMine(turn.text) === null) {
      return false
    }
    const named = hqRouterNotMineRef(turn.text)
    // Why (Codex 03.12): a refusal naming this message counts however late it came.
    if (named !== null) {
      return named === ref
    }
    if (turn.at - sent.at > HQ_ROUTER_NOT_MINE_WINDOW_MS) {
      return false
    }
    const last = opts.lastSendTo(turn.chat, turn.at)
    return last === null || last === key
  })
  if (refused) {
    return { state: 'refused' }
  }
  const latest = after.at(-1)
  if (!latest || opts.busy || opts.now - latest.at < HQ_ROUTER_IDLE_GRACE_MS) {
    return { state: 'working' }
  }
  // Why the first non-refusal turn: with no queue ahead it is the one on this message.
  const answer = after.find((turn) => hqRouterNotMine(turn.text) === null) ?? latest
  return { state: 'done', at: latest.at, report: hqRouterReportLine(answer.text) }
}

export type HqRouterSettleDeps = {
  finishedTurns: (since: number) => readonly HqRouterFinishedTurn[]
  lastSendTo: (chat: string, at: number) => string | null
  /** The chat is mid-turn or has turns queued now. */
  busy?: (chat: string) => boolean
  now: () => number
}

/**
 * A5: the open cards the router sent by itself whose chat is done with them — each comes back with
 * `sent.done`, for the poll to save in place and then close (the settle of an auto-send). A card the
 * owner handled, or one the chats refused, is left alone.
 */
export function hqRouterSettleDone(
  cards: ReadonlyMap<string, HqIntake>,
  handled: ReadonlySet<string>,
  deps: HqRouterSettleDeps
): [string, HqIntake][] {
  const open = [...cards].filter(
    ([key, card]) =>
      !handled.has(key) && card.sent && !card.sent.done && !card.taken && !card.deliveryPending
  )
  if (open.length === 0) {
    return []
  }
  const since = Math.min(...open.map(([, card]) => card.sent?.at ?? 0))
  const turns = deps.finishedTurns(since)
  const now = deps.now()
  const done: [string, HqIntake][] = []
  for (const [key, card] of open) {
    const sent = card.sent
    if (!sent) {
      continue
    }
    const state = hqRouterSentState(sent, hqRouterLogKey(card), turns, {
      lastSendTo: deps.lastSendTo,
      busy: deps.busy?.(sent.chat) ?? false,
      now
    })
    if (state.state === 'done') {
      done.push([key, { ...card, sent: { ...sent, done: { at: state.at, report: state.report } } }])
    }
  }
  return done
}

/** The poll's part of A5: each done card goes back in place (saved over the old one) and is returned for
 *  the settle that closes it after the sync. */
export function hqRouterCloseDone(
  cards: Map<string, HqIntake>,
  handled: ReadonlySet<string>,
  upgraded: Set<string>,
  deps: HqRouterSettleDeps | undefined,
  noteMark?: (key: string, outcome: string) => void
): [string, HqIntake][] {
  const done = deps ? hqRouterSettleDone(cards, handled, deps) : []
  for (const [key, card] of done) {
    cards.set(key, card)
    upgraded.add(key)
    noteMark?.(key, `done → ${card.sent?.chat ?? ''}`)
  }
  return done
}

const savedOf = (card: HqIntake | null) => JSON.stringify({ ...card, deliveryPending: undefined })

/** The sync saved this done card. It skips a row that changed meanwhile, and that row's news must stay
 *  up, as must a send that began meanwhile. `payload`: the row after the sync. */
export function hqRouterDoneSaved(card: HqIntake, payload: string | null | undefined): boolean {
  const live = readHqIntake(payload ?? null)
  return (
    !!live &&
    (!live.deliveryPending || !!card.deliveryPending) &&
    savedOf(live) === savedOf(readHqIntake(hqIntakeBellItem(card).refId ?? null))
  )
}

/** What A2 reads to tell a message a chat already has. */
export type HqRouterTakenDeps = {
  /** Every send of this message the router made by itself (router_sends). */
  sends: (key: string) => readonly HqRouterSend[]
  /** Slack answers to waitings, recent. */
  answers: readonly HqIntakeAnswer[]
  /** The chat a waiting's answer went to and when, once it was passed; null while it was not. */
  passedTo: (waitingId: string) => { chat: string; at: number } | null
  /** The chat's name and its last report line, for the card. */
  chatInfo: (chat: string) => { title: string | null; report: string | null }
  seriesMs?: number
}

/**
 * A2: the chat that already has this 👾'd message — the router's own live send of it, else an answer of
 * the same series (same person, same DM or group, within the series window) already passed to its
 * waiting's chat. Null when no chat has it: the 👾 is routed as before.
 */
export function hqRouterTakenBy(
  draft: HqIntakeDraft,
  deps: HqRouterTakenDeps
): HqIntakeTaken | null {
  const own = deps.sends(hqRouterLogKey(draft)).findLast((send) => send.refusedAt === null)
  const series = deps.seriesMs ?? HQ_ROUTER_TAKEN_SERIES_MS
  const passed = own
    ? { chat: own.chat, at: own.at }
    : (deps.answers
        .filter(
          (answer) =>
            !!answer.waitingId &&
            answer.ts !== draft.ts &&
            // Why (Codex 03.12): a waiting recorded with no place has a null channel; the DM still ties it.
            (answer.channel === draft.channel ||
              (answer.channel === null && draft.venue === 'dm')) &&
            !!draft.authorSlackId &&
            answer.authorSlackId === draft.authorSlackId &&
            Math.abs(answer.at - draft.at) <= series &&
            // Why: a series is one DM; a channel answer does not say its thread, so it is never one.
            draft.venue !== 'channel' &&
            sameDmThread(answer, draft)
        )
        .sort((a, b) => Math.abs(a.at - draft.at) - Math.abs(b.at - draft.at))
        .map((answer) => deps.passedTo(answer.waitingId ?? ''))
        .find((hit) => hit !== null) ?? null)
  if (!passed) {
    return null
  }
  const info = deps.chatInfo(passed.chat)
  return { chat: passed.chat, title: info.title, at: passed.at, report: info.report }
}

/** Router v3 T2b (Codex 03.12): two asks in two threads of one DM are two requests. Only two different
 *  threads part them: the top level (a thread's root too) goes with any thread — an answer can span both,
 *  and its link names only its newest message. An answer whose thread is not known is the same, as before. */
function sameDmThread(answer: HqIntakeAnswer, draft: HqIntakeDraft): boolean {
  const answerThread = answer.threadTs && answer.threadTs !== answer.ts ? answer.threadTs : null
  const draftThread = draft.threadTs && draft.threadTs !== draft.ts ? draft.threadTs : null
  return answerThread === null || draftThread === null || answerThread === draftThread
}

/** A2: the «Already in work» card for a 👾'd message a chat has — no route, so nothing sends it. */
export function hqRouterTakenCard(
  draft: HqIntakeDraft,
  guess: Pick<HqIntake, 'repoId' | 'project' | 'summary'>,
  taken: HqIntakeTaken
): HqIntake {
  const { via: _via, ...rest } = draft
  // Why (Codex 03.12): only the guess's fields — a saved mention card passed as the guess keeps `via`.
  return { ...rest, repoId: guess.repoId, project: guess.project, summary: guess.summary, taken }
}
