// Custom build (pulse-read-cache): the last reads of inbox/journal, kept while their table's
// generation holds. Pollers ask the same question every minute with `since = now - window`, so the
// `since` is rounded down to the hour for the key and the exact cut is made here in JS.
import type { HqJournalEntry, HqJournalQuery } from '../../../shared/hq-journal'
import type { PulseInboxItem } from '../../../shared/pulse-types'
import type { PulseCore } from './pulse-core'
import { listInbox, type ListInboxOptions } from './pulse-inbox'
import { listJournal } from './pulse-journal'

const HOUR_MS = 60 * 60 * 1000

export function floorToHour(at: number): number {
  return Math.floor(at / HOUR_MS) * HOUR_MS
}

type Entry<T> = { generation: string; rows: readonly T[] }

export class PulseReadCache<T> {
  private readonly entries = new Map<string, Entry<T>>()
  private rowCount = 0

  /** `maxRows` bounds the rows kept over all entries; a bigger result than a quarter of it is not
   *  kept (full-history reads would hold several copies of the whole inbox). */
  constructor(
    private readonly size = 16,
    private readonly maxRows = 4000
  ) {}

  /** Rows for `key` at `generation`; `load` runs only on a miss. The caller gets its own copy of
   *  every row, so an edit to a returned row never reaches the next reader. */
  read(key: string, generation: string, load: () => T[], keep?: (row: T) => boolean): T[] {
    const hit = this.entries.get(key)
    if (hit && hit.generation === generation) {
      // Why: Map keeps insertion order, so re-inserting marks the entry as the newest.
      this.entries.delete(key)
      this.entries.set(key, hit)
      // Why: cut before copying, so a minute poll copies only the rows it returns.
      return structuredClone(keep ? hit.rows.filter(keep) : hit.rows) as T[]
    }
    const rows = load()
    this.drop(key)
    if (rows.length <= this.maxRows / 4) {
      this.entries.set(key, { generation, rows: structuredClone(rows) })
      this.rowCount += rows.length
    }
    while (this.entries.size > this.size || this.rowCount > this.maxRows) {
      const oldest = this.entries.keys().next().value
      if (oldest === undefined) {
        break
      }
      this.drop(oldest)
    }
    return keep ? rows.filter(keep) : rows
  }

  private drop(key: string): void {
    const entry = this.entries.get(key)
    if (entry) {
      this.rowCount -= entry.rows.length
      this.entries.delete(key)
    }
  }

  clear(): void {
    this.entries.clear()
    this.rowCount = 0
  }
}

/** listInbox/listJournal over one cache each; every caller of PulseDb reads through these. */
export function pulseCachedReads(core: () => PulseCore) {
  const inbox = new PulseReadCache<PulseInboxItem>()
  const journal = new PulseReadCache<HqJournalEntry>()
  return {
    listInbox(options: ListInboxOptions = {}): PulseInboxItem[] {
      const { since, doneSince } = options
      // Why: no LIMIT on inbox reads, so rows of the rounded-down hour can be cut afterwards.
      const query = {
        ...options,
        ...(since === undefined ? {} : { since: floorToHour(since) }),
        ...(doneSince === undefined ? {} : { doneSince: floorToHour(doneSince) })
      }
      const keep =
        since === undefined && doneSince === undefined
          ? undefined
          : (item: PulseInboxItem) =>
              (since === undefined || item.createdAt >= since) &&
              (doneSince === undefined || (item.doneAt ?? -Infinity) >= doneSince)
      // Why: a read limited to some kinds depends on rows of those kinds only (`keep` and the other
      // options are ANDed with the kind test), so writes to other kinds, mostly agent-finished
      // cards every few seconds, need not drop it.
      const kinds = options.kinds ?? (options.kind === undefined ? undefined : [options.kind])
      return inbox.read(
        JSON.stringify(query),
        core().generation('inbox', kinds),
        () => listInbox(core(), query),
        keep
      )
    },
    listJournal(query: HqJournalQuery = {}): HqJournalEntry[] {
      const since = query.since
      // Why: newest first, the rows older than `since` sit after every newer one, so cutting them
      // after LIMIT leaves exactly the rows the exact query returns. Oldest first they would take
      // the LIMIT's places, so that order keeps its exact `since`.
      const rounded = since !== undefined && !query.oldestFirst
      const sql = rounded ? { ...query, since: floorToHour(since) } : query
      return journal.read(
        JSON.stringify(sql),
        core().generation('journal'),
        () => listJournal(core(), sql),
        rounded ? (entry) => entry.at >= since : undefined
      )
    }
  }
}
