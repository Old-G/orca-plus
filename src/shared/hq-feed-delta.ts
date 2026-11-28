// Custom build (p1c-feed-delta): `hq.feed` as a delta against the copy the screen already holds. The
// week's feed is ~4 MB and changes by a row or two per pulse write; the host sends every row's key in
// order and only the rows that are new or changed since the version the screen names. The host side
// (hashing, the versions it remembers) lives in main; this file is what both sides agree on.
import type { HqFeedConversation } from './hq-feed-ledger'
import type { HqJournalEntry, HqSession } from './hq-journal'
import type { HqFeedResult } from './hq-plus-screen'
import type { PulseInboxItem } from './pulse-types'

export const HQ_FEED_DELTA_SECTIONS = ['entries', 'sessions', 'inbox', 'conversations'] as const
export type HqFeedDeltaSection = (typeof HQ_FEED_DELTA_SECTIONS)[number]

/** One section: every row's key in order, and the rows the screen's copy lacks or holds stale. */
export type HqFeedDeltaPart = { ids: string[]; rows: Record<string, unknown> }

export type HqFeedDelta = {
  version: string
  /** The version the rows were left out against; null — every row is in `rows`. */
  basis: string | null
  /** Nothing changed since `basis`; `parts` is null and the screen keeps its copy. */
  same: boolean
  now: number
  parts: Record<HqFeedDeltaSection, HqFeedDeltaPart> | null
  /** The ledger's waiting places whole (small); null — the host sent no ledger. */
  waitingPlaces: Record<string, string> | null
}

/** What the screen keeps between calls: the version it names next time and the rows by key. */
export type HqFeedDeltaCopy = {
  version: string
  rows: Record<HqFeedDeltaSection, Map<string, unknown>>
  result: HqFeedResult
}

/** The feed's rows by section, in the order the screen draws them. */
export function hqFeedDeltaSections(result: HqFeedResult): Record<HqFeedDeltaSection, unknown[]> {
  return {
    entries: result.entries,
    sessions: result.sessions,
    inbox: result.inbox,
    conversations: result.ledger?.conversations ?? []
  }
}

function rowId(section: HqFeedDeltaSection, row: unknown): string {
  const field = section === 'sessions' ? 'sessionId' : 'id'
  const id: unknown = row && typeof row === 'object' ? Reflect.get(row, field) : undefined
  return typeof id === 'string' ? id : String(id)
}

/** Each row's key: its id, and id + NUL + n for the n-th repeat (NUL is in no real id), so a key always
 *  names one row. */
export function hqFeedDeltaKeys(section: HqFeedDeltaSection, rows: readonly unknown[]): string[] {
  const count = new Map<string, number>()
  return rows.map((row) => {
    const id = rowId(section, row)
    const n = count.get(id) ?? 0
    count.set(id, n + 1)
    return n === 0 ? id : `${id}\u0000${n}`
  })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isPart(value: unknown): value is HqFeedDeltaPart {
  return (
    isRecord(value) &&
    Array.isArray(value.ids) &&
    value.ids.every((id) => typeof id === 'string') &&
    isRecord(value.rows)
  )
}

/** The delta in an `hq.feed` answer, or null when the host answered the old way (no delta). */
export function readHqFeedDelta(value: unknown): HqFeedDelta | null {
  const delta = isRecord(value) ? value.delta : undefined
  if (
    !isRecord(delta) ||
    typeof delta.version !== 'string' ||
    (delta.basis !== null && typeof delta.basis !== 'string') ||
    typeof delta.same !== 'boolean' ||
    typeof delta.now !== 'number'
  ) {
    return null
  }
  if (delta.same) {
    return { ...(delta as HqFeedDelta), parts: null }
  }
  const parts = delta.parts
  if (!isRecord(parts) || !HQ_FEED_DELTA_SECTIONS.every((section) => isPart(parts[section]))) {
    return null
  }
  return delta as HqFeedDelta
}

/**
 * The screen's next copy from a delta, or null when the delta does not fit the copy (another basis, a
 * row it lacks) — then the screen asks again with no basis. A row the delta left out is the same object
 * as in the copy, so memoized rows do not redraw; `same` gives back the copy itself.
 */
export function applyHqFeedDelta(
  delta: HqFeedDelta,
  copy: HqFeedDeltaCopy | null
): HqFeedDeltaCopy | null {
  if (delta.basis !== null && copy?.version !== delta.basis) {
    return null
  }
  if (delta.same) {
    return copy && copy.version === delta.version ? copy : null
  }
  if (!delta.parts) {
    return null
  }
  const rows = {} as Record<HqFeedDeltaSection, Map<string, unknown>>
  const lists = {} as Record<HqFeedDeltaSection, unknown[]>
  for (const section of HQ_FEED_DELTA_SECTIONS) {
    const part = delta.parts[section]
    const kept = delta.basis === null ? null : (copy?.rows[section] ?? null)
    const next = new Map<string, unknown>()
    const list: unknown[] = []
    for (const key of part.ids) {
      const row = Object.hasOwn(part.rows, key) ? part.rows[key] : kept?.get(key)
      if (row === undefined) {
        return null
      }
      next.set(key, row)
      list.push(row)
    }
    rows[section] = next
    lists[section] = list
  }
  const result: HqFeedResult = {
    entries: lists.entries as HqJournalEntry[],
    sessions: lists.sessions as HqSession[],
    inbox: lists.inbox as PulseInboxItem[],
    now: delta.now,
    ...(delta.waitingPlaces
      ? {
          ledger: {
            conversations: lists.conversations as HqFeedConversation[],
            waitingPlaces: delta.waitingPlaces
          }
        }
      : {})
  }
  return { version: delta.version, rows, result }
}
