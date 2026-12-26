// Custom build (hq-request-ledger): the owner's DMs and the threads he takes part in, read straight
// from Slack with his token every half minute and put into the request ledger — the reading the scout
// session did every 15 minutes with a large model. A small model looks once at each new conversation
// (project, whose move, gist); everything after that is the ledger's own ladder.
import { hqReaderInterval } from './hq-reader-interval'
import { hqReaderPass, hqReadRetry, type HqReaderHealth } from './hq-reader-outage'
import type { HqLedgerResult, HqLedgerSignal } from '../../shared/hq-ledger'
import { slackMessageForOwner } from '../../shared/hq-reply-addressee'
import type { HqLedgerGuess } from '../orca-plus/pulse/pulse-ledger'
import { createDebouncedSingleFlight } from '../orca-plus/debounced-single-flight'
import {
  contextOf,
  withWholeThreads,
  type HqSlackLedgerContextLine,
  type HqSlackThreadQueue
} from './hq-slack-ledger-context'
import { claudeBackgroundAllows } from '../claude-limit-guard/claude-background-gate'

export type { HqSlackLedgerContextLine } from './hq-slack-ledger-context'

// Why half a minute: a message should be in its conversation within a minute (plan 19.8).
export const HQ_SLACK_LEDGER_POLL_MS = 30_000
const FIRST_POLL_MS = 25_000
/** Why: on start it catches up on the last day; ingest is idempotent per message. */
const CATCH_UP_MS = 24 * 60 * 60_000
/** Why: Slack's search index can lag a little; re-reading a few minutes costs nothing. */
const OVERLAP_MS = 5 * 60_000
/** Why: a burst of new talks must not hold the pass on the model; the rest wait for the next pass. */
const GUESSES_PER_PASS = 5
/** A pass this long after the last good one is catching up (no network, the Mac asleep, a restart). */
const GAP_MS = 3 * HQ_SLACK_LEDGER_POLL_MS

/** One message from Slack's search over the owner's DMs and threads. */
export type HqSlackLedgerMessage = {
  channel: string
  ts: string
  /** The thread it lives in; null for a top-level line. */
  threadTs: string | null
  user: string | null
  /** Plain text, links and mentions made readable. */
  text: string
  /** What was heard in a message that is all voice; its `text` is empty. */
  voice?: string
  /** Slack's markup, for whom it mentions. */
  rawText: string
  permalink: string | null
  /** A DM or a group DM. */
  dm: boolean
  bot: boolean
}

export type HqSlackLedgerReadApi = {
  owner: string
  captureIncoming?: (signal: HqLedgerSignal, conversation: string) => void
  /** Messages in the owner's DMs and threads since `since` (ms), newest first. */
  withOwner: (since: number) => Promise<HqSlackLedgerMessage[]>
  /** Why the last `withOwner` is incomplete: one of its searches failed; null when it read all. */
  missed?: () => unknown
  name: (userId: string) => Promise<string>
  /** Custom build (hq-ledger-context): a thread whole, root first. */
  thread?: (channel: string, threadTs: string, dm: boolean) => Promise<HqSlackLedgerMessage[]>
  /** Custom build (ship review 09.12): a thread's texts, root first, whole in one page and with no lookup
   *  after Slack's reply, and the texts of `markedTs` in their order (Codex r2 on #172: what a send
   *  forwards); null when it runs past one page or lacks any of `markedTs`. */
  threadTextsComplete?: (
    channel: string,
    threadTs: string,
    markedTs?: readonly string[]
  ) => Promise<{ texts: string[]; marked: string[] } | null>
  /** Custom build (hq-ledger-context): up to `limit` DM lines before `beforeTs`, not older than
   *  `since` (ms), oldest first. */
  dmBefore?: (
    channel: string,
    beforeTs: string,
    since: number,
    limit: number
  ) => Promise<HqSlackLedgerMessage[]>
}

export type HqSlackLedgerDeps = {
  enabled: () => boolean
  /** Null when no reader token is saved. */
  read: <T>(run: (api: HqSlackLedgerReadApi) => Promise<T>) => Promise<T | null>
  ingest: (signal: HqLedgerSignal) => HqLedgerResult
  lastDirection: (key: string) => 'in' | 'out' | null
  /** The small model on a new conversation's first message; null when it could not say. */
  guess: (
    message: HqSlackLedgerMessage,
    author: string | null,
    fromOwner: boolean,
    context: readonly HqSlackLedgerContextLine[]
  ) => Promise<HqLedgerGuess | null>
  setGuess: (conversationId: string, guess: HqLedgerGuess) => void
  now: () => number
  /** Custom build (hq-ledger-answers): the ledger's own answers to waitings, in shadow. */
  answers?: {
    seenSlack: (message: HqSlackLedgerMessage, owner: string) => void
    judge: () => Promise<number>
  }
}

