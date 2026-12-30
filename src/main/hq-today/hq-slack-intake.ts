import { hqRouterByHand, hqRouterMaySend } from './hq-router-mode'
import { holdIntake } from './hq-incoming-hold'
// Custom build (hq-slack-intake): Slack messages the owner marked with 👾, read with his own token every
// half minute and raised as «To work» in the bell. Removing the reaction closes one still open; one he
// already sent on or skipped never comes back. Custom build (hq-slack-mentions): messages that @mention
// him are raised the same way and stay until he handles them.
/* eslint-disable max-lines -- Why: router v3 T1 (🤖, series) and T2 («Already in work», self-closing sent card) add to a file at the limit; split the poll loop when it next grows */
import { hqCaseApart } from './hq-one-case-card'
import { hqOnePerCase, type HqCaseModel } from './hq-one-case-pass'
import type { HqDmTalkStore } from './hq-dm-owner-talk-store'
import { hqTriageCandidate } from './hq-router-triage'
import { prepareDirectRequests } from './hq-slack-request-follow-up'
import { hqIsExternalChannel } from '../../shared/hq-intake-external'
import { hqWordsToSend } from '../../shared/hq-meeting-summary'
import { hqAnsweredNews } from '../../shared/hq-answered-by-hand'
import { hqCaseNews } from '../../shared/hq-one-case-news'
import {
  hqReadRequests,
  hqDirectVersion,
  hqDirectCard,
  hqDmBurstWithout,
  saveUnmarkedRequests
} from './hq-slack-request-cards'
import { hqRouteNewMark, hqRouterRefs, type HqRoute } from '../../shared/hq-router'
import {
  HQ_INTAKE_KIND,
  HQ_ROUTER_KEY_PREFIX,
  HQ_INTAKE_TEXT_MAX,
  hqIntakeBellItem,
  hqIntakeKey,
  readHqIntake,
  type HqIntake
} from '../../shared/hq-slack-intake'
import type { HqIntakeTaken } from '../../shared/hq-router-send-first'
import type { HqIntakeReopen } from './hq-intake-reopen'
import type { PulseBellInput } from '../../shared/pulse-bell'
import { INBOX_GONE_ACTION } from '../orca-plus/pulse/pulse-inbox'
import type { HqIntakeDraft, HqIntakeGuess } from './hq-slack-intake-suggest'
import {
  answersWaiting,
  hqPassMarkedAnswers,
  type HqAnswerMarks,
  type HqMarkSightings,
  type HqPassAnswer,
  type HqIntakeAnswer
} from './hq-intake-answers'
import { routeToWorkCards, type HqCardRouteDeps } from './hq-card-route'
import { applySendFirst, type HqRouterSendFirstDeps } from './hq-router-send-first'
import {
  HQ_ROUTER_SERIES_MINUTES,
  hqIntakeSameSeries,
  hqRouterSeriesRoute,
  hqRouterFollowSeries,
  type HqRouterTaken
} from './hq-router-taken'
import { hqKeepLiveAiCards } from './hq-ai-marks-card'
import type { HqDmWaiting } from './hq-dm-waiting'
import { hqRouterLogKey } from './hq-intake-close-route'
import type {
  RouterThreadLookup,
  RouterThreadState
} from '../orca-plus/pulse/pulse-router-thread-state'
import { hqRouterCloseDone, hqRouterDoneSaved, hqRouterTakenCard } from './hq-router-card-state'
import { hqRouterNoteOnce } from './hq-router-quiet-note'
import { hqMarkBefore } from './hq-intake-decided-burst'

// Why: a mark older than this is an old reaction found on the first run, not a new request.
export const HQ_INTAKE_WINDOW_MS = 7 * 24 * 60 * 60_000
// Why: a mention older than this on a look is history (Orca+ was off), left to the Slack scout.
export const HQ_MENTION_FRESH_MS = 2 * 60 * 60_000

export type HqIntakeReadApi = {
  /** The owner's 👾-marked messages, newest first; `complete` is false when older reactions went unread.
   *  `quick` (router v2 T7): only his newest reactions, for a mark Slack just pushed. `held`: keys of 👾 left
   *  out of `drafts` until their voice has words (`complete` is false then); `toEnd`: every reaction was read. */
  marked: (opts?: { quick?: boolean }) => Promise<{
    drafts: HqIntakeDraft[]
    complete: boolean
    held?: readonly string[]
    toEnd?: boolean
  }>
  /** Messages since `since` (ms) that @mention the owner, newest first. */
  mentioned: (since: number) => Promise<HqIntakeDraft[]>
}

// Custom build (hq-intake-one-card): a person's messages this close together in one thread are one
// request, and a message that answered a waiting already has its card (26.10: three cards for one).
export const HQ_INTAKE_BURST_MS = 10 * 60_000

function sameBurst(card: HqIntake, draft: HqIntakeDraft): boolean {
  return (
    card.via === 'mention' &&
    draft.via === 'mention' &&
    card.channel === draft.channel &&
    card.threadTs === draft.threadTs &&
    card.authorSlackId !== null &&
    card.authorSlackId === draft.authorSlackId &&
    draft.at >= card.at &&
    draft.at - (card.lastAt ?? card.at) <= HQ_INTAKE_BURST_MS
  )
}

function folded({ noStart, ...card }: HqIntake, draft: HqIntakeDraft): HqIntake {
  return {
    ...card,
    ...(noStart && draft.noStart ? { noStart } : {}),
    text: `${card.text}\n${draft.text}`.slice(0, HQ_INTAKE_TEXT_MAX),
    links: [...new Set([...card.links, ...draft.links])],
    files: [...new Set([...card.files, ...draft.files])],
    more: [...(card.more ?? []), draft.ts],
    lastAt: Math.max(card.lastAt ?? card.at, draft.at),
    ...handOf(card, draft)
  }
}

