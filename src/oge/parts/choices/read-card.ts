import { parseSlackMessageRef, parseSlackThreadRef } from '../../../shared/hq-waiting-replies'
import type { OgeRow } from '../../store/oge-tx'

/** What became of a message. The owner's own: `chat` (one he picked or opened), `skipped`, `answered`.
 *  `left`: gone without his press, and the reason is on record. `unknown`: gone, and nobody wrote why. */
export type ChoiceAct = 'chat' | 'skipped' | 'answered' | 'router' | 'left' | 'unknown'
export const OWNER_ACTS: readonly ChoiceAct[] = ['chat', 'skipped', 'answered']

export type MessageKey = { channel: string; ts: string }
/** `raw` is Orca+'s own word for it. */
export type CardAct = { at: number; act: ChoiceAct; chat: string | null; raw: string }
export type OrcaDecision = { at: number; target: string; how: string }
export type SeenOnCard = {
  messages: MessageKey[]
  words: string | null
  madeAt: number
  acts: CardAct[]
}

type Json = Record<string, unknown>
const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null)
const list = (value: unknown): Json[] =>
  Array.isArray(value) ? value.filter((one) => typeof one === 'object' && one !== null) : []

function parse(value: unknown): unknown {
  try {
    return JSON.parse(String(value))
  } catch {
    return null
  }
}
const object = (value: unknown): Json => {
  const parsed = parse(value)
  return typeof parsed === 'object' && parsed !== null ? (parsed as Json) : {}
}

/** A Slack address is the time it was said; any other says nothing about time. */
export const saidAt = (ts: string): number =>
  /^\d+\.\d+$/.test(ts) ? Math.floor(Number(ts) * 1000) : 0

/** One press leaves its records within moments of each other. */
export const SAME_PRESS_MS = 60 * 1000

/** Every message on the card, by its own address: Orca+ joins a burst into one card. */
function messagesOn(kind: string, card: Json, replyParts: string[]): MessageKey[] {
  if (kind === 'slack-request') {
    // The scout's card: only a name and a link. The same comment may also have a card of its own.
    const comment = /^clickup:[^:]+:([^:]+)$/.exec(text(card.id) ?? '')?.[1]
    if (comment) {
      return keys('clickup', [`comment:${comment}`])
    }
    const slack = parseSlackMessageRef(text(card.link))
    return slack ? keys(slack.channel, [slack.ts]) : keys('scout', [text(card.id)])
  }
  if (kind === 'hq-waiting-reply') {
    const channel = slackChannelOf(card) ?? `wait-${String(card.waitingId)}`
    return keys(channel, [text(card.replyTs), ...replyParts])
  }
  const more = Array.isArray(card.more) ? card.more.map(text) : []
  const parts = list(card.dmParts).map((part) => text(part.ts))
  return keys(text(card.channel), [text(card.ts), ...more, ...parts])
}

const linkOf = (card: Json): string =>
  text(card.replyLink) ?? text(card.link) ?? text(card.questionLink) ?? ''
const slackChannelOf = (card: Json): string | undefined =>
  parseSlackThreadRef(linkOf(card))?.channel ??
  /[?&]channel=([CDG][A-Z0-9]+)/.exec(linkOf(card))?.[1]

