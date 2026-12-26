import { INCOMING_TABLES } from './pulse-incoming-index'
import { incomingReviews } from './pulse-incoming-reviews'
// Custom build (headquarters): metadata only, no model, no dispatch and no second network reader.
import { createHash } from 'node:crypto'
import {
  parseIntake,
  slackWatchCommand,
  type IntakeConnection,
  type WorkSource,
  type Provider
} from '../../../shared/hq-intake-event'
import type { HqIntake } from '../../../shared/hq-slack-intake'
import { CARD_PARTS_TABLE, cardParts } from './pulse-card-parts'
import { INTAKE_TURN_TABLE, intakeTurns } from './pulse-intake-turns'
import { finishDirectSend } from './pulse-inbox-card'
import type { PulseCore } from './pulse-core'
import { text, optionalText, optionalInteger, integer } from './pulse-row-fields'
import { emitPulseChanged } from './pulse-change-events'

export const INTAKE_TABLES = `
${INTAKE_TURN_TABLE}
${CARD_PARTS_TABLE}
${INCOMING_TABLES}
CREATE TABLE IF NOT EXISTS hq_watches (
  id INTEGER PRIMARY KEY AUTOINCREMENT, connection TEXT NOT NULL, provider TEXT NOT NULL,
  place TEXT NOT NULL, thread TEXT NOT NULL, work_id TEXT NOT NULL REFERENCES hq_work(work_id),
  room TEXT NOT NULL, phone INTEGER NOT NULL DEFAULT 0, UNIQUE(connection,place,thread)
);
CREATE INDEX IF NOT EXISTS hq_watch_by_work ON hq_watches(work_id,room);
CREATE TABLE IF NOT EXISTS hq_received (
  id INTEGER PRIMARY KEY AUTOINCREMENT, watch INTEGER NOT NULL REFERENCES hq_watches(id) ON DELETE CASCADE,
  delivery TEXT NOT NULL, message TEXT NOT NULL, version TEXT NOT NULL, received INTEGER NOT NULL,
  UNIQUE(watch,delivery), UNIQUE(watch,message,version)
);
CREATE TABLE IF NOT EXISTS hq_reactions (
  fingerprint TEXT PRIMARY KEY, state TEXT NOT NULL CHECK(state IN ('pending','confirmed','uncertain'))
);
CREATE TABLE IF NOT EXISTS hq_external_checks (
  fingerprint TEXT PRIMARY KEY, provider TEXT NOT NULL, reason TEXT NOT NULL,
  attempts INTEGER NOT NULL, last_at INTEGER NOT NULL
);`

function hash(fields: unknown[]) {
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex')
}
function owner(c: IntakeConnection) {
  return hash([c.provider, c.tenant, c.account])
}

export function watch(
  core: PulseCore,
  c: IntakeConnection,
  place: string,
  thread: string,
  workId: string,
  room: string,
  phone = false
) {
  return (
    core.db
      .prepare(`INSERT OR IGNORE INTO hq_watches(connection,provider,place,thread,work_id,room,phone)
    SELECT ?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM hq_work WHERE work_id=? AND room=?)`)
      .run(owner(c), c.provider, place, thread, workId, room, Number(phone), workId, room).changes >
    0
  )
}