/** A card that holds anything from Manual stays the owner's to send. */
function handOf(...from: readonly ({ byHand?: true } | null | undefined)[]): { byHand?: true } {
  return from.some((one) => one?.byHand) ? { byHand: true } : {}
}

export type HqSlackIntakeDeps = {
  pendingTurn?: (card: HqIntake) => boolean
  /** Null when no reader token is saved. */
  read: <T>(run: (api: HqIntakeReadApi) => Promise<T>) => Promise<T | null>
  /** Bell items of this kind already raised (open or handled), by dedupe key. */
  raised: () => Map<string, string | null>
  /** Custom build (hq-intake-one-card): keys of raised items the owner already handled. */
  handled?: () => ReadonlySet<string>
  /** Router v3 T2b: of those, the ones the router closed by itself (`settle`), not the owner. */
  routerClosed?: () => ReadonlySet<string>
  /** Slack answers to waitings, recent. */
  answers?: () => readonly HqIntakeAnswer[]
  guess: (draft: HqIntakeDraft) => Promise<HqIntakeGuess>
  /** Custom build (hq-request-ledger): with the ledger on, its conversation cards — they take the
   *  place of the mention cards; null while it is off or in shadow. */
  ledgerCards?: () => HqIntake[] | null
  /** Direct requests are visible without a model or implicit handoff. */
  localRequests?: () => boolean
  dmWaitings?: () => HqDmWaiting[]
  ownerChoice?: (card: HqIntake) => string | null
  routeAllowed?: HqCardRouteDeps['routeAllowed']
  wakeDmAt?: (at: number) => void
  /** DM messages waiting while the owner talks there himself; kept across a restart. */
  ownerTalk?: (account: string) => HqDmTalkStore
  /** The second look at a person's new DM messages (hq-one-case): which matter each belongs to. */
  sameCase?: HqCaseModel
  /** The Slack account whose messages a poll reads now. */
  slackAccount?: () => string
  addDirect?: (card: HqIntake) => void
  searchFailed?: (error: unknown) => void
  skipMentions?: () => boolean
  /** The open rows as they are now; read once, before anything the poll decides from. */
  open?: () => ReadonlyMap<string, string | null>
  /** `seen`: that reading. A row that changed since is left for the next poll. */
  sync: (
    kind: string,
    items: readonly PulseBellInput[],
    seen?: ReadonlyMap<string, string | null>
  ) => void
  now: () => number
  /** Custom build (hq-router): where a new 👾 mark goes and why; absent while the router is off. */
  /** `mark`: a 👾 — the one draft whose route may send by itself (router v2 T4). */
  route?: (
    draft: HqIntakeDraft,
    opts?: { mark?: boolean; manual?: boolean }
  ) => Promise<HqRoute | null>
  /** Custom build (hq-router): the marks already there when the trial started (recorded from `current`
   *  on its first run); they are not raised. */
  routerPreTrial?: (current: readonly string[]) => ReadonlySet<string> | null
  /** Custom build (hq-router two marks): the 🆕 marks already there when it first ran (recorded from
   *  `current` on that run); they start no chat. */
  newMarkPreTrial?: (current: readonly string[]) => ReadonlySet<string> | null
  /** Custom build (hq-router): sends a card whose route is exact (a bound thread); true when it went. */
  autoSend?: (intake: HqIntake) => Promise<boolean>
  /** Custom build (hq-router): closes a card that was sent by itself, after it was raised. */
  settle?: (dedupeKey: string, intake: HqIntake) => void
  /** Manual: the owner's 👾, each made after its `after`, bring back cards closed before them. */
  reopen?: (marks: readonly HqIntakeReopen[]) => void
  /** Custom build (hq-router T1c): one line for each 👾 mark a poll saw and what became of it. */
  noteMark?: (key: string, outcome: string) => void
  /** Custom build (hq-router T7): what the router said about a card before (by the card's key) —
   *  `route` null when it found nothing; a card is routed once. */
  cardRoute?: HqCardRouteDeps['cardRoute']
  saveCardRoute?: HqCardRouteDeps['saveCardRoute']
  sendFirst?: HqRouterSendFirstDeps // router v2 T5: a 👾 sent to its pick at once, «не моё» passed on
  /** Router v2 T7 (owner 28.11): a 👾 on a person's answer to a waiting passes it to the waiting's
   *  chat, as the answer card's Pass does. */
  passAnswer?: HqPassAnswer
  /** Fix 05.12: what became of each 👾 on an answer — settled by a pass, or routed (passed before it). */
  answerMarks?: HqAnswerMarks
  sightings?: HqMarkSightings
  /** Router T8b: when the owner decided the card each folded message is in (hqBurstDecisions). */
  burstDecisions?: () => ReadonlyMap<string, number>
  /** Router T8b: when the chat that has this message finished it. */
  aiDoneAt?: (draft: HqIntakeDraft) => number | null
  /** Router T8b: when a pass first saw the 👾 on the message; null when it was taken off since. */
  markFirstSeen?: (draft: HqIntakeDraft) => number | null
  taken?: HqRouterTaken // router v3 T1: the 🤖 on a message a chat took by itself (auto, passed answer)
  seriesMs?: () => number // router v3 T1: one person's marks in a thread or DM this close (ms) are one
  /** Router v3 T2: the chat that already has a 👾'd message (null when none) — its card is «Already in work». */
  inWork?: (draft: HqIntakeDraft) => HqIntakeTaken | null
  /** Owner 09.12 (Codex): a chat already has this exact message (ai record) — no series follow or answer
   *  pass sends it again; it goes on to the «Already in work» check. */
  aiHas?: (draft: HqIntakeDraft) => boolean
  /** Router v4 T2: a 👾 or 🆕 the poll saw, for the chat event log (one per message). */
  markSeen?: (draft: HqIntakeDraft) => void
  /** Router T1: our records of the thread a reply came to; null when they could not be read. */
  threadState?: (input: RouterThreadLookup) => RouterThreadState | null
}

