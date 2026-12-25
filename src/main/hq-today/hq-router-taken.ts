// Router v3 T1 (owner 03.12): a message a chat took by itself carries the owner's 🤖 in Slack (as ✅ does
// for done work), a person's messages in a row in one thread or DM are one request, and «Send» to the chat
// the router already gave the message does not send it again.
import { hqRouterOff, type HqRouterModeSettings } from '../../shared/hq-router-mode'
import type { HqRoute } from '../../shared/hq-router'
import {
  HQ_INTAKE_PROMPT_HEADS,
  hqIntakeHasNoSlackMessage,
  hqIntakeSourceLines,
  type HqIntake
} from '../../shared/hq-slack-intake'
import type { HqRouterSend, HqRouterSendFirstDeps } from './hq-router-send-first'
import { hqRouterLogKey } from './hq-intake-close-route'
import { HQ_ROUTER_SEND_FIRST_HOWS } from './hq-router-auto-gate'

/** The Slack emoji (no colons) for a message a chat took by itself; unset in the settings = this one. */
export const HQ_ROUTER_TAKEN_EMOJI = 'robot_face'
/** A person's messages this close together in one thread or DM are one request; unset = 10 minutes. */
export const HQ_ROUTER_SERIES_MINUTES = 10

export type HqRouterTakenSettings = HqRouterModeSettings & {
  hqRouterTakenMark?: string
  hqRouterSeriesMinutes?: number
}

/** The 🤖's emoji name; null while the router is off or the setting is an empty string. */
export function hqRouterTakenMarkName(settings: HqRouterTakenSettings): string | null {
  if (hqRouterOff(settings)) {
    return null
  }
  const name = (settings.hqRouterTakenMark ?? HQ_ROUTER_TAKEN_EMOJI).trim().replace(/^:|:$/g, '')
  return name || null
}

/** How far apart a person's messages may be and still be one series; 0 turns the series off. */
export function hqRouterSeriesMs(settings: HqRouterTakenSettings): number {
  const minutes = settings.hqRouterSeriesMinutes
  return typeof minutes === 'number' && Number.isFinite(minutes) && minutes >= 0
    ? minutes * 60_000
    : HQ_ROUTER_SERIES_MINUTES * 60_000
}

type SeriesMessage = Pick<
  HqIntake,
  'channel' | 'ts' | 'threadTs' | 'venue' | 'authorSlackId' | 'at' | 'via' | 'pasted'
> & { lastAt?: number }

/** The thread a message is in; in a DM or group DM every top-level message is one conversation. */
function conversationOf(message: SeriesMessage): string {
  return message.threadTs ?? (message.venue === 'channel' ? message.ts : '')
}

/**
 * Whether `next` continues `card`'s series: the same person, the same thread (or the same DM, top level),
 * said within `windowMs` of the card's last message. Marks only — mentions keep their own burst rule.
 */
export function hqIntakeSameSeries(
  card: SeriesMessage,
  next: SeriesMessage,
  windowMs: number
): boolean {
  return (
    windowMs > 0 &&
    card.via !== 'mention' &&
    next.via !== 'mention' &&
    !card.pasted &&
    !next.pasted &&
    card.channel === next.channel &&
    card.authorSlackId !== null &&
    card.authorSlackId === next.authorSlackId &&
    conversationOf(card) === conversationOf(next) &&
    next.at >= card.at &&
    next.at - (card.lastAt ?? card.at) <= windowMs
  )
}

/**
 * Router v3 T2b (Codex 03.12): the route a series message takes after its head was closed by the router
 * itself (`sent` in the bell: auto-sent by a bound thread, or sent first and done) — the head's chat, as a
 * card of its own, so «не моё» and Cancel still reach it. Null for a head with no chat to follow.
 */
export function hqRouterSeriesRoute(card: Pick<HqIntake, 'route' | 'sent'>): HqRoute | null {
  // Router v4 T5 (Codex r2): the head's anchor proves the head, not the follow-up; it stays behind.
  const route = card.route ? { ...card.route, anchor: undefined } : null
  // Why (Codex r2/r3, T11): a weak route (topic, crumb) hands its series nothing, sent and done or not.
  if (!route || route.askFirst || route.manual || !HQ_ROUTER_SEND_FIRST_HOWS.has(route.how)) {
    return null
  }
  if (card.sent?.done) {
    return {
      ...route,
      target: card.sent.chat,
      // Why: the offer was for the head's own pick; the owner may have sent it elsewhere.
      ...(card.sent.chat === route.target ? {} : { projects: undefined }),
      targetTitle: card.sent.title ?? route.targetTitle,
      auto: false,
      sendFirst: true
    }
  }
  // Why: a 🆕 or a new-chat route started a chat of its own; its next message is not sent there blind.
  return route.auto === true && route.target !== 'new' ? route : null
}

/** The Slack messages a card stands for — its own and the series folded in; none for text or a note. */
export function hqIntakeMessages(
  card: Pick<HqIntake, 'channel' | 'ts'> & { more?: readonly string[] }
): { channel: string; ts: string }[] {
  if (hqIntakeHasNoSlackMessage(card)) {
    return []
  }
  return [...new Set([card.ts, ...(card.more ?? [])])].map((ts) => ({ channel: card.channel, ts }))
}

/** `on`: the chat took it; off: no chat has it now (back with the owner, or he cancelled the send). */
export type HqRouterTaken = (
  card: Pick<HqIntake, 'channel' | 'ts'> & { more?: readonly string[] },
  on: boolean
) => void