export function receive(
  core: PulseCore,
  c: IntakeConnection,
  payload: unknown,
  delivery?: string,
  notify?: (workId: string) => void
) {
  const events = parseIntake(c, payload, delivery)
  if (!events.length) {
    return 0
  }
  const key = owner(c)
  const find = core.db
    .prepare(`SELECT a.id,a.work_id,a.phone FROM hq_watches a JOIN hq_work w USING(work_id,room)
    JOIN works p ON w.plan_key=p.key WHERE connection=? AND place=? AND thread=? AND p.gone_at IS NULL`)
  const matched = events.flatMap((e) => {
    const row = find.get(key, e.place, e.thread)
    return row
      ? [{ id: integer(row, 'id'), e, phone: row.phone === 1 ? text(row, 'work_id') : null }]
      : []
  })
  if (!matched.length) {
    return 0
  }
  const updates = new Set<string>()
  const count = core.transaction(() => {
    const insert = core.db
      .prepare(`INSERT OR IGNORE INTO hq_received(watch,delivery,message,version,received)
      SELECT ?,?,?,?,? WHERE EXISTS (SELECT 1 FROM hq_watches WHERE id=? AND connection=?)`)
    let n = 0
    for (const { id, e, phone } of matched) {
      const added = Number(
        insert.run(id, e.delivery, e.message, e.version, core.clock.now(), id, key).changes
      )
      n += added
      if (added && phone) {
        updates.add(phone)
      }
    }
    return n
  })
  if (count) {
    emitPulseChanged({ entities: new Set(['conversation']) })
    for (const id of updates) {
      notify?.(id)
    }
  }
  return count
}

function reactionKey(connection: string, place: string, message: string) {
  return hash([connection, place, message, 'eyes'])
}
export function workSources(core: PulseCore, id: string, room: string | null): WorkSource[] {
  return core.db
    .prepare(`SELECT w.*,r.id AS event,r.received,r.message,
    (SELECT COUNT(*) FROM hq_received WHERE watch=w.id) AS n
    FROM hq_watches w LEFT JOIN hq_received r ON r.id=(SELECT MAX(id) FROM hq_received WHERE watch=w.id)
    WHERE w.work_id=? AND w.room=? ORDER BY w.id`)
    .all(id, room)
    .map((row) => {
      const msg = optionalText(row, 'message')
      const place = text(row, 'place')
      const effect = msg
        ? core.db
            .prepare('SELECT state FROM hq_reactions WHERE fingerprint=?')
            .get(reactionKey(text(row, 'connection'), place, msg))
        : null
      return {
        provider: text(row, 'provider') as Provider,
        place,
        thread: text(row, 'thread'),
        last: optionalInteger(row, 'received'),
        count: integer(row, 'n'),
        phone: row.phone === 1,
        lastMessage: msg,
        event: optionalInteger(row, 'event'),
        reaction: (effect?.state ?? null) as WorkSource['reaction']
      }
    })
}

export function revoke(core: PulseCore, c: IntakeConnection) {
  return core.db.prepare('DELETE FROM hq_watches WHERE connection=?').run(owner(c)).changes
}

export type ReactionClaim = { fingerprint: string; channel: string; timestamp: string }

