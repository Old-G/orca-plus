import type { DatabaseSync, SQLOutputValue, StatementSync } from 'node:sqlite'
import {
  OGE_QUIET_COLUMNS,
  type OgeEntity,
  type OgeEvent,
  type OgeFields,
  type OgeLink,
  type OgeValue
} from '../kernel/contract'

export type OgeRow = Record<string, SQLOutputValue>

/** The ready-made writes. Every change of a contract row leaves an event; nothing changed → no event. */
export class OgeTx {
  private readonly statements = new Map<string, StatementSync>()

  constructor(
    readonly db: DatabaseSync,
    readonly actor: string,
    readonly now: () => number = Date.now
  ) {}

  private sql(text: string): StatementSync {
    let statement = this.statements.get(text)
    if (!statement) {
      statement = this.db.prepare(text)
      this.statements.set(text, statement)
    }
    return statement
  }

  get(entity: OgeEntity, id: string): OgeRow | undefined {
    return this.sql(`SELECT * FROM ${entity} WHERE id = ?`).get(id)
  }

  all(query: string, ...values: OgeValue[]): OgeRow[] {
    return this.sql(query).all(...values)
  }

  /** Creates the row or changes only the named columns. Returns false when it already said so. */
  put(entity: OgeEntity, id: string, fields: OgeFields): boolean {
    const names = Object.keys(fields)
    const before = this.get(entity, id)
    if (!before) {
      const columns = ['id', ...names]
      this.sql(
        `INSERT INTO ${entity} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`
      ).run(id, ...names.map((name) => fields[name] ?? null))
      this.event(`${entity}.added`, entity, id, {})
      return true
    }
    const changed = names.filter((name) => before[name] !== (fields[name] ?? null))
    if (changed.length === 0) {
      return false
    }
    const loud = changed.filter((name) => !OGE_QUIET_COLUMNS.has(name))
    const sets = changed.map((name) => `${name} = ?`)
    if (entity === 'work' && loud.length > 0) {
      sets.push('rev = rev + 1')
    }
    this.sql(`UPDATE ${entity} SET ${sets.join(', ')} WHERE id = ?`).run(
      ...changed.map((name) => fields[name] ?? null),
      id
    )
    if (loud.length > 0) {
      this.event(`${entity}.changed`, entity, id, { columns: loud })
    }
    return true
  }

  /** Makes `links` the whole set `source` vouches for: what it no longer says is removed. */
  setLinks(source: string, links: readonly OgeLink[]): void {
    const key = (row: OgeRow): string =>
      [row.from_type, row.from_id, row.rel, row.to_type, row.to_id].join('\n')
    const wanted = new Map(
      links.map((link) => [
        [link.from.type, link.from.id, link.rel, link.to.type, link.to.id].join('\n'),
        link
      ])
    )
    for (const row of this.all('SELECT * FROM link WHERE source = ?', source)) {
      if (wanted.has(key(row))) {
        continue
      }
      this.sql(
        'DELETE FROM link WHERE from_type = ? AND from_id = ? AND rel = ? AND to_type = ? AND to_id = ?'
      ).run(row.from_type, row.from_id, row.rel, row.to_type, row.to_id)
      this.linkEvent('link.removed', key(row), source)
    }
    for (const [id, link] of wanted) {
      const added = this.sql('INSERT OR IGNORE INTO link VALUES (?, ?, ?, ?, ?, ?, ?)').run(
        link.from.type,
        link.from.id,
        link.rel,
        link.to.type,
        link.to.id,
        source,
        link.at
      )
      if (added.changes) {
        this.linkEvent('link.added', id, source)
      }
    }
  }

  private linkEvent(kind: string, id: string, source: string): void {
    const [fromType, fromId, rel, toType, toId] = id.split('\n')
    this.event(kind, fromType!, fromId!, { rel, toType, toId, source })
  }

  /** `dedupeKey`: the same key is written once, ever. Returns false for the repeat. */
  event(
    kind: string,
    entity: string,
    entityId: string,
    payload: Record<string, unknown>,
    dedupeKey: string | null = null
  ): boolean {
    const result = this.sql(
      `INSERT INTO event (at, actor, kind, entity, entity_id, payload, dedupe_key)
       VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (dedupe_key) DO NOTHING`
    ).run(this.now(), this.actor, kind, entity, entityId, JSON.stringify(payload), dedupeKey)
    return Number(result.changes) > 0
  }

  eventsAfter(seq: number, limit: number): OgeEvent[] {
    return this.all('SELECT * FROM event WHERE seq > ? ORDER BY seq LIMIT ?', seq, limit).map(
      (row) => ({
        seq: Number(row.seq),
        at: Number(row.at),
        actor: String(row.actor),
        kind: String(row.kind),
        entity: String(row.entity),
        entityId: String(row.entity_id),
        payload: JSON.parse(String(row.payload)) as Record<string, unknown>
      })
    )
  }

  state<T>(name: string): T | null {
    const row = this.sql('SELECT value FROM oge_state WHERE name = ?').get(name)
    return row ? (JSON.parse(String(row.value)) as T) : null
  }

  setState(name: string, value: unknown): void {
    this.sql(
      'INSERT INTO oge_state VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value'
    ).run(name, JSON.stringify(value))
  }
}
