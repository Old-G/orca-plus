// Custom build (router feedback R5a, owner 29.11 «роутер b»): what 👾 did, said back to the owner.
// A 👾 on an answer leaves a feed line — passed to its chat, or «уже ушло» when it went before — and a
// card whose chat finished gets the owner's ✅ on the Slack message. No text reply to the person (owner
// 02.12: a chat's report line «Сделано: …» in someone's thread is noise — the ✅ says it). Each happens
// once per message: the feed line's dedupe key is the guard, so a poll that sees the same 👾 again does
// nothing.
import {
  HQ_JOURNAL_ALL_ROOMS,
  HQ_JOURNAL_KIND,
  HQ_JOURNAL_TITLE_MAX
} from '../../shared/hq-journal'
import type { HqJournalInput } from '../../shared/hq-journal'
import type { PulseWaiting } from '../../shared/pulse-types'
import type { HqAnswerPass } from './hq-intake-answers'

export type HqRouterSlackPlace = { channel: string; ts: string; threadTs: string | null }

export type HqRouterFeedbackDeps = {
  /** Writes one feed line; true only when the line is new. */
  journal: (input: HqJournalInput) => boolean
  chatName: (sessionId: string) => string
  liveChat: (sessionId: string) => string
  /** The owner's ✅ on the message; a missing scope or an existing ✅ is no error. */
  ack: (channel: string, ts: string) => Promise<void>
}

const clip = (text: string, max = HQ_JOURNAL_TITLE_MAX): string =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text

function line(
  input: Pick<HqJournalInput, 'title' | 'sessionId' | 'project' | 'refId' | 'dedupeKey'>
): HqJournalInput {
  return {
    workspace: HQ_JOURNAL_ALL_ROOMS,
    kind: HQ_JOURNAL_KIND.routerOutcome,
    address: null,
    personId: null,
    needs: 'nobody',
    status: 'done',
    replyTo: null,
    refKind: 'router',
    source: 'hq-router',
    ...input,
    title: clip(input.title)
  }
}

/** The owner's ✅ on the message — the only thing said back in Slack. */
async function ack(deps: HqRouterFeedbackDeps, place: HqRouterSlackPlace): Promise<void> {
  await deps.ack(place.channel, place.ts).catch((error: unknown) => {
    console.warn('[hq-router] ✅ failed', place.channel, place.ts, error)
  })
}

/**
 * A 👾 on a person's answer: «ушло в <чат>» when it passed now (then the ✅), «уже ушло в
 * <чат> раньше» when it had gone before — the owner sees where, with Open, instead of silence.
 */
export async function hqRouterAnswerFeedback(
  deps: HqRouterFeedbackDeps,
  pass: HqAnswerPass,
  answer: { waiting: PulseWaiting | null; place: HqRouterSlackPlace }
): Promise<void> {
  if (pass !== 'passed' && pass !== 'gone') {
    return
  }
  const asked = answer.waiting?.agentSessionId ?? null
  const chat = asked ? deps.liveChat(asked) : null
  const where = chat ? deps.chatName(chat) : 'чат'
  const about = answer.waiting?.title ? `: ответ на «${clip(answer.waiting.title, 70)}»` : ''
  const added = deps.journal(
    line({
      title: pass === 'passed' ? `ушло в ${where}${about}` : `уже ушло в ${where} раньше${about}`,
      sessionId: chat,
      project: answer.waiting?.project ?? null,
      refId: `slack:${answer.place.channel}:${answer.place.ts}`,
      dedupeKey: `router-answer:${answer.place.channel}:${answer.place.ts}:${pass}`
    })
  )
  if (added && pass === 'passed') {
    await ack(deps, answer.place)
  }
}

export type HqRouterClosedCard = {
  key: string
  chat: string
  card: string
  chatName: string
  project: string | null
  report: string | null
  /** R5c: the chat closed on BLOCKED / NEEDS DECISION — no line, no ✅. */
  unfinished?: boolean
}

/**
 * R5c: the oldest chat close the done feedback still thanks — a day back (a chat closed while Orca+
 * was off), never before the feedback first ran: turning it on, or a Slack reconnect that brings the
 * ✅ scope, must not thank a day of old chats at once. A reconnect needs nothing more: each card's
 * line is written on its first tick whatever Slack said, so a ✅ refused then is not retried later.
 */
export function hqRouterDoneSince(now: number, enabledAt: number, windowMs: number): number {
  return Math.max(now - windowMs, enabledAt)
}

/**
 * The 👾 tasks whose chat closed (not handed over): a feed line «сделано» and the ✅.
 * Returns how many were thanked.
 */
export async function hqRouterDoneFeedback(
  deps: HqRouterFeedbackDeps & {
    closedCards: () => HqRouterClosedCard[]
    slackPlace: (key: string) => HqRouterSlackPlace | null
  }
): Promise<number> {
  let thanked = 0
  for (const card of deps.closedCards()) {
    // Why: a handover closes the old chat while the work goes on in its successor.
    if (deps.liveChat(card.chat) !== card.chat || card.unfinished) {
      continue
    }
    const place = deps.slackPlace(card.key)
    if (!place) {
      continue
    }
    const added = deps.journal(
      line({
        title: `сделано: ${card.chatName} · ${card.card}`,
        sessionId: card.chat,
        project: card.project,
        refId: card.key,
        dedupeKey: `router-done:${card.key}`
      })
    )
    if (!added) {
      continue
    }
    await ack(deps, place)
    thanked += 1
  }
  return thanked
}