/** Custom build (hq-router T1c, 26.11): keys the owner handled. A card the bell closed by itself
 *  (`gone`: a poll stopped reporting it) was not handled — counting it left a 👾 on a
 *  message whose earlier card had gone unrouted for good. */
export function hqIntakeOwnerHandled(
  items: readonly { dedupeKey: string | null; doneAt: number | null; doneAction: string | null }[]
): Set<string> {
  return new Set(
    items.flatMap((item) =>
      item.dedupeKey && item.doneAt !== null && item.doneAction !== INBOX_GONE_ACTION
        ? [item.dedupeKey]
        : []
    )
  )
}

/** Router v3 T2b: the done action of a card the router closed by itself (`settle`). Why (Codex 03.12):
 *  its own marker — the owner's Send is `sent` too, and a later mark must not inherit a route he replaced. */
export const HQ_INTAKE_SETTLED_ACTION = 'router-sent'

/** Router v3 T2b: keys of cards the router closed by itself — `settle` marks them done as «sent».
 *  `settledBefore` (Codex 04.12): a plain `sent` from before `router-sent` is the router's when its saved
 *  evidence says so (see hqIntakeLegacyRouterClose); a manual Send is never. */
export function hqIntakeRouterClosed<
  T extends { dedupeKey: string | null; doneAt: number | null; doneAction: string | null }
>(items: readonly T[], settledBefore: (item: T) => boolean = () => false): Set<string> {
  return new Set(
    items.flatMap((item) =>
      item.dedupeKey &&
      item.doneAt !== null &&
      (item.doneAction === HQ_INTAKE_SETTLED_ACTION ||
        (item.doneAction === 'sent' && settledBefore(item)))
        ? [item.dedupeKey]
        : []
    )
  )
}

/** Codex 04.12: the old build's auto-close left `sent` — its card came back with `sent.done` (A5), or the
 *  router log settled it `auto` (no choice of the owner's logged before the close). `endedElsewhere`
 *  (Codex r3): the owner's reroute or cancel in the log outweighs a stale `sent.done`. */
export function hqIntakeLegacyRouterClose(
  intake: HqIntake | null,
  autoSettled: (logKey: string) => boolean,
  endedElsewhere: (logKey: string, chat: string) => boolean = () => false
): boolean {
  if (!intake) {
    return false
  }
  const key = hqRouterLogKey(intake)
  return autoSettled(key) || (!!intake.sent?.done && !endedElsewhere(key, intake.sent.chat))
}

/** Custom build (hq-router T1c, 26.11): a mention card still waiting with no route — the owner's 👾 on
 *  the same message (same key) is his ask to route it; before, the mark found the card and stopped. */
function routesMentionCard(
  deps: HqSlackIntakeDeps,
  card: HqIntake,
  key: string,
  handled: ReadonlySet<string>
): boolean {
  return (
    !!deps.route &&
    card.via === 'mention' &&
    !card.conversationId &&
    (!card.route || (card.directRequest === true && !card.sent && !card.taken)) &&
    !handled.has(key)
  )
}

/** Custom build (hq-router): a mark in the same thread as a card still waiting joins it — root and
 *  reply marked together are one request. */
function sameThread(card: HqIntake, draft: HqIntakeDraft): boolean {
  if (card.via === 'mention' || draft.via === 'mention' || card.channel !== draft.channel) {
    return false
  }
  const cardRoot = card.threadTs ?? card.ts
  const draftRoot = draft.threadTs ?? draft.ts
  return cardRoot === draftRoot && !card.pasted
}

/** Router v3 T1: a series message after its card went to a chat — to the router's chat, or by itself. */
async function followSeries(
  deps: HqSlackIntakeDeps,
  head: HqIntake,
  draft: HqIntakeDraft
): Promise<boolean> {
  if (holdIntake(draft) || deps.aiHas?.(draft) || !hqRouterMaySend(draft)) {
    return false
  }
  if (head.sent && deps.sendFirst) {
    return hqRouterFollowSeries(head, draft, deps.sendFirst)
  }
  // Why (T2b, Codex 03.12): a message the router already sent goes nowhere twice.
  const logKey = hqRouterLogKey(draft)
  if (deps.sendFirst?.sends(logKey).some((send) => send.refusedAt === null)) {
    return true
  }
  const { more: _more, lastAt: _lastAt, ...rest } = head
  const went = !!deps.autoSend && (await deps.autoSend({ ...rest, ...draft }).catch(() => false))
  if (went) {
    deps.taken?.(draft, true)
    // Why (T2b): the head closes after this poll; the record keeps the next poll from sending it again.
    if (head.route?.target && head.route.target !== 'new') {
      deps.sendFirst?.recordSend(logKey, head.route.target, deps.now())
    }
  }
  return went
}

/** Returns the number of new guesses, -1 when nothing was read (no token).
 *  `quick` (router v2 T7): a pass for a pushed mark — the newest reactions only, no mentions. It is a
 *  partial read, so it closes no card; the half-minute pass still does the rest.
 *  `background: false` (owner 09.12): the Claude background pause holds — the owner's own 👾 and 🆕 are
 *  still read and routed, while mentions and new routes of mention and ledger cards wait for the reset
 *  (the saved ones stay on their cards). */