/** Puts the 🤖 on (or takes it off) every message of the card; Slack's refusal is logged, never thrown. */
export function hqRouterTakenMarker(deps: {
  name: () => string | null
  react: (channel: string, ts: string, name: string, on: boolean) => Promise<unknown>
  warn?: (message: string) => void
}): HqRouterTaken {
  return (card, on) => {
    const name = deps.name()
    if (!name) {
      return
    }
    for (const message of hqIntakeMessages(card)) {
      void Promise.resolve()
        .then(() => deps.react(message.channel, message.ts, name, on))
        .catch((error: unknown) =>
          deps.warn?.(
            `[hq-router] 🤖 not ${on ? 'set' : 'taken off'}: ${error instanceof Error ? error.message : String(error)}`
          )
        )
    }
  }
}

/** The line a card's prompt names its own message by (hqIntakeSourceLines). */
export function routedCardInPrompt(prompt: string, card: HqIntake): boolean {
  if (hqIntakeHasNoSlackMessage(card) && card.channel !== 'clickup') {
    return false
  }
  return (
    (!!card.permalink && namesCard(prompt, card.permalink)) ||
    (!card.permalink &&
      prompt.startsWith(HQ_INTAKE_PROMPT_HEADS[0]) &&
      sourceSection(prompt.split('\n')).join('\n').startsWith(hqIntakeSourceLines(card).join('\n')))
  )
}

function namesCard(prompt: string, permalink: string): boolean {
  return sourceSection(prompt.split('\n')).some(
    (line) => line === `Message: ${permalink}` || line === `Source: ${permalink}`
  )
}

/**
 * The prompt's source lines: from its last «From:» up to the quoted message.
 * Why (T1 review): the quoted words are someone else's text. Why (Codex 03.12 r2): the owner's note above
 * goes verbatim and may hold its own «"""», «From:» or «Message:» lines — the quoted message is the last
 * «"""» pair (its text has none, `quotable`; nothing after it adds one), the real «From:» the last above it.
 */
function sourceSection(lines: readonly string[]): readonly string[] {
  // Why (Codex 03.12 r4): only a card's forward has source lines — other prompts (comments, replies) quote
  // someone else's words in blocks of their own.
  if (!HQ_INTAKE_PROMPT_HEADS.some((head) => lines[0]?.startsWith(head))) {
    return []
  }
  const quotes = lines.flatMap((line, index) => (line === '"""' ? [index] : []))
  const open = quotes.length >= 2 ? quotes.at(-2) : quotes.at(-1)
  const head = lines.slice(0, open ?? lines.length)
  const from = head.findLastIndex((line) => line.startsWith('From: '))
  // Why (Codex 03.12 r3): a prompt with no «From:» (a waiting reply) is no card's; its note is not a source.
  return from === -1 ? [] : head.slice(from)
}

/**
 * Router v3 T1 (03.12, 11:48 case): the open card a «Send» prompt is for, when the router already gave its
 * message to that same chat and the chat has not said «не моё» — the second copy is not sent.
 * Null when the send should go (another chat, a refusal, or a card the router never sent).
 */
export function hqIntakeAlreadyWith(
  prompt: string,
  chat: string,
  cards: readonly HqIntake[],
  sends: (key: string) => readonly HqRouterSend[]
): HqIntake | null {
  for (const card of cards) {
    if (card.conversationId || !card.permalink || !namesCard(prompt, card.permalink)) {
      continue
    }
    const live = sends(hqRouterLogKey(card)).some(
      (send) => send.chat === chat && send.refusedAt === null
    )
    if (live || (card.sent?.chat === chat && !card.notMine?.some((no) => no.chat === chat))) {
      return card
    }
  }
  return null
}

/**
 * Router v3 T1: a series message that joined a card the router already gave to a chat goes to that chat
 * too, once (router_sends by the message's own key), and gets its 🤖. False when no chat has the card or
 * that chat cannot take it — the message stays folded in the card for the owner.
 */
export async function hqRouterFollowSeries(
  card: HqIntake,
  next: Pick<
    HqIntake,
    'channel' | 'ts' | 'threadTs' | 'text' | 'links' | 'files' | 'permalink' | 'at'
  >,
  deps: Pick<
    HqRouterSendFirstDeps,
    'deliver' | 'sends' | 'recordSend' | 'candidate' | 'now' | 'taken'
  >
): Promise<boolean> {
  const live = deps.sends(hqRouterLogKey(card)).findLast((send) => send.refusedAt === null)
  const chat = live?.chat ?? (card.sent && !card.notMine?.length ? card.sent.chat : null)
  if (!chat) {
    return false
  }
  const key = hqRouterLogKey(next)
  const before = deps.sends(key)
  if (before.length > 0) {
    // Why (T1 review 3): sent to another chat as a card of its own, it is not this chat's.
    return before.some((send) => send.chat === chat && send.refusedAt === null)
  }
  const ready = await Promise.resolve(deps.candidate(chat)).catch(() => false)
  const at = deps.now()
  const {
    more: _more,
    lastAt: _lastAt,
    sent: _sent,
    notMine: _notMine,
    ownerTasks: _tasks,
    ...rest
  } = card
  const went =
    ready &&
    (await deps
      .deliver(chat, {
        ...rest,
        ts: next.ts,
        threadTs: next.threadTs,
        text: next.text,
        links: next.links,
        files: next.files,
        permalink: next.permalink,
        at: next.at
      })
      .catch(() => false))
  if (!went) {
    return false
  }
  deps.recordSend(key, chat, at)
  deps.taken?.(next, true)
  return true
}
