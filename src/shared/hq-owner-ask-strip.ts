// Custom build (owner-asks, F1 25.12): «Your questions» — one line per chat he wrote in, in the order he
// wrote. The Mac and the phone draw this same model; nothing here depends on which chat is open.
import { hqOwnerAskUnread, type HqOwnerAskSeen } from './hq-owner-asks'

export type HqAskRowState = 'waiting' | 'answered' | 'stopped' | 'notSent' | 'read'

export type HqAskRow = {
  sessionId: string
  state: HqAskRowState
  /** The question the line stands for: the oldest unread answer, else the oldest still waiting. */
  ask: HqOwnerAskSeen
  /** His messages in this chat still waiting or unread. */
  open: number
  /** Where the line stands: his first message here that is not long read. */
  placedAt: number
}

export type HqAskStrip = {
  rows: HqAskRow[]
  /** Unread, asked over a day ago. */
  earlier: HqAskRow[]
  /** Read today, off the line already; the last read first. */
  read: HqAskRow[]
}

const DAY_MS = 24 * 60 * 60_000
/** Why: a line that vanished as he read it would shift the others under the pointer. */
export const HQ_ASK_READ_STAYS_MS = 15 * 60_000

/** An answer he has not read; the lines the next-answer key walks. */
export const hqAskRowReady = (row: HqAskRow): boolean =>
  row.state !== 'waiting' && row.state !== 'read'

export function hqOwnerAskStrip(asks: readonly HqOwnerAskSeen[], now: number): HqAskStrip {
  const chats = new Map<string, HqOwnerAskSeen[]>()
  for (const ask of asks.toSorted((a, b) => a.askedAt - b.askedAt)) {
    chats.set(ask.sessionId, [...(chats.get(ask.sessionId) ?? []), ask])
  }
  const strip: HqAskStrip = { rows: [], earlier: [], read: [] }
  for (const [sessionId, all] of chats) {
    const unread = all.find(hqOwnerAskUnread)
    // Why not `seenAt === null`: a message sent into a running turn may be on screen before its answer.
    const open = all.filter((ask) => ask.state === 'waiting' || hqOwnerAskUnread(ask))
    const fresh = all.filter(
      (ask) => ask.seenAt !== null && now - ask.seenAt < HQ_ASK_READ_STAYS_MS && !open.includes(ask)
    )
    const ask = unread ?? open[0] ?? all.findLast((entry) => entry.seenAt !== null)
    if (!ask) {
      continue
    }
    const placedAt = Math.min(
      ...(open.length + fresh.length > 0 ? [...open, ...fresh] : [ask]).map(
        (entry) => entry.askedAt
      )
    )
    const row: HqAskRow = {
      sessionId,
      state: open.includes(ask) ? ask.state : 'read',
      ask,
      open: open.length,
      placedAt
    }
    if (open.length === 0 && fresh.length === 0) {
      if (now - (ask.seenAt ?? 0) < DAY_MS) {
        strip.read.push(row)
      }
    } else if (now - ask.askedAt > DAY_MS) {
      strip.earlier.push(row)
    } else {
      strip.rows.push(row)
    }
  }
  const byPlace = (a: HqAskRow, b: HqAskRow): number => a.placedAt - b.placedAt
  strip.rows.sort(byPlace)
  strip.earlier.sort(byPlace)
  strip.read.sort((a, b) => (b.ask.seenAt ?? 0) - (a.ask.seenAt ?? 0))
  return strip
}

/** The answer after the one he opened last, in the order he asked; round again after the last. */
export function hqNextAnswer(strip: HqAskStrip, after: HqAskRow | null): HqAskRow | null {
  const ready = [...strip.earlier, ...strip.rows].filter(hqAskRowReady)
  return (
    (after &&
      ready.find((row) => row.placedAt > after.placedAt && row.sessionId !== after.sessionId)) ??
    ready[0] ??
    null
  )
}

/** The lines as they stood, with what is known now: none leaves, joins or moves while he aims at one. */
export function hqAskRowsHeld(shown: readonly HqAskRow[], next: readonly HqAskRow[]): HqAskRow[] {
  const now = new Map(next.map((row) => [row.sessionId, row]))
  return shown.map((row) => now.get(row.sessionId) ?? row)
}

/** Every message of the chat the same answer stands for. */
export function hqAsksReadTogether(asks: readonly HqOwnerAskSeen[], ask: HqOwnerAskSeen): string[] {
  const target = hqAskReadTarget(ask)
  return asks
    .filter(
      (other) =>
        other.sessionId === ask.sessionId &&
        hqOwnerAskUnread(other) &&
        hqAskReadTarget(other) === target
    )
    .map((other) => other.askId)
}

/** The message whose sight counts as reading the answer: its words, or his own when it ended without any. */
export const hqAskReadTarget = (ask: HqOwnerAskSeen): string | null =>
  ask.answerItemId ?? ask.itemId
