// Custom build (hq-router send first, router v2 T5): which finished turn refuses which message the router
// sent — the head's and each folded follow-up's own #ref.
import {
  HQ_ROUTER_NOT_MINE_WINDOW_MS,
  hqRouterMessageRef,
  hqRouterNotMine,
  hqRouterNotMineRef
} from '../../shared/hq-router-send-first'
import type { HqIntake } from '../../shared/hq-slack-intake'
import { hqRouterLogKey as logKey } from './hq-intake-close-route'
import type { HqRouterFinishedTurn, HqRouterSendFirstDeps } from './hq-router-send-first'

/** The «не моё» the sent chat answered since the send, with when; null while it has not (or took it).
 *  `answers` (02.12): whether a turn answers this message — the router sent that chat nothing newer. */
export function notMineTurn(
  sent: NonNullable<HqIntake['sent']>,
  turns: readonly HqRouterFinishedTurn[],
  answers: (turn: HqRouterFinishedTurn) => boolean
): { reason: string; at: number } | null {
  return notMineTurns(sent, turns, answers)[0] ?? null
}

/** Every «не моё» the sent chat answered since the send, oldest first. */
export function notMineTurns(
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

/** Whether a finished turn answers this message: by the #ref its «не моё» names; a refusal without one,
 *  when the router sent that chat nothing newer (02.12 — a queued second message is matched by its ref). */
export function answersMessage(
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

export type FollowUpSend = { key: string; chat: string; at: number }

/** The live sends of a card's folded follow-ups (each one the router sent with its own #ref). */
export function followUpSends(card: HqIntake, deps: HqRouterSendFirstDeps): FollowUpSend[] {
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
export function refuseLeftFollowUps(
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
