// Custom build (hq-router send first, router v2 T5, owner 28.11): a 👾 in the middle zone goes to the
// router's pick at once; the chat checks it first and answers «не моё» when it is not its work. Orca+
// reads that answer from the chat's finished turn and passes the message to the runner-up; after two
// such answers (or with no chat left) the card asks the owner as before. Every step rewrites the auto
// row's outcome in router_log. Messages go only to agent chats — anything to people still goes through
// Approve in the chat that takes it.
// Router not-mine loop (owner 02.12): the router trusts its own record of sends (router_sends), not the
// card — a chat gets one message once, a message goes to at most HQ_ROUTER_NOT_MINE_MAX chats, a «не моё»
// answers only the message that chat got last, and a card the owner already handled is left alone.
import {
  HQ_ROUTER_NOT_MINE_MAX,
  HQ_ROUTER_NOT_MINE_WINDOW_MS,
  hqRouterMessageRef,
  hqRouterNotMine,
  hqRouterNotMineRef,
  type HqIntakeRefusal
} from '../../shared/hq-router-send-first'
import type { HqIntake } from '../../shared/hq-slack-intake'
import { hqRouterLogKey as logKey } from './hq-intake-close-route'
import type { HqRouterTaken } from './hq-router-taken'
import { applyNoChat, hqRouterNoChatNow } from './hq-router-fallback'

/** A chat's finished turn: who, when, and its last message. */
export type HqRouterFinishedTurn = { chat: string; at: number; text: string | null }

/** One send of a message the router made by itself, and the chat's «не моё» when it answered so. */
export type HqRouterSend = {
  chat: string
  at: number
  refusedAt: number | null
  reason: string | null
}

export type HqRouterSendFirstDeps = {
  /** Sends the card to the chat with the «check first» instruction; true when the chat took it. */
  deliver: (chat: string, card: HqIntake) => Promise<boolean>
  /** Chats' finished turns since a moment, any order. */
  finishedTurns: (since: number) => readonly HqRouterFinishedTurn[]
  /** The auto row's outcome: the router sent it to `chosen` (send first or the runner-up). */
  rewriteOutcome: (
    key: string,
    input: { chosen: string; at: number; reason: string; by: 'router' }
  ) => void
  /** The card is back with the owner; the row is open again. */
  reopenOutcome: (key: string, reason: string) => void
  /** The send did not go; the row is not auto. */
  unmarkAuto: (key: string) => void
  /** The chat router_log says the router last sent this message to — a send from before router_sends. */
  sentBefore: (key: string) => { chat: string; at: number } | null
  /** The owner already closed this message («OK», «Wrong chat», «Cancel»): it goes nowhere else. */
  ownerClosed: (key: string) => boolean
  /** Every send of this message the router made by itself, oldest first (router_sends). */
  sends: (key: string) => readonly HqRouterSend[]
  recordSend: (key: string, chat: string, at: number) => void
  recordRefusal: (key: string, chat: string, at: number, reason: string) => void
  /** The message the router last sent to this chat at or before `at` (its key); null when none is recorded. */
  lastSendTo: (chat: string, at: number) => string | null
  /** False for a chat not to be offered any more: closed, handed off, or a Lead that passed its plan on. */
  candidate: (chat: string) => boolean | Promise<boolean>
  /** Router v3 T2: the chat is mid-turn or has turns queued — a sent card is not done with it yet. */
  busy?: (chat: string) => boolean
  now: () => number
  /** Router v3 T1: the 🤖 on the message once a chat took it, off when it is back with the owner. */
  taken?: HqRouterTaken
}

type Route = NonNullable<HqIntake['route']>

function titleOf(route: Route, chat: string): string | null {
  return chat === route.target
    ? route.targetTitle
    : (route.alternatives.find((other) => other.sessionId === chat)?.title ?? null)
}

async function isCandidate(deps: HqRouterSendFirstDeps, chat: string): Promise<boolean> {
  try {
    return await deps.candidate(chat)
  } catch {
    // Why: a chat whose state could not be read is not sent a message on a guess.
    return false
  }
}

/** The card as the router's own record has it: every refusal, and the chat that has it now (if any). */
function withSends(card: HqIntake, route: Route, sends: readonly HqRouterSend[]): HqIntake {
  const refused: HqIntakeRefusal[] = [...(card.notMine ?? [])]
  for (const send of sends) {
    if (send.refusedAt !== null && !refused.some((no) => no.chat === send.chat)) {
      refused.push({ chat: send.chat, title: titleOf(route, send.chat), reason: send.reason ?? '' })
    }
  }
  const live = sends.findLast((send) => send.refusedAt === null)
  const { sent: _sent, notMine: _notMine, ...rest } = card
  return {
    ...rest,
    ...(refused.length > 0 ? { notMine: refused } : {}),
    ...(live ? { sent: { chat: live.chat, title: titleOf(route, live.chat), at: live.at } } : {})
  }
}