export type HqSlackLedgerState = {
  cursor: number
  /** Why the last pass was incomplete; its cursor stayed. */
  missed?: unknown
  /** Seconds from a message to its conversation, for the day's parity line. */
  delays: number[]
  /** Custom build (hq-ledger-parity, plan 20.9): the slowest of them, by place, so a late one is found. */
  slowest?: { seconds: number; id: string } | null
  /** When the last pass read Slack. */
  passAt?: number
  /** Seconds without a pass before a catch-up that read something; its messages are not delays. */
  gaps?: number[]
  /** Custom build (hq-ledger-context): threads read whole and threads still owed a read. */
  threads?: HqSlackThreadQueue
}

/** The ledger signal of one Slack message; null for bots and system lines. */
export function hqLedgerSignalOfSlack(
  message: HqSlackLedgerMessage,
  owner: string,
  author: string | null,
  lastDirection: 'in' | 'out' | null
): HqLedgerSignal | null {
  if (message.bot || !message.user) {
    return null
  }
  const fromOwner = message.user === owner
  const mentionsOwner = message.rawText.includes(`<@${owner}`)
  // Why: in a channel thread only what is said to the owner is his move — he is mentioned, or someone
  // answers him (he wrote last) without turning to another person.
  const forOwner =
    !fromOwner &&
    (message.dm ||
      mentionsOwner ||
      (lastDirection === 'out' && slackMessageForOwner(message.rawText, owner)))
  const line = message.text.replace(/\s+/g, ' ').trim()
  return {
    key: `slack:${message.channel}:${message.threadTs ?? message.ts}`,
    ts: message.ts,
    at: Math.round(Number(message.ts) * 1000),
    author,
    authorId: message.user,
    fromOwner,
    text: message.text,
    link: message.permalink,
    reader: 'slack-api',
    forOwner,
    project: null,
    title: line.length > 100 ? `${line.slice(0, 99)}…` : line || '(no text)'
  }
}

