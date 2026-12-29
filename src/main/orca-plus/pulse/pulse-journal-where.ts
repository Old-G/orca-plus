// Custom build (pulse-main-stalls): listJournal's filters as a WHERE clause, out of pulse-journal.ts.
import type { SqliteBindings } from '../../sqlite/sqlite-statement'
import {
  HQ_JOURNAL_NEEDS_PARTIES,
  HQ_OWNER_CARD_SOURCES,
  type HqJournalQuery
} from '../../../shared/hq-journal'

/** `null` when the query can match nothing (an empty room list). */
export function journalWhere(query: HqJournalQuery): { sql: string; args: SqliteBindings } | null {
  const where: string[] = []
  const args: SqliteBindings = []
  if (query.workspaces) {
    if (query.workspaces.length === 0) {
      return null
    }
    where.push(`workspace IN (${query.workspaces.map(() => '?').join(', ')})`)
    args.push(...query.workspaces)
  }
  if (query.since !== undefined) {
    where.push('at >= ?')
    args.push(query.since)
  }
  if (query.afterEntry) {
    where.push('(at, rowid) > (SELECT at, rowid FROM journal WHERE id = ?)')
    args.push(query.afterEntry)
  }
  if (query.project) {
    // Why: records name a project by its slug or by its folder («Billing»), in either case.
    where.push('lower(project) = lower(?)')
    args.push(query.project)
  }
  if (query.needs) {
    const party = HQ_JOURNAL_NEEDS_PARTIES.find((candidate) => candidate === query.needs)
    if (party && party !== 'nobody') {
      // Custom build (pulse-main-stalls): a range on `needs` reads `journal_by_needs_at`; `substr()`
      // hid the column from every index, so «owner since a week» walked 36k rows by `at`.
      // ';' follows ':' in byte order, so the range holds exactly the values starting `<party>:`.
      where.push('needs >= ? AND needs < ?')
      args.push(`${party}:`, `${party};`)
    } else {
      where.push('needs = ?')
      args.push(query.needs)
    }
  }
  if (query.status) {
    where.push('status = ?')
    args.push(query.status)
  }
  for (const [column, value] of [
    ['address', query.address],
    ['session_id', query.sessionId],
    ['source', query.source],
    ['dedupe_key', query.dedupeKey],
    ['ref_id', query.refId]
  ] as const) {
    if (value) {
      where.push(`${column} = ?`)
      args.push(value)
    }
  }
  if (query.withoutOwnerCards) {
    where.push(
      `(source IS NULL OR source NOT IN (${HQ_OWNER_CARD_SOURCES.map(() => '?').join(', ')}))`
    )
    args.push(...HQ_OWNER_CARD_SOURCES)
  }
  if (query.kind) {
    const family = query.kind.endsWith('*') ? query.kind.slice(0, -1) : null
    if (family !== null) {
      where.push('substr(kind, 1, length(?)) = ?')
      args.push(family, family)
    } else {
      where.push('kind = ?')
      args.push(query.kind)
    }
  }
  return { sql: where.length > 0 ? ` WHERE ${where.join(' AND ')}` : '', args }
}