export async function pollHqSlackIntake(
  deps: HqSlackIntakeDeps,
  opts: { quick?: boolean; background?: boolean } = {}
): Promise<number> {
  const background = opts.background ?? true
  const seen = deps.open?.()
  const local = deps.localRequests?.() === true
  const ledger = local ? null : (deps.ledgerCards?.() ?? null)
  const readAt = deps.now()
  const skipped = !!ledger || !!opts.quick || (!background && !local) || !!deps.skipMentions?.()
  const read = await deps.read(async (api) => {
    const account = deps.slackAccount?.() ?? ''
    const [marks, requests] = await Promise.allSettled([
      opts.quick
        ? api.marked({ quick: true }).then((result) => ({ ...result, complete: false }))
        : api.marked(),
      skipped ? [] : api.mentioned(readAt - HQ_MENTION_FRESH_MS)
    ])
    // Why: what was read with one account must not show up, or be saved, under the next.
    if ((deps.slackAccount?.() ?? '') !== account) {
      return null
    }
    if (requests.status === 'rejected') {
      deps.searchFailed?.(requests.reason)
    }
    const talkStore =
      skipped || requests.status === 'rejected' ? undefined : deps.ownerTalk?.(account)
    const byMark = marks.status === 'fulfilled' ? marks.value.drafts : []
    const folded = hqReadRequests(
      deps,
      requests.status === 'fulfilled' ? requests.value : [],
      byMark,
      talkStore
    )
    const mentioned = await hqOnePerCase(
      deps,
      folded,
      marks.status === 'fulfilled' ? byMark : null,
      talkStore,
      readAt - HQ_INTAKE_WINDOW_MS
    )
    for (const draft of mentioned) {
      folded.absorbed.delete(hqIntakeKey(draft))
    }
    // Why: what was read with one account must not show up under the next, also after the model's turn.
    if ((deps.slackAccount?.() ?? '') !== account) {
      return null
    }
    if (marks.status === 'rejected') {
      if (local && mentioned.length) {
        saveUnmarkedRequests(deps, mentioned, readAt - HQ_INTAKE_WINDOW_MS)
      }
      // A failed reaction read cannot retire existing cards or initialize the trial.
      throw marks.reason
    }
    // Why the message's own time only for a mention: a 👾 on an old message is the owner's word of now.
    const stamp = (draft: HqIntakeDraft, at?: number): HqIntakeDraft =>
      hqRouterByHand(at) ? { ...draft, byHand: true } : draft
    return {
      marked: { ...marks.value, drafts: marks.value.drafts.map((draft) => stamp(draft)) },
      ...folded,
      mentioned: mentioned.map((draft) => stamp(draft, draft.at))
    }
  })
  // Why: no token or a failed read says nothing about which marks are gone.
  if (read === null) {
    return -1
  }
  const raised = deps.raised()
  const handled = deps.handled?.() ?? new Set<string>()
  const routerClosed = deps.routerClosed?.() ?? new Set<string>()
  const answers = deps.answers?.() ?? []
  const seriesMs = deps.route ? (deps.seriesMs?.() ?? HQ_ROUTER_SERIES_MINUTES * 60_000) : 0
  const cards = new Map<string, HqIntake>()
  const freed: HqIntakeDraft[] = []
  // Why byHand: a card that waits for the owner's press does not leave with its age.
  const inWindow = (key: string, card: HqIntake): boolean =>
    (!!card.byHand && !handled.has(key)) ||
    deps.now() - (card.lastAt ?? card.at) <= HQ_INTAKE_WINDOW_MS
  // Why: a mention has no mark to take away, so its card stays until the owner handles it — unless
  // it turned out to be the answer to a waiting, which has its own card.
  for (const [key, payload] of raised) {
    const intake = readHqIntake(payload)
    // Custom build (hq-router): a pasted link's card has no mark either; it stays like a mention.
    if (intake?.pasted && key.startsWith(HQ_ROUTER_KEY_PREFIX) && inWindow(key, intake)) {
      cards.set(key, intake)
      continue
    }
    // Why (owner 10.12): a card for a message a chat took by itself (answer, reply) has no mark behind it;
    // it stays up, like a pasted one, until the owner closes it.
    if (
      intake?.aiVia &&
      intake.sent &&
      !handled.has(key) &&
      deps.now() - intake.sent.at <= HQ_INTAKE_WINDOW_MS
    ) {
      cards.set(key, intake)
      continue
    }
    // Owner 10.12: a ClickUp / mail / GitLab card (hq-external-card) is kept from the live rows at the
    // end (hqKeepLiveExternalCards), never from this snapshot.
    if (intake && (hqIsExternalChannel(intake.channel) || intake.waitingReview)) {
      continue
    }
    // Why (router v3 T2b, Codex 03.12): a card the router closed by itself still heads its series — a
    // quick read does not see its mark, and its tail would be routed apart.
    if (
      intake &&
      routerClosed.has(key) &&
      hqRouterSeriesRoute(intake) &&
      deps.now() - (intake.lastAt ?? intake.at) <= seriesMs
    ) {
      cards.set(key, intake)
      continue
    }
    // Why (router v2 T7): a quick read sees only the newest reactions; a mark card it does not reach
    // still takes a reply 👾 in its thread, as on a full pass.
    if (
      opts.quick &&
      intake &&
      !handled.has(key) &&
      intake.via !== 'mention' &&
      !intake.pasted &&
      inWindow(key, intake)
    ) {
      cards.set(key, intake)
      continue
    }
    // Why (hq-one-case): only the first line is that answer; what joined it by meaning is still asked.
    if (
      intake?.directRequest &&
      !handled.has(key) &&
      !read.absorbed.has(key) &&
      !intake.sent &&
      !intake.taken &&
      answersWaiting(intake, answers, { loose: false })
    ) {
      freed.push(...(hqCaseApart(intake)?.joined ?? []))
    }
    if (
      intake?.via === 'mention' &&
      !ledger &&
      !intake.conversationId &&
      inWindow(key, intake) &&
      !(intake.directRequest && (read.absorbed.has(key) || handled.has(key))) &&
      !answersWaiting(intake, answers, { loose: !intake.directRequest && !intake.byHand })
    ) {
      cards.set(key, intake)
    }
  }
  // Router v4 T2: a 👾 on an answer to a waiting may be passed (or fail) and never reach the loop below —
  // its sighting goes in the chat event log first; the loop's own call then adds nothing.
  for (const draft of read.marked.drafts) {
    if (
      !draft.newMark &&
      deps.now() - draft.at <= HQ_INTAKE_WINDOW_MS &&
      answersWaiting(draft, answers, { loose: false })
    ) {
      deps.markSeen?.(draft)
    }
  }
  const reviewing = new Set<string>()
  for (const value of raised.values()) {
    const held = readHqIntake(value)
    if (held?.waitingReview) {
      for (const ts of [held.ts, ...(held.more ?? [])]) {
        reviewing.add(hqIntakeKey({ channel: held.channel, ts }))
      }
    }
  }
  const unpassed = await hqPassMarkedAnswers(
    deps,
    read.marked.drafts.filter(
      (message) => !holdIntake(message) && !reviewing.has(hqIntakeKey(message))
    ),
    answers,
    HQ_INTAKE_WINDOW_MS,
    {
      full: !opts.quick,
      toEnd: !opts.quick && (read.marked.toEnd ?? read.marked.complete),
      at: readAt,
      marked: read.marked.drafts,
      held: read.marked.held
    }
  )
  // Why (T7, owner 26.11): one message is one card — REPLY first, then a 👾 route, then a mention.
  const markedKeys = new Set(read.marked.drafts.map((draft) => hqIntakeKey(draft)))
  const drafts = [
    ...read.marked.drafts.filter(
      (draft) => unpassed.has(draft.ts) || !answersWaiting(draft, answers, { loose: false })
    ),
    ...[...read.mentioned, ...freed].filter(
      (draft) =>
        (!local || draft.directRequest === true) &&
        (!draft.directRequest || !markedKeys.has(hqIntakeKey(draft))) &&
        !answersWaiting(draft, answers, { loose: !draft.directRequest && !draft.byHand })
    )
  ]
    .filter((draft) => !reviewing.has(hqIntakeKey(draft)))
    .sort((a, b) => a.at - b.at)
  // Why (owner 09.12, Codex): a thread the router sent by itself stays up until his OK, also when its
  // message is then read as a person's answer — that answer is not passed again (it is with the chat);
  // so does one its chat gave back with «не моё», for his pick.
  const draftKeys = new Set(drafts.map((draft) => hqIntakeKey(draft)))
  for (const draft of read.marked.drafts) {
    const key = hqIntakeKey(draft)
    const intake = draftKeys.has(key) ? null : readHqIntake(raised.get(key) ?? null)
    const routerHad = !!intake?.sent || (intake?.notMine?.length ?? 0) > 0
    if (routerHad && intake?.route?.auto === true && !handled.has(key) && !cards.has(key)) {
      cards.set(key, intake)
    }
  }
  let guessed = 0
  const autoSent: [string, HqIntake][] = []
  // Why apart (owner 09.12): a thread sent by itself stays up as «✓ went to <chat>» until his OK; only a
  // 🆕 and a send-first card the chat finished close by themselves.
  const settled: [string, HqIntake][] = []
  // Why (T1c live, 26.11): the sync leaves an open card with the same key as it was, so the upgraded
  // card says it replaces itself — its words and route are written in place, once.
  const upgraded = new Set<string>()
  const preTrial = deps.route
    ? (deps.routerPreTrial?.(
        drafts.filter((draft) => draft.via !== 'mention').map((draft) => hqIntakeKey(draft))
      ) ?? null)
    : null
  // Why (owner 28.11): a :new: left on a message long before this mark meant something else must not
  // start a chat — the 🆕 marks present on the first run are only recorded.
  const newPreTrial = deps.route
    ? (deps.newMarkPreTrial?.(
        drafts.filter((draft) => draft.newMark).map((draft) => hqIntakeKey(draft))
      ) ?? null)
    : null
  // Codex 18.12 (stale-burst-membership): a 👾 or 🆕 on a message folded into an open DM card takes it out
  // of that card first — the saved card may hold it after the burst left the search window, and the mark
  // is then routed on its own, never «joined a card».
  const splitFrom = new Map<string, string>()
  for (const draft of read.marked.drafts) {
    // Why (hq-one-case): a mark sends its own message; the lines that joined its card stay up apart.
    const own = cards.get(hqIntakeKey(draft))
    const apart = own && !own.sent && !own.taken ? hqCaseApart(own) : null
    if (apart) {
      cards.set(hqIntakeKey(draft), { ...hqDirectCard(apart.head, own), ...handOf(own) })
      upgraded.add(hqIntakeKey(draft))
      const there = new Set(drafts.map((one) => hqIntakeKey(one)))
      drafts.push(...apart.joined.filter((line) => !there.has(hqIntakeKey(line))))
    }
    for (const [cardKey, card] of cards) {
      if (
        card.directRequest &&
        !card.sent &&
        !card.taken &&
        card.channel === draft.channel &&
        card.more?.includes(draft.ts)
      ) {
        cards.set(cardKey, { ...hqDmBurstWithout(card, draft), ...handOf(card) })
        upgraded.add(cardKey)
        splitFrom.set(hqIntakeKey(draft), cardKey)
        const at = drafts.findIndex((one) => hqIntakeKey(one) === hqIntakeKey(draft))
        if (at !== -1) {
          drafts[at] = { ...drafts[at], ...handOf(card, drafts[at]) }
        }
      }
    }
  }
  let burstDecisions: ReadonlyMap<string, number> | undefined
  const decisionOn = (key: string, draft: HqIntakeDraft): number | null => {
    burstDecisions ??= deps.burstDecisions?.() ?? new Map()
    return burstDecisions.get(key) ?? (raised.has(key) ? null : (deps.aiDoneAt?.(draft) ?? null))
  }
  const decidedBefore = (key: string, draft: HqIntakeDraft, decidedAt: number | null): boolean =>
    decidedAt !== null &&
    // Why never a 🆕: it folds into no card, so nothing decided on a burst answers it.
    !draft.newMark &&
    hqMarkBefore(key, decidedAt, deps.sightings, () => deps.markFirstSeen?.(draft) ?? null)
  for (const draft of drafts) {
    const key = hqIntakeKey(draft)
    const mark = draft.via !== 'mention'
    const note = (outcome: string) => {
      if (mark) {
        deps.noteMark?.(key, outcome)
      }
    }
    const waits = readHqIntake(raised.get(key) ?? null)
    if (deps.now() - draft.at > HQ_INTAKE_WINDOW_MS) {
      if (
        waits &&
        inWindow(key, waits) &&
        !(mark && decidedBefore(key, draft, decisionOn(key, draft)))
      ) {
        cards.set(key, waits)
      }
      note('older than a week')
      continue
    }
    // Router v4 T2 (Codex r2): a reaction is in the chat event log whatever card it ends in («Already in
    // work», folded into a thread's card); one left before the trial is not news.
    if (mark && !preTrial?.has(key) && !(draft.newMark && newPreTrial?.has(key))) {
      deps.markSeen?.(draft)
    }
    if (draft.directRequest) {
      if (deps.localRequests && !deps.localRequests()) {
        continue
      }
      const prev = cards.get(key)
      if (
        !handled.has(key) &&
        !deps.aiHas?.(draft) &&
        (!raised.has(key) || prev?.directRequest) &&
        (!prev || (prev.directRequest && !prev.taken && !prev.sent))
      ) {
        if (
          prev &&
          (prev.dmSeenAt !== draft.dmSeenAt ||
            prev.noStart !== draft.noStart ||
            hqDirectVersion(prev) !== hqDirectVersion(draft))
        ) {
          upgraded.add(key)
        }
        cards.set(key, { ...hqDirectCard(draft, prev), ...handOf(prev, draft) })
      }
      continue
    }
    const kept = cards.get(key) ?? null
    if (kept && !(mark && routesMentionCard(deps, kept, key, handled))) {
      if (kept.noStart && !draft.noStart && !kept.sent && !kept.taken && !handled.has(key)) {
        const { noStart: _held, ...free } = kept
        cards.set(key, free)
        upgraded.add(key)
      }
      note(kept.route ? 'card up, routed' : 'card up')
      continue
    }
    const holders = kept
      ? []
      : [...cards.entries()].flatMap(([cardKey, card]) =>
          card.more?.includes(draft.ts) ? [cardKey] : []
        )
    if (holders.some((cardKey) => !handled.has(cardKey))) {
      note('joined a card')
      continue
    }
    const decidedAt = mark && !kept ? decisionOn(key, draft) : null
    if (decidedBefore(key, draft, decidedAt)) {
      const why = 'already decided with its burst'
      hqRouterNoteOnce(deps.sightings ?? deps, key, why, deps.noteMark)
      continue
    }
    // Why the open row: a 👾 put again on a decided burst has a card of its own by now, which stays up.
    if (holders.length > 0 && decidedAt === null && !seen?.has(key)) {
      note('joined a card')
      continue
    }
    // Why: a follow-up joins the card still waiting; once handled, it is news of its own.
    // Why (Codex r2 09.12): a message a chat already has folds into no card — it is «Already in work».
    const candidates = deps.aiHas?.(draft)
      ? []
      : [...cards.entries()].filter(
          ([cardKey, card]) =>
            cardKey !== key &&
            splitFrom.get(key) !== cardKey &&
            // Why (review 28.11): a 🆕 starts its own chat, so it never folds into another card, nor another in it.
            !draft.newMark &&
            !card.newMark &&
            // Why (Codex r3 09.12): an «Already in work» card sends nothing — a new 👾 is routed itself.
            !card.taken &&
            // Why (Codex 10.12, P1): a card a chat took by itself only shows where it went; a new 👾 in
            // its thread is routed itself, not sent on to that chat.
            !card.aiVia &&
            !card.deliveryPending &&
            !deps.pendingTurn?.(card) &&
            (handled.has(cardKey)
              ? // Router v3 T2b: a card the router closed by itself keeps its series (T1), no more.
                routerClosed.has(cardKey) &&
                !!hqRouterSeriesRoute(card) &&
                hqIntakeSameSeries(card, draft, seriesMs)
              : sameBurst(card, draft) ||
                (!!deps.route && sameThread(card, draft)) ||
                hqIntakeSameSeries(card, draft, seriesMs))
        )
    // Why (Codex 16.12 e-dbd3ccd6): a mention card a 👾 upgrades folds into nothing, yet a question head
    // before it still makes it a tail the owner routes by hand.
    const matching = kept ? [] : candidates
    // Router v4 T6h (Codex r1 P2): a question head among the matches decides, whichever card is newer.
    const burst = matching.find(([, card]) => card.route?.how === 'question') ?? matching[0]
    // Why (router v3 T1, 03.12): a card a chat already took gives that chat the rest of the series; when
    // the chat does not take it, the message is a card of its own rather than lost in a closed one.
    // Router v3 T2b (Codex 03.12): after a head the router closed, the message is a card of its own on the
    // head's route — the same chat with no new routing, and «не моё» or Cancel still reach it.
    // A new ticket or an unconfirmed question cannot inherit a prior choice in the same burst.
    const tasks = mark && candidates.length ? hqRouterRefs(hqWordsToSend(draft)).tasks : []
    const manual = candidates.some(([, card]) => {
      if (card.route?.how === 'question' || card.route?.manual || card.route?.askFirst) {
        return true
      }
      if (!tasks.length) {
        return false
      }
      const previous = hqRouterRefs(hqWordsToSend(card)).tasks
      return tasks.some((task) => !previous.includes(task))
    })
    if (manual) {
      note('new task or unconfirmed route in series → the owner picks the chat')
    }
    const [cardKey, head] = (manual ? undefined : burst) ?? []
    const series = head && cardKey && handled.has(cardKey) ? hqRouterSeriesRoute(head) : null
    const taken = head?.sent || autoSent.some(([sentKey]) => sentKey === cardKey)
    if (series) {
      note('series of a closed card → its chat')
    } else if (
      // Why (T1 review 3): a message already up as a card of its own stays that card.
      burst &&
      head &&
      taken &&
      (raised.has(key) || !(await followSeries(deps, head, draft)))
    ) {
      note('series: the chat did not take it')
    } else if (burst && cardKey && head) {
      // Why (Codex 09.12): a card that waits for his OK and takes one more message is working again.
      const working =
        taken && head.sent?.done ? { ...head, sent: { ...head.sent, done: undefined } } : head
      cards.set(cardKey, folded(working, draft))
      // Why (T1 review): an open card keeps its old payload unless the sync is told it replaces itself.
      if (raised.has(cardKey)) {
        upgraded.add(cardKey)
      }
      note(taken ? 'series → the chat that took it' : 'joined a card')
      continue
    }
    const known = kept ?? readHqIntake(raised.get(key) ?? null)
    const upgrade =
      !!known && mark && !preTrial?.has(key) && routesMentionCard(deps, known, key, handled)
    if (known && !upgrade) {
      cards.set(key, known)
      note(known.route ? 'card up, routed' : 'card up')
      continue
    }
    // Why (owner 26.11): the trial does not dig up marks made before it started.
    if (mark && (preTrial?.has(key) || (draft.newMark && newPreTrial?.has(key)))) {
      note('made before the trial')
      continue
    }
    // Router v3 T2 (owner 03.12): a chat already has it — «Already in work», nothing routed or sent.
    // Why (Codex 03.12): a mention card a 👾 upgrades is checked too, before it is routed and sent.
    const inWork =
      mark && !draft.newMark && (!known || upgrade) ? (deps.inWork?.(draft) ?? null) : null
    if (inWork) {
      cards.set(key, hqRouterTakenCard(draft, known ?? (await deps.guess(draft)), inWork))
      if (upgrade) {
        upgraded.add(key)
      } else {
        guessed += 1
      }
      note(`already in work → ${inWork.chat}`)
      continue
    }
    const routed =
      series ??
      (deps.route && mark
        ? await deps
            .route({ ...draft, ...handOf(known, draft) }, { mark: true, manual })
            .catch((error: unknown) => {
              note(`route failed: ${error instanceof Error ? error.message : String(error)}`)
              return null
            })
        : null)
    // Router v4 T6h: the tail's card keeps the router's pick as a suggestion; it goes nowhere by itself
    // (routed `manual`, so the log row is no auto send either, and the no-chat fallback starts no chat for it).
    const route =
      manual && routed ? { ...routed, auto: false, sendFirst: false, manual: true } : routed
    let card: HqIntake
    const promoted =
      known?.directRequest && upgrade && route
        ? {
            ...draft,
            ...(await deps.guess(draft))
          }
        : null
    if (draft.newMark && route?.how === 'new-mark') {
      // Why (owner 28.11): the model's only job for 🆕 is the project — the card's guess (none → HQ).
      const guess = promoted ?? known ?? (await deps.guess(draft))
      const placed = { ...route, ...hqRouteNewMark(guess) }
      const {
        via: _via,
        directRequest: _direct,
        ...base
      } = promoted ?? known ?? { ...draft, ...guess }
      card = { ...base, newMark: true, route: placed, ...handOf(known, draft) }
      if (!known) {
        guessed += 1
      } else if (upgrade) {
        upgraded.add(key)
      }
      cards.set(key, card)
      note(`routed ${placed.how} → ${placed.project ?? 'HQ'}`)
      if (deps.autoSend && (await deps.autoSend(card).catch(() => false))) {
        autoSent.push([key, card])
        settled.push([key, card])
        deps.taken?.(card, true)
      }
      continue
    }
    if (known && upgrade) {
      // Why: the mention card already has its guess; the mark adds the route and makes it a 👾 card.
      // With no route it stays the mention card, and the next poll tries again.
      const { via: _via, directRequest: _direct, ...rest } = known
      card = route
        ? {
            ...(promoted ?? rest),
            route
          }
        : known
      if (route) {
        upgraded.add(key)
      }
    } else {
      const guess = await deps.guess(draft)
      card = { ...draft, ...guess, ...(route ? { route } : {}) }
      guessed += 1
    }
    card = { ...card, ...handOf(known, draft) }
    cards.set(key, card)
    if (route) {
      note(`routed ${route.how} → ${route.target}${upgrade ? ' (was a mention card)' : ''}`)
    }
    if (route?.auto && deps.autoSend && (await deps.autoSend(card).catch(() => false))) {
      // Why (owner 09.12): the card closed the moment it went, so he never saw the router work. It stays
      // up with the chat it went to (Open chat, OK, Wrong chat, Cancel) until he closes it. Its time is
      // the send's own record (taken just before the turn went, Codex), so a quick turn still counts.
      const at =
        deps.sendFirst
          ?.sends(hqRouterLogKey(card))
          .findLast((send) => send.chat === route.target && send.refusedAt === null)?.at ??
        deps.now()
      card = { ...card, sent: { chat: route.target, title: route.targetTitle, at } }
      cards.set(key, card)
      autoSent.push([key, card])
      deps.taken?.(card, true)
    }
  }
  const fresh = new Set(background ? read.mentioned.map((draft) => hqIntakeKey(draft)) : [])
  const { held, manual, reviewOnly } = await prepareDirectRequests(
    deps,
    cards,
    read.prior,
    handled,
    upgraded,
    fresh
  )
  const routedLedger = await routeToWorkCards(
    deps,
    cards,
    ledger ?? [],
    handled,
    upgraded,
    background,
    held
  )
  for (const key of reviewOnly) {
    const card = cards.get(key)
    if (card && !hqTriageCandidate(card)) {
      manual.add(key)
    }
  }
  for (const key of manual) {
    const card = cards.get(key)
    if (card?.route && (!card.route.manual || card.route.auto || card.route.sendFirst)) {
      cards.set(key, {
        ...card,
        route: { ...card.route, manual: true, auto: false, sendFirst: false }
      })
      upgraded.add(key)
    }
  }
  // Router v2 T5 (owner 28.11): the middle zone's new cards go to their pick at once, and a chat that
  // answered «не моё» passes its card on or gives it back to the owner. Not a card he already handled
  // (02.12): its 👾 still on the message brought it back on every poll, frozen, and sent it again.
  await applySendFirst(
    cards,
    raised,
    upgraded,
    deps.sendFirst,
    deps.noteMark,
    new Set([...handled, ...held])
  )
  for (const key of held) {
    const card = cards.get(key)
    if (deps.noteMark && card?.route?.target === 'new' && !card.sent && !handled.has(key)) {
      // Why: a direct request waits for its DM pause, or for a poll that reads it fresh.
      const why = fresh.has(key) ? 'waits for the DM pause' : "not in this poll's fresh read"
      hqRouterNoteOnce(deps.noteMark, key, `no chat → held: ${why}`, deps.noteMark)
    }
  }
  // Router v3 T2 (owner 03.12): a card the router sent whose chat is done with it closes by itself.
  if (deps.settle) {
    const done = hqRouterCloseDone(cards, handled, upgraded, deps.sendFirst, deps.noteMark)
    autoSent.push(...done)
    // Why (owner 09.12): a thread sent by itself shows «done» in place and waits for his OK.
    settled.push(...done.filter(([, card]) => card.route?.auto !== true && !card.aiVia))
  }
  // Why: a mark a partial read did not reach is not known to be gone.
  if (!read.marked.complete) {
    for (const [key, payload] of raised) {
      const intake = readHqIntake(payload)
      if (intake && intake.via !== 'mention' && !cards.has(key) && inWindow(key, intake)) {
        cards.set(key, intake)
      }
    }
  }
  // Why the end too: Manual pressed during this poll or before it holds every card not sent yet.
  if (hqRouterByHand()) {
    for (const [key, card] of cards) {
      if (!card.byHand && !card.sent && !card.taken && !handled.has(key)) {
        cards.set(key, { ...card, byHand: true })
        upgraded.add(key)
      }
    }
  }
  const live = deps.raised()
  hqKeepLiveAiCards(cards, raised, live, handled)
  hqKeepLiveExternalCards(cards, live, handled, deps.now())
  const items = [
    ...[...cards.entries()].map(([key, intake]) => {
      if (!upgraded.has(key)) {
        return hqIntakeBellItem(intake)
      }
      const before = readHqIntake(raised.get(key) ?? null)
      return {
        ...hqIntakeBellItem(intake),
        replaces: key,
        raise: hqCaseNews(before, intake) ?? hqAnsweredNews(before, intake)
      }
    }),
    ...routedLedger.map((intake) => hqIntakeBellItem(intake))
  ]
  deps.sync(HQ_INTAKE_KIND, items, seen)
  const saved = settled.length > 0 ? deps.open?.() : undefined
  for (const [key, card] of settled) {
    // Why: what this poll sent closes in any case, or the next poll opens a second chat for it.
    if (!saved || !card.sent?.done || hqRouterDoneSaved(card, saved.get(key))) {
      deps.settle?.(key, card)
    }
  }
  const again: HqIntakeReopen[] = []
  for (const draft of read.marked.drafts) {
    const key = hqIntakeKey(draft)
    if (
      !deps.sightings ||
      !draft.byHand ||
      !handled.has(key) ||
      reviewing.has(key) ||
      (!unpassed.has(draft.ts) && answersWaiting(draft, answers, { loose: false }))
    ) {
      continue
    }
    const after = deps.sightings.madeAfter(key)
    if (after === null) {
      // Why: a 👾 put again while Slack's push was down ends here too; the log is its only trace.
      const why = 'decided card stays closed: no push told when the 👾 was put'
      hqRouterNoteOnce(deps.sightings, key, why, deps.noteMark)
    } else {
      again.push({ key, after, taken: () => deps.inWork?.(draft) ?? null })
    }
  }
  deps.reopen?.(again)
  return guessed
}

/** Owner 10.12: ClickUp / mail / GitLab cards (hq-external-card) have no Slack message behind them; each
 *  stays up until the owner closes it. Taken from the rows as they are now — Codex 10.12: a card the
 *  mailbox cleanup removed mid-poll must not come back, one a reader added mid-poll must not go. */
export function hqKeepLiveExternalCards(
  cards: Map<string, HqIntake>,
  live: ReadonlyMap<string, string | null>,
  handled: ReadonlySet<string>,
  now: number
): void {
  for (const [key, card] of cards) {
    if (hqIsExternalChannel(card.channel)) {
      cards.delete(key)
    }
  }
  for (const [key, payload] of live) {
    const intake = readHqIntake(payload)
    if (
      intake &&
      (hqIsExternalChannel(intake.channel) || intake.waitingReview) &&
      !handled.has(key) &&
      (intake.byHand || now - (intake.sent?.at ?? intake.at) <= HQ_INTAKE_WINDOW_MS)
    ) {
      cards.set(key, intake)
    }
  }
}

export type { HqIntakeAnswer }
