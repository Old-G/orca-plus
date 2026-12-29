import { ledgerMessages, ledgerVersion } from '../../../shared/hq-ledger-version'
import { createHash } from 'node:crypto'
import type { HqIntake } from '../../../shared/hq-slack-intake'
import type { PulseCore } from './pulse-core'
import { text } from './pulse-row-fields'

export const INTAKE_TURN_TABLE = `
CREATE TABLE IF NOT EXISTS hq_intake_turns (
  event TEXT PRIMARY KEY, operation TEXT NOT NULL, message TEXT NOT NULL,
  chat TEXT NOT NULL, scope TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS hq_project_turns (operation TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS hq_turn_presses (operation TEXT PRIMARY KEY, press TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS hq_legacy_intake_skips (
  thread TEXT NOT NULL, operation TEXT NOT NULL, PRIMARY KEY(thread,operation)
);
CREATE INDEX IF NOT EXISTS hq_intake_operation ON hq_intake_turns(operation);
`

/** Opens the operation that holds a card while its parts go to several projects; no chat has that turn. */
export const HQ_SPLIT_TURN = 'split-'

export type IntakeTurn = {
  operation: string
  message: string
  chat: string
  scope: string
}

const partEvents = (events: Map<string, string>, slug: string): Map<string, string> =>
  new Map(
    [...events].map(([key, ts]) => [
      createHash('sha256')
        .update(JSON.stringify([key, slug]))
        .digest('hex'),
      ts
    ])
  )

/** What a card out in parts is held by: an edit of its words must find the same parts. */
export function splitEvents(card: HqIntake): Map<string, string> {
  return card.conversationId
    ? new Map([[createHash('sha256').update(ledgerMessages(card)).digest('hex'), card.ts]])
    : turnEvents({ ...card, splitPart: undefined })
}

/** Every event a split of this card may be on record with: before `splitEvents` it was the card's words. */
export const splitEventsEver = (card: HqIntake): Map<string, string> =>
  new Map([...splitEvents(card), ...turnEvents({ ...card, splitPart: undefined })])

/** The events a turn of this card may be on record with. */
const recordedEvents = (card: HqIntake): Map<string, string> =>
  card.splitPart ? partEvents(splitEventsEver(card), card.splitPart) : turnEvents(card)

export function turnEvents(card: HqIntake): Map<string, string> {
  if (card.splitPart) {
    // Why: each project's part is a turn of its own, beside the card's and the other parts'.
    return partEvents(splitEvents(card), card.splitPart)
  }
  // A ledger thread keeps its root while each later reply has a distinct card.
  if (card.conversationId) {
    const event = createHash('sha256').update(ledgerVersion(card)).digest('hex')
    return new Map([[event, card.ts]])
  }
  return new Map(
    [card.ts, ...(card.more ?? [])].map((ts) => [
      createHash('sha256')
        .update(JSON.stringify([card.channel, ts]))
        .digest('hex'),
      ts
    ])
  )
}

function legacyThread(card: HqIntake) {
  return createHash('sha256')
    .update(JSON.stringify([card.channel, card.conversationId, card.ts]))
    .digest('hex')
}

function lookupEvents(c: PulseCore, card: HqIntake, includeSkipped = false) {
  const keys = recordedEvents(card)
  if (!card.conversationId || card.splitPart) {
    return keys
  }
  splitEvents(card).forEach((ts, key) => keys.set(key, ts))
  const legacy = [
    ['ledger', card.channel, card.conversationId, card.ts, card.lastTs ?? card.ts],
    [card.channel, card.ts]
  ]
  // Skipping a legacy ledger card never releases a separate direct-message reservation.
  for (const parts of legacy) {
    const key = createHash('sha256').update(JSON.stringify(parts)).digest('hex')
    if (
      includeSkipped ||
      !c.db
        .prepare(`SELECT 1 FROM hq_intake_turns t JOIN hq_legacy_intake_skips s
      ON t.operation=s.operation WHERE t.event=? AND s.thread=?`)
        .get(key, legacyThread(card))
    ) {
      keys.set(key, card.ts)
    }
  }
  return keys
}

