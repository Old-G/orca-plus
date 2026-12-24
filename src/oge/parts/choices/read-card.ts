import { parseSlackThreadRef } from '../../../shared/hq-waiting-replies'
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

/** One press leaves its records within moments of each other. */
const SAME_PRESS_MS = 60 * 1000

/** Every message on the card, by its own address: Orca+ joins a burst into one card. */
function messagesOn(kind: string, card: Json, replyParts: unknown): MessageKey[] {
  if (kind === 'hq-waiting-reply') {
    const ts = text(card.replyTs)
    const url = text(card.replyLink) ?? text(card.link) ?? text(card.questionLink) ?? ''
    const channel =
      parseSlackThreadRef(url)?.channel ?? /[?&]channel=([CDG][A-Z0-9]+)/.exec(url)?.[1]
    const parts = Array.isArray(replyParts) ? replyParts.map(text) : []
    return keys(channel ?? `wait-${String(card.waitingId)}`, [ts, ...parts])
  }
  const more = Array.isArray(card.more) ? card.more.map(text) : []
  const parts = list(card.dmParts).map((part) => text(part.ts))
  return keys(text(card.channel), [text(card.ts), ...more, ...parts])
}

/** What the card says; a burst is one text, and each of its messages gets the whole of it. */
function wordsOn(kind: string, card: Json): string | null {
  if (kind !== 'hq-waiting-reply') {
    return text(card.text)
  }
  // Why: an answer without a link may be a letter, and letters are not copied (see `talks`).
  return (text(card.replyLink) ?? text(card.link) ?? text(card.questionLink))
    ? text(card.reply)
    : null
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

/** What Orca+ keeps about one card, as it was at each closing: a card raised again is the same row. */
export function readCard(row: OgeRow): SeenOnCard[] {
  const kind = String(row.kind)
  const card = object(row.ref_id)
  const answered = row.reply_ts === card.replyTs ? parse(row.reply_parts) : null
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

  const passed = (ref: Json): CardAct | null => {
    const event = list(parse(row.passes)).find((one) => one.ts === ref.replyTs)
    if (kind !== 'hq-waiting-reply' || !event) {
      return null
    }
    const at = Number(event.at)
    if (event.skipped) {
      return { at, act: 'skipped', chat: null, raw: 'reply-skipped' }
    }
    const chat = text(event.to) ?? text(event.asker)
    // Orca+ never passes an answer marked `byHand` by itself.
    return { at, act: ref.byHand === true ? 'chat' : 'router', chat, raw: 'reply-passed' }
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
  return [
    {
      messages: messagesOn(kind, card, answered),
      words: wordsOn(kind, card),
      madeAt: Number(row.created_at),
      acts: [...picks, ...moved.map((one) => pick(one, 'mark')), passed(card)].filter(
        (one) => one !== null
      )
    },
    ...closings.map((one) => {
      const ref = one.ref as Json
      const act = passed(ref) ?? closed(String(one.raw), Number(one.at), ref)
      return {
        messages: messagesOn(kind, ref, null),
        words: wordsOn(kind, ref),
        madeAt: Number(one.made),
        acts: [act]
      }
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
