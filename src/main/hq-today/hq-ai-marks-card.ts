// Custom build (owner 10.12, «чтобы в роутере создавалась карточка, где видно, в какой чат отправлено»): a
// Slack message a chat took by itself — a person's answer passed to the chat that waits, or one an agent
// passed on with --source — gets a Router card: «✓ went to <chat>», Open chat,
// Close, «Not right?», like a card the router sent by itself. A card already up for the message (the
// owner's 👾, a series) learns the chat instead of a second card. Nothing is sent to people or chats. Router T1b (owner 23.12): the chat's own reply in a
// thread raises no card, it only closes the one already up; nor does a message we wrote ourselves.
import type { PulseBellInput } from '../../shared/pulse-bell'
import type { PulseWaiting } from '../../shared/pulse-types'
import {
  HQ_INTAKE_TEXT_MAX,
  hqIntakeBellItem,
  hqIntakeKey,
  readHqIntake,
  type HqIntake
} from '../../shared/hq-slack-intake'
import type { HqAiMarkVia, HqSlackMessage } from './hq-ai-marks'
import type { HqOwnMessage } from './hq-own-message'
import { hqAnswerThreadOf } from './hq-intake-answers'
import { hqIntakeFallbackSummary, type HqIntakeDraft } from './hq-slack-intake-suggest'

export type HqAiCardVia = Extract<HqAiMarkVia, 'answer' | 'reply'> | 'agent'

export type HqAiCardDeps = {
  /** Open cards of the intake kind. */
  openCards: () => readonly { id: string; refId: string | null }[]
  add: (item: PulseBellInput) => void
  /** An open card's words and payload, in place. */
  rewrite: (id: string, item: PulseBellInput) => void
  /** The chat's name for «✓ went to <chat>»; null when unknown. */
  chatTitle: (chat: string) => string | null
  /** The Slack message itself (text, author, link) when the caller has no words for it; null unread. */
  readDraft: (message: HqSlackMessage, threadTs: string | null) => Promise<HqIntakeDraft | null>
  /** Router T1b: the owner, our agents or our accounts wrote it — no card. */
  own?: HqOwnMessage
  /** The owner already closed this message's card (by its key): an agent passing it on is no news. */
  decided?: (key: string) => boolean
  now: () => number
  warn?: (message: string) => void
}

/** What a caller knows of the messages a chat took: the first is the card's, the rest fold into it. */
export type HqAiCardInput = {
  messages: readonly HqSlackMessage[]
  chat: string
  via: HqAiCardVia
  /** The words when known here (a passed answer's); absent — read from Slack. */
  draft?: HqIntakeDraft
  /** The Slack thread the messages are in (a passed answer's); null at the top level. */
  threadTs?: string | null
  /** Owner 10.12: the chat that passed it on (`orca chat send --source`). */
  from?: string | null
}

export type HqAiCardOutcome = 'added' | 'updated' | 'kept' | 'unread' | 'own'

function covers(card: HqIntake, message: HqSlackMessage): boolean {
  return (
    card.channel === message.channel &&
    (card.ts === message.ts || card.lastTs === message.ts || !!card.more?.includes(message.ts))
  )
}

function cardMessages(card: HqIntake): string[] {
  return [card.ts, ...(card.more ?? []), ...(card.lastTs ? [card.lastTs] : [])]
}

/** Codex 10.12: a card a chat's take raised or rewrote while an intake poll ran is not in the poll's
 *  snapshot — the poll keeps it (and its «went to») instead of closing it as gone. */
export function hqKeepLiveAiCards(
  cards: Map<string, HqIntake>,
  snapshot: ReadonlyMap<string, string | null>,
  live: ReadonlyMap<string, string | null>,
  handled: ReadonlySet<string>
): void {
  for (const [key, payload] of live) {
    if (handled.has(key) || payload === (snapshot.get(key) ?? null)) {
      continue
    }
    const intake = readHqIntake(payload)
    if (!intake?.aiVia || !intake.sent) {
      continue
    }
    const card = cards.get(key)
    cards.set(key, card ? { ...card, sent: intake.sent, aiVia: intake.aiVia } : intake)
  }
}