/** One pass: new messages into the ledger, a guess for each new conversation. Returns the next state. */
export async function runHqSlackLedgerReader(
  deps: HqSlackLedgerDeps,
  state: HqSlackLedgerState
): Promise<HqSlackLedgerState> {
  const now = deps.now()
  const since = Math.max(state.cursor - OVERLAP_MS, now - CATCH_UP_MS)
  const read = await deps.read(async (api) => {
    const found = await api.withOwner(since)
    const missed = api.missed?.() ?? null
    const names = new Map<string, string>()
    const nameOf = async (user: string): Promise<string> => {
      if (!names.has(user)) {
        names.set(user, await api.name(user))
      }
      return names.get(user) ?? user
    }
    const { messages, threads, fetched, queue } = await withWholeThreads(
      api,
      found,
      state.threads ?? { read: [], pending: [] }
    )
    const fresh: {
      message: HqSlackLedgerMessage
      author: string | null
      fromOwner: boolean
      result: HqLedgerResult
      /** When it reached the ledger — the delay ends here, not after the model's guesses. */
      ingestedAt: number
      /** It was the owner's when said: his own, said to him, or in a talk he was already in. */
      owned: boolean
      context?: HqSlackLedgerContextLine[]
    }[] = []
    let cursor = state.cursor
    const roots = new Set(
      messages.flatMap((message) =>
        message.threadTs && message.threadTs !== message.ts
          ? [`${message.channel}:${message.threadTs}`]
          : []
      )
    )
    // Why oldest first: the ledger's ladder needs the owner's line before the answer to it.
    for (const message of [...messages].sort((a, b) => Number(a.ts) - Number(b.ts))) {
      deps.answers?.seenSlack(message, api.owner)
      const key = `slack:${message.channel}:${message.threadTs ?? message.ts}`
      const last = deps.lastDirection(key)
      // Why: a top-level channel line is a talk only once a thread grows under it or it @mentions
      // the owner; his own posts to channels are not conversations.
      if (
        !message.dm &&
        !message.threadTs &&
        last === null &&
        !roots.has(`${message.channel}:${message.ts}`) &&
        !(message.user !== api.owner && message.rawText.includes(`<@${api.owner}`))
      ) {
        continue
      }
      const user = message.user
      const author = user ? await nameOf(user) : null
      const signal = hqLedgerSignalOfSlack(message, api.owner, author, last)
      if (!signal) {
        continue
      }
      const result = deps.ingest(signal)
      api.captureIncoming?.(signal, result.conversationId)
      cursor = Math.max(cursor, signal.at)
      if (result.added) {
        fresh.push({
          message,
          author,
          fromOwner: signal.fromOwner,
          result,
          ingestedAt: deps.now(),
          owned: signal.fromOwner || signal.forOwner || last !== null
        })
      }
    }
    // Custom build (hq-ledger-context): what the model reads beside a new talk's first message.
    let wanted = 0
    for (const item of fresh) {
      if (
        (item.result.step === 'new' || item.result.step === 'owner') &&
        wanted < GUESSES_PER_PASS
      ) {
        wanted += 1
        item.context = await contextOf(api, item.message, threads, nameOf)
      }
    }
    // Why held: the search that failed may hold older messages than the newest the other one found.
    return { fresh, cursor: missed ? state.cursor : cursor, fetched, queue, missed }
  })
  if (!read) {
    return { ...state, missed: undefined }
  }
  const delays = [...state.delays]
  const gaps = [...(state.gaps ?? [])]
  // Why (31.10): a day without DNS read as a median delay of 2.5 h; a catch-up is a gap, not a delay.
  const gap = state.passAt ? now - state.passAt : 0
  if (gap > GAP_MS && read.fresh.length > 0) {
    gaps.push(Math.round(gap / 1000))
  }
  let slowest = state.slowest ?? null
  let guessed = 0
  for (const { message, author, fromOwner, result, context, ingestedAt, owned } of read.fresh) {
    // Why not on the first pass: catching up on a day would read as a day's delay. A thread's older
    // lines read whole are not late either. Custom build (hq-ledger-parity, 03.11): nor a line said
    // before the owner was in the talk — search finds a thread's earlier lines once he joins it.
    if (
      state.cursor > 0 &&
      gap <= GAP_MS &&
      owned &&
      !read.fetched.has(`${message.channel}:${message.ts}`)
    ) {
      const seconds = Math.max(0, Math.round((ingestedAt - Number(message.ts) * 1000) / 1000))
      delays.push(seconds)
      if (!slowest || seconds > slowest.seconds) {
        slowest = { seconds, id: `${message.channel}:${message.ts}` }
      }
    }
    if ((result.step === 'new' || result.step === 'owner') && guessed < GUESSES_PER_PASS) {
      guessed += 1
      const guess = await deps.guess(message, author, fromOwner, context ?? []).catch(() => null)
      if (guess) {
        deps.setGuess(result.conversationId, guess)
      }
    }
  }
  return {
    cursor: Math.max(read.cursor, state.cursor),
    delays: delays.slice(-500),
    slowest,
    passAt: now,
    gaps: gaps.slice(-50),
    threads: read.queue,
    ...(read.missed ? { missed: read.missed } : {})
  }
}

export function startHqSlackLedgerReader(
  deps: HqSlackLedgerDeps,
  health: HqReaderHealth
): {
  stop: () => void
  delays: () => {
    delays: number[]
    gaps: number[]
    slowest: { seconds: number; id: string } | null
  }
} {
  let state: HqSlackLedgerState = { cursor: 0, delays: [] }
  let stopped = false
  const flight = createDebouncedSingleFlight(
    async () => {
      if (deps.enabled() && claudeBackgroundAllows('Slack ledger')) {
        const retry = hqReadRetry(() => !stopped)
        await hqReaderPass(
          health,
          async () => {
            state = await runHqSlackLedgerReader(
              {
                ...deps,
                read: (run) => deps.read((api) => run({ ...api, withOwner: retry(api.withOwner) }))
              },
              state
            )
            if (state.missed) {
              throw state.missed
            }
          },
          () => stopped
        )
        // Why after the pass: a burst is judged on what this pass read. A failure is the shadow's own,
        // not «Slack not read», and keeps the reader going.
        await deps.answers
          ?.judge()
          .catch((error: unknown) => console.warn('[hq-ledger-answers] judge failed:', error))
      }
    },
    health.failed,
    FIRST_POLL_MS
  )
  const stopInterval = hqReaderInterval(() => void flight.runNow(), HQ_SLACK_LEDGER_POLL_MS)
  flight.schedule()
  return {
    stop: () => {
      stopped = true
      stopInterval()
      flight.dispose()
    },
    delays: () => {
      const taken = { delays: state.delays, gaps: state.gaps ?? [], slowest: state.slowest ?? null }
      state = { ...state, delays: [], gaps: [], slowest: null }
      return taken
    }
  }
}