// Keep only identifiers while a submitted turn is unresolved. A rekeyed burst still finds its turn.
export function intakeTurns(core: () => PulseCore) {
  return {
    any: () => !!core().db.prepare('SELECT 1 FROM hq_intake_turns LIMIT 1').get(),
    lookup(card: HqIntake) {
      const keys = lookupEvents(core(), card)
      const rows = core()
        .db.prepare('SELECT * FROM hq_intake_turns WHERE event IN (SELECT value FROM json_each(?))')
        .all(JSON.stringify([...keys.keys()]))
      const first = rows[0]
      if (!first) {
        return null
      }
      const operation = text(first, 'operation')
      return {
        operation,
        legacy:
          !!card.conversationId &&
          !card.splitPart &&
          !splitEventsEver(card).has(text(first, 'event')),
        message: text(first, 'message'),
        chat: text(first, 'chat'),
        scope: text(first, 'scope'),
        matched: new Set(
          rows
            .filter((row) => row.operation === operation)
            .map((row) => keys.get(text(row, 'event')))
        )
      }
    },
    /** How many messages the turn was sent with, whichever card asks about it. */
    size: (operation: string) =>
      core().db.prepare('SELECT 1 FROM hq_intake_turns WHERE operation=?').all(operation).length,
    hasProject(operation?: string) {
      return operation
        ? !!core().db.prepare('SELECT 1 FROM hq_project_turns WHERE operation=?').get(operation)
        : !!core().db.prepare('SELECT 1 FROM hq_project_turns LIMIT 1').get()
    },
    claim(
      card: HqIntake,
      turn: IntakeTurn,
      projectLead = false,
      also?: (c: PulseCore) => void
    ): boolean {
      const c = core()
      return c.transaction(() => {
        const split = turn.operation.startsWith(HQ_SPLIT_TURN)
        const events = [...(split ? splitEvents(card) : turnEvents(card)).keys()]
        if (
          c.db
            .prepare(
              'SELECT 1 FROM hq_intake_turns WHERE event IN (SELECT value FROM json_each(?)) LIMIT 1'
            )
            .get(JSON.stringify([...lookupEvents(c, card).keys()]))
        ) {
          return false
        }
        const insert = c.db.prepare('INSERT INTO hq_intake_turns VALUES(?,?,?,?,?)')
        for (const key of events) {
          insert.run(key, turn.operation, turn.message, turn.chat, turn.scope)
        }
        if (projectLead) {
          c.db.prepare('INSERT INTO hq_project_turns VALUES(?)').run(turn.operation)
        }
        also?.(c)
        return true
      })
    },
    message(operation: string, message: string) {
      core()
        .db.prepare('UPDATE hq_intake_turns SET message=? WHERE operation=?')
        .run(message, operation)
    },
    /** Which phones a turn on its way came from; null once it needs none of them. */
    press(operation: string, press: string | null) {
      const c = core()
      if (press === null) {
        c.db.prepare('DELETE FROM hq_turn_presses WHERE operation=?').run(operation)
      } else {
        c.db.prepare('INSERT OR REPLACE INTO hq_turn_presses VALUES(?,?)').run(operation, press)
      }
    },
    pressed: () =>
      core()
        .db.prepare(
          'SELECT * FROM hq_turn_presses WHERE operation IN (SELECT operation FROM hq_intake_turns)'
        )
        .all()
        .map((row) => ({ operation: text(row, 'operation'), press: text(row, 'press') })),
    skipLegacy(card: HqIntake) {
      const c = core()
      c.transaction(() => skipLegacyInTransaction(c, card))
    },
    // A burst can become several cards while queued. Release only the IDs accounted for by this card.
    acknowledge(operation: string, card: HqIntake, taken?: { chat: string; scope: string }) {
      const c = core()
      c.transaction(() => {
        if (card.splitPart && taken) {
          // Why in here: with neither a turn nor a chat on record, a part surely never went.
          c.db
            .prepare(`UPDATE hq_card_parts SET chat=?, scope=?, stop=NULL WHERE slug=? AND operation IN
              (SELECT operation FROM hq_intake_turns WHERE event IN (SELECT value FROM json_each(?)))`)
            .run(
              taken.chat,
              taken.scope,
              card.splitPart,
              JSON.stringify([...splitEventsEver(card).keys()])
            )
        }
        c.db
          .prepare(
            'DELETE FROM hq_intake_turns WHERE operation=? AND event IN (SELECT value FROM json_each(?))'
          )
          .run(operation, JSON.stringify([...recordedEvents(card).keys()]))
        if (
          !c.db.prepare('SELECT 1 FROM hq_intake_turns WHERE operation=? LIMIT 1').get(operation)
        ) {
          c.db.prepare('DELETE FROM hq_legacy_intake_skips WHERE operation=?').run(operation)
          c.db.prepare('DELETE FROM hq_project_turns WHERE operation=?').run(operation)
          c.db.prepare('DELETE FROM hq_turn_presses WHERE operation=?').run(operation)
        }
      })
    },
    forget(operation: string) {
      const c = core()
      c.transaction(() => {
        c.db.prepare('DELETE FROM hq_legacy_intake_skips WHERE operation=?').run(operation)
        c.db.prepare('DELETE FROM hq_project_turns WHERE operation=?').run(operation)
        c.db.prepare('DELETE FROM hq_turn_presses WHERE operation=?').run(operation)
        c.db.prepare('DELETE FROM hq_intake_turns WHERE operation=?').run(operation)
      })
    }
  }
}

// Called inside the same transaction that marks the exact ledger snapshot handled.
export function skipLegacyInTransaction(c: PulseCore, card: HqIntake) {
  if (!card.conversationId) {
    return
  }
  const current = splitEventsEver(card)
  for (const key of lookupEvents(c, card, true).keys()) {
    if (!current.has(key)) {
      c.db
        .prepare(`INSERT OR IGNORE INTO hq_legacy_intake_skips (thread, operation)
        SELECT ?,operation FROM hq_intake_turns WHERE event=?`)
        .run(legacyThread(card), key)
    }
  }
}