/** The card the router shows for messages a chat took by itself; one per message. */
export async function hqAiTakenCard(
  deps: HqAiCardDeps,
  input: HqAiCardInput
): Promise<HqAiCardOutcome> {
  const [first, ...rest] = input.messages
  if (!first) {
    return 'kept'
  }
  const at = deps.now()
  const sent = { chat: input.chat, title: deps.chatTitle(input.chat), at }
  const tsSet = new Set(input.messages.map((message) => message.ts))
  // Why (owner 10.12): a card already up for the message — the owner's 👾, a series it joined — is the
  // one card; it learns the chat. One a chat already has («Already in work», sent) stays as it is.
  for (const item of deps.openCards()) {
    const card = readHqIntake(item.refId)
    if (!card || !input.messages.some((message) => covers(card, message))) {
      continue
    }
    // Why (Codex 10.12): a folded card the chat got only part of keeps its Send for the rest.
    if (card.sent || card.taken || !cardMessages(card).every((ts) => tsSet.has(ts))) {
      return 'kept'
    }
    deps.rewrite(item.id, hqIntakeBellItem({ ...card, sent, aiVia: input.via, ...fromOf(input) }))
    return 'updated'
  }
  if (
    input.via === 'reply' ||
    input.messages.every((message) => deps.decided?.(hqIntakeKey(message)))
  ) {
    return 'kept'
  }
  const draft =
    input.draft ?? (await deps.readDraft(first, input.threadTs ?? null).catch(() => null))
  if (!draft) {
    deps.warn?.(`[hq-ai-marks] card not raised: ${first.channel}:${first.ts} could not be read`)
    return 'unread'
  }
  const ts = input.messages.map((message) => message.ts)
  if (await deps.own?.({ channel: first.channel, ts, authorId: draft.authorSlackId })) {
    return 'own'
  }
  const more = rest.map((message) => message.ts).filter((ts) => ts !== draft.ts)
  const card: HqIntake = {
    ...draft,
    ...(more.length > 0 ? { more } : {}),
    repoId: null,
    project: null,
    summary: hqIntakeFallbackSummary(draft.text),
    sent,
    aiVia: input.via,
    ...fromOf(input)
  }
  deps.add(hqIntakeBellItem(card))
  return 'added'
}

export type HqDoneCardDeps = Pick<HqAiCardDeps, 'openCards'> & {
  close: (id: string) => void
  /** The newest chat that took the message finished it and its ✅ stands. */
  done: (channel: string, ts: string) => boolean
  /** The owner put his 👾 / 🆕 on it. */
  marked: (channel: string, ts: string) => boolean
}

/** Router T1b (owner 23.12): the chat finished and its ✅ is on the message — the card still up for it
 *  closes. A card with a message nobody finished, one another chat has, or the owner's own 👾 stays. */
export function hqCloseFinishedCards(
  deps: HqDoneCardDeps,
  mark: HqSlackMessage & { chat: string; liveChat: string }
): void {
  for (const item of deps.openCards()) {
    const card = readHqIntake(item.refId)
    // Why byHand: a card that came in Manual waits for the owner's own press.
    if (
      !card ||
      !covers(card, mark) ||
      card.taken ||
      card.pasted ||
      card.waitingReview ||
      card.byHand
    ) {
      continue
    }
    const messages = cardMessages(card)
    // Why: a conversation's card names only its first and last message, not what was said between.
    if (card.conversationId && card.lastTs && card.lastTs !== card.ts) {
      continue
    }
    // Why aiVia: a card the router itself sent settles on its own rules (hqRouterCloseDone).
    const stays = card.sent
      ? !card.aiVia || ![mark.chat, mark.liveChat].includes(card.sent.chat)
      : !!card.deliveryPending
    const marked = messages.some((ts) => deps.marked(card.channel, ts))
    if (!stays && !marked && messages.every((ts) => deps.done(card.channel, ts))) {
      deps.close(item.id)
    }
  }
}

function fromOf(input: HqAiCardInput): Pick<HqIntake, 'forwardedBy'> {
  return input.from ? { forwardedBy: input.from } : {}
}

function venueOf(channel: string): HqIntake['venue'] {
  return channel.startsWith('D') ? 'dm' : channel.startsWith('G') ? 'group' : 'channel'
}

/** A passed answer's words for its card — the waiting has them; no Slack read. */
export function hqAnswerCardDraft(
  waiting: PulseWaiting,
  first: HqSlackMessage
): HqIntakeDraft | undefined {
  if (!waiting.reply) {
    return undefined
  }
  return {
    channel: first.channel,
    ts: first.ts,
    threadTs: hqAnswerThreadOf(waiting.replyLink) ?? null,
    author: waiting.replyAuthor || 'Someone',
    authorSlackId: waiting.replyAuthorId ?? null,
    venue: venueOf(first.channel),
    text: waiting.reply.slice(0, HQ_INTAKE_TEXT_MAX),
    links: [],
    files: [],
    permalink: waiting.replyLink ?? null,
    at: Math.round(Number(first.ts) * 1000) || waiting.repliedAt || 0
  }
}
