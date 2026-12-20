import { incomingHash } from '../../hq-today/hq-incoming-hold'
import type { IncomingOrigin } from '../../hq-today/hq-incoming-origin'
import type { PulseCore } from './pulse-core'
import { incomingKeys, incomingManual, reviewActions } from '../../hq-today/hq-incoming-hold'
import type { PulseInboxInput, PulseInboxItem } from '../../../shared/pulse-types'
import { isIncomingReview } from '../../../shared/hq-incoming-review'

// These are admission receipts. Event keys are opaque and never include a message body.
export const INCOMING_TABLES = `
CREATE TABLE IF NOT EXISTS hq_incoming_links(
 operation TEXT PRIMARY KEY, inbox TEXT NOT NULL, identity TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS hq_incoming_origins (
 event TEXT PRIMARY KEY, metadata TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS hq_incoming_activation(id INTEGER PRIMARY KEY, armed INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS hq_incoming_since (id INTEGER PRIMARY KEY, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS hq_incoming_packets(operation TEXT PRIMARY KEY, fingerprint TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS hq_incoming_legacy(operation TEXT PRIMARY KEY, session TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS hq_incoming_staging(operation TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS hq_incoming_events (
 event TEXT PRIMARY KEY, operation TEXT
);
CREATE TABLE IF NOT EXISTS hq_incoming_operations (
 operation TEXT PRIMARY KEY, item TEXT NOT NULL, snapshot TEXT NOT NULL,
 session TEXT, message TEXT, state TEXT NOT NULL, provider TEXT NOT NULL, changes INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS hq_incoming_operation_item ON hq_incoming_operations(item);
CREATE TABLE IF NOT EXISTS hq_incoming_feedback (
 provider TEXT NOT NULL, outcome TEXT NOT NULL, changes INTEGER NOT NULL, n INTEGER NOT NULL,
 PRIMARY KEY(provider,outcome,changes)
);`

export function recordOrigin(core: PulseCore, event: string, source: IncomingOrigin | undefined) {
  if (!source?.sourceAccount) {
    return
  }
  // The first capture owns this event. A reread from another account must never rebind it.
  core.db
    .prepare('INSERT OR IGNORE INTO hq_incoming_origins(event,metadata) VALUES (?,?)')
    .run(event, JSON.stringify(source))
}
export function readOrigin(core: PulseCore, event: string): IncomingOrigin | undefined {
  const raw = core.db.prepare('SELECT metadata FROM hq_incoming_origins WHERE event=?').get(event)
  return typeof raw?.metadata === 'string' ? JSON.parse(raw.metadata) : undefined
}

export function hasIncomingAttempt(core: PulseCore, id: string) {
  return !!core.db
    .prepare(
      "SELECT 1 FROM hq_incoming_operations WHERE item=? AND state IN ('reserved','queued','unknown','accepted') LIMIT 1"
    )
    .get(incomingHash(id))
}
export function incomingHeld(core: PulseCore, keys: string[]) {
  return (
    !!keys.length &&
    !!core.db
      .prepare(
        'SELECT 1 FROM hq_incoming_events WHERE event IN (SELECT value FROM json_each(?)) LIMIT 1'
      )
      .get(JSON.stringify(keys))
  )
}
export function pinIncoming(core: PulseCore, keys: string[]) {
  if (!keys.length) {
    return
  }
  core.db
    .prepare('INSERT OR IGNORE INTO hq_incoming_since(id,at) VALUES(1,?)')
    .run(core.clock.now())
  core.db
    .prepare('INSERT OR IGNORE INTO hq_incoming_events(event) SELECT value FROM json_each(?)')
    .run(JSON.stringify(keys))
}
export function reviewInboxActions(
  core: PulseCore,
  input: PulseInboxInput,
  prior?: PulseInboxItem
) {
  const keys = incomingKeys(input)
  if (isIncomingReview(prior) || (keys.length && (incomingManual() || incomingHeld(core, keys)))) {
    pinIncoming(core, keys)
    return reviewActions()
  }
  return input.actions ?? []
}

export function submissionBoundary(open: () => PulseCore) {
  function release(core: PulseCore, id: string, item?: string) {
    const result = core.db
      .prepare(`UPDATE hq_incoming_operations SET state='rejected'
      WHERE operation=? AND state='reserved' AND (? IS NULL OR item=?)
      AND operation IN (SELECT operation FROM hq_incoming_staging)`)
      .run(id, item ?? null, item ?? null)
    if (!result.changes) {
      return false
    }
    // Keep the source pinned after a failed preparation. Revoke the old launcher's right to submit.
    core.db.prepare('UPDATE hq_incoming_events SET operation=NULL WHERE operation=?').run(id)
    core.db.prepare('DELETE FROM hq_incoming_staging WHERE operation=?').run(id)
    return true
  }
  return {
    recoverUnsubmitted() {
      const core = open()
      core.transaction(() => {
        for (const row of core.db.prepare('SELECT operation FROM hq_incoming_staging').all()) {
          release(core, String(row.operation))
        }
      })
    },
    abandon(id: string, item: string) {
      const core = open()
      return core.transaction(() => release(core, id, incomingHash(item)))
    },
    fingerprint(id: string) {
      const row = open()
        .db.prepare('SELECT fingerprint FROM hq_incoming_packets WHERE operation=?')
        .get(id)
      return typeof row?.fingerprint === 'string' ? row.fingerprint : null
    },
    legacyWithdrawn(id: string) {
      return !!open()
        .db.prepare(`SELECT 1 FROM hq_incoming_legacy l JOIN hq_incoming_operations o
        ON l.operation=o.operation AND l.session=o.session WHERE l.operation=? AND o.state='rejected'`)
        .get(id)
    },
    legacy(id: string, session?: string) {
      const core = open()
      if (session) {
        core.db
          .prepare('INSERT OR IGNORE INTO hq_incoming_legacy VALUES(?,?)')
          .run(id, incomingHash(session))
      }
      const row = core.db
        .prepare('SELECT session FROM hq_incoming_legacy WHERE operation=?')
        .get(id)
      return typeof row?.session === 'string' ? row.session : null
    },
    begin(id: string, item: string, session: string, fingerprint?: string) {
      const core = open()
      return core.transaction(() => {
        const ready = core.db
          .prepare(`UPDATE hq_incoming_operations SET state='unknown'
          WHERE operation=? AND item=? AND session=? AND state='reserved'
          AND operation IN (SELECT operation FROM hq_incoming_staging)`)
          .run(id, incomingHash(item), incomingHash(session))
        if (!ready.changes) {
          return false
        }
        if (fingerprint) {
          core.db.prepare('INSERT INTO hq_incoming_packets VALUES(?,?)').run(id, fingerprint)
        }
        core.db.prepare('DELETE FROM hq_incoming_staging WHERE operation=?').run(id)
        return true
      })
    }
  }
}