/** Every send of this message; one from before router_sends (the card's own, or the one router_log names)
 *  is recorded first, so the first poll after an upgrade does not send it again. */
function knownSends(
  card: HqIntake,
  key: string,
  deps: HqRouterSendFirstDeps
): readonly HqRouterSend[] {
  const sends = deps.sends(key)
  if (sends.length > 0) {
    return sends
  }
  const logged = deps.sentBefore(key)
  const before = [card.sent, logged].flatMap((send) => (send ? [send] : []))
  for (const send of before) {
    deps.recordSend(key, send.chat, send.at)
  }
  // Why (ship review 02.12): the log names a newer chat than the card — the old build passed it on after
  // the card's chat said «не моё»; that chat must not have it back when the newer one refuses too.
  if (card.sent && logged && logged.chat !== card.sent.chat) {
    deps.recordRefusal(key, card.sent.chat, logged.at, '')
  }
  return before.length > 0 ? deps.sends(key) : sends
}

/** A new middle-zone card sent to the router's pick; unchanged (and no longer send-first) when it did not go. */
export async function sendFirstCard(
  card: HqIntake,
  deps: HqRouterSendFirstDeps,
  note?: (outcome: string) => void
): Promise<HqIntake> {
  const route = card.route
  if (!route?.sendFirst || route.auto || route.target === 'new' || card.sent) {
    return card
  }
  const key = logKey(card)
  // Why (T5 review, 02.12): a message the router already sent — a poll that never saved its card, or a card
  // whose record froze — is never sent first again; the card takes what the router's record says.
  const before = knownSends(card, key, deps)
  if (before.length > 0) {
    return withSends(card, route, before)
  }
  // Why (ship review 02.12): the send's time is taken once the chat's state is read — a «не моё» to an older
  // message finished meanwhile must not read as an answer to this one.
  const ready = (await isCandidate(deps, route.target)) && !deps.ownerClosed(key)
  const at = deps.now()
  // A crash between deliver and recordSend can still send twice; accepted — the chat gets the same text.
  const went = ready && (await deps.deliver(route.target, card).catch(() => false))
  if (!went) {
    deps.unmarkAuto(key)
    return { ...card, route: { ...route, sendFirst: false } }
  }
  deps.recordSend(key, route.target, at)
  deps.rewriteOutcome(key, {
    chosen: route.target,
    at,
    reason: 'send-first',
    by: 'router'
  })
  note?.(`sent first → ${route.target}`)
  deps.taken?.(card, true)
  return { ...card, sent: { chat: route.target, title: route.targetTitle, at } }
}

/** The «не моё» the sent chat answered since the send, with when; null while it has not (or took it).
 *  `answers` (02.12): whether a turn answers this message — the router sent that chat nothing newer. */
function notMineTurn(
  sent: NonNullable<HqIntake['sent']>,
  turns: readonly HqRouterFinishedTurn[],
  answers: (turn: HqRouterFinishedTurn) => boolean
): { reason: string; at: number } | null {
  return notMineTurns(sent, turns, answers)[0] ?? null
}

/** Every «не моё» the sent chat answered since the send, oldest first. */
function notMineTurns(
  sent: NonNullable<HqIntake['sent']>,
  turns: readonly HqRouterFinishedTurn[],
  answers: (turn: HqRouterFinishedTurn) => boolean
): { reason: string; at: number }[] {
  // Why (Codex 03.12): the window bounds only a refusal without a #ref — one naming the message counts
  // however late it came, as `hqRouterSentState` reads it, so the card is passed on, not stuck.
  const mine = turns
    .filter(
      (turn) =>
        turn.chat === sent.chat &&
        turn.at > sent.at &&
        (turn.at - sent.at <= HQ_ROUTER_NOT_MINE_WINDOW_MS ||
          hqRouterNotMineRef(turn.text) !== null)
    )
    .sort((a, b) => a.at - b.at)
  const refusals: { reason: string; at: number }[] = []
  for (const turn of mine) {
    const reason = hqRouterNotMine(turn.text)
    if (reason !== null && answers(turn)) {
      refusals.push({ reason, at: turn.at })
    }
  }
  return refusals
}

/** The «не моё» the sent chat answered since the send, or null while it has not (or took it). */
export function notMineAnswer(
  sent: NonNullable<HqIntake['sent']>,
  turns: readonly HqRouterFinishedTurn[]
): string | null {
  return notMineTurn(sent, turns, () => true)?.reason ?? null
}