export function intake(core: () => PulseCore) {
  return {
    turns: intakeTurns(core),
    parts: cardParts(core),
    reviews: incomingReviews(core),
    finishDirectSend: (id: string, card: HqIntake) => finishDirectSend(core(), id, card),
    externalCheck(provider: string, fingerprint: string, reason: 'invalid' | 'unavailable' | null) {
      const store = core()
      if (!reason) {
        store.db.prepare('DELETE FROM hq_external_checks WHERE fingerprint=?').run(fingerprint)
        return 0
      }
      const now = store.clock.now()
      return store.transaction(() => {
        store.db.prepare('DELETE FROM hq_external_checks WHERE last_at < ?').run(now - 86_400_000)
        const row = store.db
          .prepare(`INSERT INTO hq_external_checks VALUES(?,?,?,1,?)
          ON CONFLICT(fingerprint) DO UPDATE SET attempts=attempts+1,
            last_at=excluded.last_at,reason=excluded.reason RETURNING attempts`)
          .get(fingerprint, provider, reason, now)
        return Number(row?.attempts)
      })
    },
    routeWatch: (
      c: IntakeConnection,
      place: string,
      thread: string
    ): { room: string; work: string; lead: string; revision: number } | false | null => {
      const db = core().db
      const row = db
        .prepare(`SELECT a.room,a.work_id,w.lead,w.revision,p.key,r.lead AS assigned
          FROM hq_watches a LEFT JOIN hq_work w USING(work_id,room)
          LEFT JOIN works p ON p.key=w.plan_key AND p.gone_at IS NULL
          LEFT JOIN hq_work_roles r ON r.work_id=w.work_id AND r.room=w.room AND r.original=w.lead
          WHERE a.connection=? AND a.place=? AND a.thread=?`)
        .get(owner(c), place, thread)
      if (!row) {
        return null
      }
      const lead = optionalText(row, 'assigned') ?? optionalText(row, 'lead')
      if (
        !row.key ||
        !lead ||
        !db
          .prepare(
            "SELECT 1 FROM sessions WHERE session_id=? AND workspace=? AND state<>'closed' AND closed_at IS NULL"
          )
          .get(lead, row.room)
      ) {
        return false
      }
      return {
        room: text(row, 'room'),
        work: text(row, 'work_id'),
        lead,
        revision: integer(row, 'revision')
      }
    },
    receive: (
      c: IntakeConnection,
      payload: unknown,
      delivery?: string,
      notify?: (id: string) => void
    ) => receive(core(), c, payload, delivery, notify),
    revoke: (c: IntakeConnection) => revoke(core(), c),
    finish: (fingerprint: string, status: 'confirmed' | 'uncertain') =>
      core()
        .db.prepare("UPDATE hq_reactions SET state=? WHERE fingerprint=? AND state='pending'")
        .run(status, fingerprint),
    async command(c: IntakeConnection, raw: unknown): Promise<boolean | ReactionClaim> {
      const cmd = slackWatchCommand.parse(raw)
      if (c.provider !== 'slack') {
        return false
      }
      const { headquarters } = await import('./pulse-headquarters')
      const store = core()
      return store.transaction(() => {
        const card = headquarters(store, cmd.room).cards.find((item) => item.workId === cmd.workId)
        if (!card?.result || card.result.token !== cmd.token) {
          return false
        }
        const key = owner(c)
        switch (cmd.action) {
          case 'watch':
            if (
              store.db
                .prepare(`UPDATE hq_watches SET room=?,phone=?
              WHERE connection=? AND place=? AND thread=? AND work_id=? AND room<>?`)
                .run(
                  cmd.room,
                  Number(cmd.phone === true),
                  key,
                  cmd.channel,
                  cmd.thread,
                  cmd.workId,
                  cmd.room
                ).changes
            ) {
              return true
            }
            store.db
              .prepare(`DELETE FROM hq_watches WHERE connection=? AND place=? AND thread=?
              AND NOT EXISTS(SELECT 1 FROM hq_work w JOIN works p ON w.plan_key=p.key
              WHERE w.work_id=hq_watches.work_id AND w.room=hq_watches.room AND p.gone_at IS NULL)`)
              .run(key, cmd.channel, cmd.thread)
            return watch(store, c, cmd.channel, cmd.thread, cmd.workId, cmd.room, cmd.phone)
          case 'remove':
            return (
              store.db
                .prepare(
                  'DELETE FROM hq_watches WHERE work_id=? AND room=? AND connection=? AND place=? AND thread=?'
                )
                .run(cmd.workId, cmd.room, key, cmd.channel, cmd.thread).changes > 0
            )
          case 'react': {
            if (!cmd.event || card.result.phase !== 'accepted' || card.result.stale) {
              return false
            }
            const event = store.db
              .prepare(`SELECT message FROM hq_received r JOIN hq_watches w ON w.id=r.watch
              WHERE r.id=? AND connection=? AND place=? AND thread=? AND room=? AND work_id=?
              AND r.id=(SELECT MAX(id) FROM hq_received WHERE watch=w.id)`)
              .get(cmd.event, key, cmd.channel, cmd.thread, cmd.room, cmd.workId)
            if (!event) {
              return false
            }
            const timestamp = text(event, 'message')
            const fingerprint = reactionKey(key, cmd.channel, timestamp)
            if (
              !store.db
                .prepare("INSERT OR IGNORE INTO hq_reactions VALUES (?,'pending')")
                .run(fingerprint).changes
            ) {
              return false
            }
            return { fingerprint, channel: cmd.channel, timestamp }
          }
        }
      })
    }
  }
}