/** Why a list of what may be copied: letters are forgotten by Orca+ after 30 days, and a copy would outlive that. */
const COPIED_CHANNEL = /^(?:[CDG][A-Z0-9]+|clickup|gitlab|github)$/
const COPIED_LINK = /^https:\/\/[^/?#]*(?:clickup|gitlab|github)[^/?#]*\//

/** What the card says; a burst is one text, and each of its messages gets the whole of it. */
function wordsOn(kind: string, card: Json): string | null {
  if (kind !== 'hq-waiting-reply') {
    return COPIED_CHANNEL.test(text(card.channel) ?? '') ? text(card.text) : null
  }
  return slackChannelOf(card) || COPIED_LINK.test(linkOf(card)) ? text(card.reply) : null
}

const keys = (channel: string | null, all: (string | null)[]): MessageKey[] =>
  channel === null || all[0] === null
    ? []
    : [...new Set(all.filter((ts) => ts !== null))].map((ts) => ({ channel, ts }))

const BY_ACTION: Record<string, ChoiceAct> = {
  sent: 'chat',
  skipped: 'skipped',
  'router-sent': 'router',
  'joined-answer': 'left',
  'note-closed': 'left'
}

/** A chat had it without a press on the card: `sent` is written only once a chat took the message. */
function delivered(kind: string, card: Json, messages: MessageKey[], madeAt: number): SeenOnCard[] {
  const sent = card.sent as Json | null | undefined
  const chat = text(sent?.chat)
  const at = Number(sent?.at)
  if (chat === null || !Number.isFinite(at)) {
    return []
  }
  // A later message joins a sent card only after it followed the first into the same chat.
  return messages.map((message) => ({
    messages: [message],
    words: wordsOn(kind, card),
    madeAt,
    acts: [{ at: Math.max(at, saidAt(message.ts)), act: 'router', chat, raw: 'card-sent' }]
  }))
}

/** What Orca+ keeps about one card, as it was at each closing: a card raised again is the same row. */
export function readCard(row: OgeRow): SeenOnCard[] {
  const kind = String(row.kind)
  const card = object(row.ref_id)
  const marks = list(parse(row.marks))
  const near = (rows: Json[], at: number): string | null =>
    text(rows.find((one) => Math.abs(Number(one.at) - at) < SAME_PRESS_MS)?.chat)

  const closed = (raw: string, at: number, ref: Json): CardAct => {
    if (raw.startsWith('reply:')) {
      return { at, act: 'answered', chat: null, raw: 'reply' }
    }
    const act = BY_ACTION[raw] ?? 'unknown'
    if (act === 'chat' || act === 'router') {
      // The card itself names a chat only when one had the message before he pressed.
      const sent = text((ref.sent as Json | null | undefined)?.chat)
      const chat = near(marks, at) ?? near(list(parse(row.binds)), at) ?? sent
      return { at, act, chat, raw }
    }
    const asked = kind === 'hq-waiting-reply' && row.resolved_at !== null
    return act === 'unknown' && asked && Number(row.resolved_at) <= at + SAME_PRESS_MS
      ? { at, act: 'left', chat: null, raw: 'question-closed' }
      : { at, act, chat: null, raw }
  }

  const passes = list(parse(row.passes))
  const passOf = (ref: Json): Json | undefined => passes.find((one) => one.ts === ref.replyTs)
  /** The waiting holds only its latest answer; an earlier one is in the event of its passing on. */
  const partsOf = (ref: Json): string[] => {
    const said = passOf(ref)?.parts ?? ref.replyParts
    const now = row.reply_ts === ref.replyTs ? (text(row.reply_parts)?.split(',') ?? []) : []
    return Array.isArray(said) ? said.filter((one) => text(one) !== null).map(String) : now
  }

  const passed = (ref: Json): CardAct | null => {
    const event = passOf(ref)
    if (kind !== 'hq-waiting-reply' || !event) {
      return null
    }
    const at = Number(event.at)
    if (event.skipped) {
      return { at, act: 'skipped', chat: null, raw: 'reply-skipped' }
    }
    const chat = text(event.to) ?? text(event.asker)
    // Orca+ never passes an answer marked `byHand` by itself, and closes a card as `sent` only when he approved it.
    const his =
      ref.byHand === true ||
      closings.some((one) => one.raw === 'sent' && (one.ref as Json).replyTs === ref.replyTs)
    return { at, act: his ? 'chat' : 'router', chat, raw: 'reply-passed' }
  }

  const closings = list(parse(row.closes)).map((one) => ({ ...one, ref: object(one.ref) }) as Json)
  // Every press leaves an event. A closing beside older ones without its own is a repair of the base.
  if (row.done_at !== null && closings.length === 0) {
    closings.push({ at: row.done_at, raw: row.done_action, ref: card, made: row.created_at })
  }
  const picks = list(parse(row.picks)).map((one) => pick(one, 'owner_choice'))
  const moved = marks.filter(
    ({ at }) => !closings.some((one) => Math.abs(Number(one.at) - Number(at)) < SAME_PRESS_MS)
  )
  const messages = messagesOn(kind, card, partsOf(card))
  return [
    {
      messages,
      words: wordsOn(kind, card),
      madeAt: Number(row.created_at),
      acts: [...picks, ...moved.map((one) => pick(one, 'mark')), passed(card)].filter(
        (one) => one !== null
      )
    },
    ...delivered(kind, card, messages, Number(row.created_at)),
    ...closings.flatMap((one) => {
      const ref = one.ref as Json
      const act = passed(ref) ?? closed(String(one.raw), Number(one.at), ref)
      const on = messagesOn(kind, ref, partsOf(ref))
      const madeAt = Number(one.made)
      return [
        { messages: on, words: wordsOn(kind, ref), madeAt, acts: [act] },
        ...delivered(kind, ref, on, madeAt)
      ]
    })
  ]
}

const pick = (one: Json, raw: string): CardAct => ({
  at: Number(one.at),
  act: 'chat',
  chat: text(one.chat),
  raw
})

/** What Orca+ offered. An answer is always meant for the chat that asked. */
export function orcaDecision(row: OgeRow): OrcaDecision | null {
  const card = object(row.ref_id)
  if (row.kind === 'hq-waiting-reply') {
    const asker = text(card.sessionId)
    return asker === null ? null : { at: Number(row.created_at), target: asker, how: 'asked' }
  }
  const route = object(row.route)
  const target = text(route.target)
  return target === null ? null : { at: Number(route.at), target, how: String(route.how) }
}