/** Whether a finished turn answers this message: by the #ref its «не моё» names; a refusal without one,
 *  when the router sent that chat nothing newer (02.12 — a queued second message is matched by its ref). */
function answersMessage(
  turn: HqRouterFinishedTurn,
  key: string,
  deps: HqRouterSendFirstDeps
): boolean {
  const ref = hqRouterNotMineRef(turn.text)
  if (ref !== null) {
    return ref === hqRouterMessageRef(key)
  }
  const last = deps.lastSendTo(turn.chat, turn.at)
  return last === null || last === key
}

/** The runner-up to pass it on to: the route's alternatives in order, none tried before, still a candidate. */
async function nextChat(
  route: Route,
  skip: ReadonlySet<string>,
  deps: HqRouterSendFirstDeps
): Promise<Route['alternatives'][number] | null> {
  for (const other of route.alternatives) {
    if (!skip.has(other.sessionId) && (await isCandidate(deps, other.sessionId))) {
      return other
    }
  }
  return null
}

/** After a «не моё»: the runner-up gets the message, or the card goes back to the owner; null when the
 *  owner already closed it (his outcome stays). */
async function passOn(
  card: HqIntake,
  route: Route,
  key: string,
  deps: HqRouterSendFirstDeps
): Promise<HqIntake | null> {
  if (deps.ownerClosed(key)) {
    return null
  }
  const sends = deps.sends(key)
  const back = withSends(card, route, sends)
  if (back.sent) {
    // Why: a runner-up the record already names got it in a poll whose card was never saved.
    return back
  }
  const refused = back.notMine ?? []
  const skip = new Set([
    route.target,
    ...sends.map((send) => send.chat),
    ...refused.map((no) => no.chat)
  ])
  const room = refused.length < HQ_ROUTER_NOT_MINE_MAX && sends.length < HQ_ROUTER_NOT_MINE_MAX
  const next = room ? await nextChat(route, skip, deps) : null
  // Why (02.12 review): the owner may close the card while the chats' plans are read; his outcome stays.
  if (deps.ownerClosed(key)) {
    return null
  }
  const at = deps.now()
  if (next && (await deps.deliver(next.sessionId, back).catch(() => false))) {
    deps.recordSend(key, next.sessionId, at)
    deps.rewriteOutcome(key, { chosen: next.sessionId, at, reason: 'not-mine', by: 'router' })
    return { ...back, sent: { chat: next.sessionId, title: next.title, at } }
  }
  deps.reopenOutcome(
    key,
    refused.length >= HQ_ROUTER_NOT_MINE_MAX ? 'not-mine-twice' : 'not-mine-no-next'
  )
  deps.taken?.(card, false)
  return back
}

type FollowUpSend = { key: string; chat: string; at: number }

/** The live sends of a card's folded follow-ups (each one the router sent with its own #ref). */
function followUpSends(card: HqIntake, deps: HqRouterSendFirstDeps): FollowUpSend[] {
  return (card.more ?? []).flatMap((ts) => {
    const key = logKey({ channel: card.channel, ts })
    return deps
      .sends(key)
      .filter((send) => send.refusedAt === null)
      .map((send) => ({ key, chat: send.chat, at: send.at }))
  })
}

/** Why (Codex 04.12): a follow-up still live in a chat the head has left is refused by that chat's own
 *  «не моё» — the head's chat is read below, so the refusal is not lost once the head moved on. */
function refuseLeftFollowUps(
  sends: readonly FollowUpSend[],
  headChat: string | null,
  turns: readonly HqRouterFinishedTurn[],
  deps: HqRouterSendFirstDeps
): void {
  for (const send of sends) {
    if (send.chat === headChat) {
      continue
    }
    const sent = { chat: send.chat, title: null, at: send.at }
    const refusal = notMineTurn(sent, turns, (turn) => answersMessage(turn, send.key, deps))
    if (refusal) {
      deps.recordRefusal(send.key, send.chat, refusal.at, refusal.reason)
    }
  }
}

/**
 * The open send-first cards after the chats' answers: a «не моё» passes the card to the runner-up, the
 * second one (or none left) gives it back to the owner. Returns the cards that changed, by key.
 */
export async function followNotMine(
  cards: ReadonlyMap<string, HqIntake>,
  deps: HqRouterSendFirstDeps
): Promise<Map<string, HqIntake>> {
  const changed = new Map<string, HqIntake>()
  const watched = [...cards.entries()].filter(([, card]) => card.sent && card.route)
  if (watched.length === 0) {
    return changed
  }
  const followUps = new Map(watched.map(([key, card]) => [key, followUpSends(card, deps)] as const))
  const since = Math.min(
    ...watched.map(([, card]) => card.sent?.at ?? 0),
    ...[...followUps.values()].flat().map((send) => send.at)
  )
  const turns = deps.finishedTurns(since)
  // Why (ship review 02.12): every card's sends are known before any refusal is matched — after an upgrade
  // a «не моё» without a ref must see the newer message sent to that chat, whichever card comes first.
  const known = new Map(
    watched.map(([key, card]) => [key, knownSends(card, logKey(card), deps)] as const)
  )
  for (const [key, card] of watched) {
    const route = card.route
    if (!card.sent || !route) {
      continue
    }
    const logged = logKey(card)
    // Why (02.12): the router's record decides who has the message now — a card whose new state was never
    // saved still names the chat it had before.
    const current = withSends(card, route, known.get(key) ?? deps.sends(logged))
    const sent = current.sent
    refuseLeftFollowUps(followUps.get(key) ?? [], sent?.chat ?? null, turns, deps)
    if (sent) {
      // Why (01.12): a chat that got two messages answered «не моё» to the newer one; the older card read
      // it as its own and moved on. A turn answers the message its #ref names, else the one sent last.
      // Why (Codex 03.12): a series follow-up the chat got with its own #ref is folded into this card; a
      // refusal naming it refuses the card, else the head settles while that message went nowhere.
      const keys = [logged, ...(card.more ?? []).map((ts) => logKey({ channel: card.channel, ts }))]
      // Why (Codex 03.12 r3): each follow-up keeps the turn that refused it, its own time and reason.
      const refusedKeys = new Map<string, { reason: string; at: number }>()
      // Why (Codex 03.12 r2): every refusal turn is read, not the first only — each declined follow-up
      // gets its refusal; the head moves on once, by the oldest.
      const answer = notMineTurns(sent, turns, (turn) => {
        const matched = keys.filter((messageKey) => answersMessage(turn, messageKey, deps))
        for (const messageKey of matched) {
          if (!refusedKeys.has(messageKey)) {
            refusedKeys.set(messageKey, { reason: hqRouterNotMine(turn.text) ?? '', at: turn.at })
          }
        }
        return matched.length > 0
      })[0]
      if (!answer) {
        if (sent.chat !== card.sent.chat) {
          changed.set(key, current)
        }
        continue
      }
      deps.recordRefusal(logged, sent.chat, answer.at, answer.reason)
      // Why (Codex 03.12 r1): a declined follow-up keeps no live send to the chat that refused it.
      for (const [messageKey, refusal] of refusedKeys) {
        if (messageKey !== logged) {
          deps.recordRefusal(messageKey, sent.chat, refusal.at, refusal.reason)
        }
      }
    }
    // Why (02.12 review): no chat has it now — a refusal just recorded, or one a poll recorded before it
    // stopped short of passing the message on (the saved card still names that chat).
    const back = await passOn(card, route, logged, deps)
    if (back) {
      changed.set(key, back)
    }
  }
  return changed
}

/**
 * The poll's part: a middle-zone card not sent yet (routed this poll) goes to its pick, then the sent ones
 * follow their chats' «не моё». A changed card goes back in place (a raised one rewrites itself).
 * `handled` (02.12): cards the owner already sent, skipped or cancelled — the router leaves them alone; the
 * bell keeps such a card as it was, so a change to it was never saved and repeated on every poll.
 */
export async function applySendFirst(
  cards: Map<string, HqIntake>,
  raised: ReadonlyMap<string, unknown>,
  upgraded: Set<string>,
  deps: HqRouterSendFirstDeps | undefined,
  noteMark?: (key: string, outcome: string) => void,
  handled: ReadonlySet<string> = new Set()
): Promise<void> {
  if (!deps) {
    return
  }
  const put = (key: string, card: HqIntake): void => {
    cards.set(key, card)
    if (raised.has(key)) {
      upgraded.add(key)
    }
  }
  for (const [key, card] of cards) {
    // Why by state: a failed send clears sendFirst and a card back with the owner has its «не моё».
    if (!handled.has(key) && card.route?.sendFirst && !card.sent && !card.notMine?.length) {
      put(key, await sendFirstCard(card, deps, (outcome) => noteMark?.(key, outcome)))
    }
  }
  const open = new Map([...cards].filter(([key]) => !handled.has(key)))
  for (const [key, card] of await followNotMine(open, deps)) {
    put(key, card)
    noteMark?.(key, card.sent ? `not mine → ${card.sent.chat}` : 'not mine → back to the card')
  }
  // Router v3 T4: a card with no live chat gets «new chat in the project» / the HQ dispatcher.
  await applyNoChat(cards, raised, upgraded, hqRouterNoChatNow(), noteMark, handled, deps.taken)
}
