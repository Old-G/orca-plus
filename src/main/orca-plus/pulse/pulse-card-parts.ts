// Custom build (hq-card-parts): one card sent to several projects. The card's messages stay reserved by a
// `split-…` turn, so every other way to send them finds it taken; each project's part is a row here.
import { randomUUID } from 'node:crypto'
import { HQ_PART_ON_ITS_WAY } from '../../../shared/hq-send-to-project'
import { HQ_INTAKE_KIND, readHqIntake, type HqIntake } from '../../../shared/hq-slack-intake'
import type { PulseInboxItem } from '../../../shared/pulse-types'
import { HQ_SPLIT_TURN, intakeTurns, splitEventsEver } from './pulse-intake-turns'
import type { PulseCore } from './pulse-core'
import { optionalText, text } from './pulse-row-fields'

export const CARD_PARTS_TABLE = `
CREATE TABLE IF NOT EXISTS hq_card_parts (
  operation TEXT NOT NULL, slug TEXT NOT NULL, name TEXT NOT NULL, place INTEGER NOT NULL,
  words TEXT NOT NULL, chat TEXT, scope TEXT, stop TEXT, PRIMARY KEY(operation, slug)
);`

export type CardPart = {
  slug: string
  name: string
  /** What the first press sends this project, whole: a repeat brings the same. */
  words: string
  chat: string | null
  scope: string | null
  /** Why the last try did not go. */
  stop: string | null
}

export function cardParts(core: () => PulseCore) {
  const turns = intakeTurns(core)
  const set = (operation: string, slug: string, change: Pick<CardPart, 'chat' | 'stop'>) =>
    void core()
      .db.prepare(
        'UPDATE hq_card_parts SET chat=?, stop=? WHERE operation=? AND slug=? AND chat IS NULL'
      )
      .run(change.chat, change.stop, operation, slug)
  return {
    of(card: HqIntake) {
      const lock = turns.lookup({ ...card, splitPart: undefined })
      if (!lock?.operation.startsWith(HQ_SPLIT_TURN)) {
        return null
      }
      const parts = core()
        .db.prepare('SELECT * FROM hq_card_parts WHERE operation=? ORDER BY place')
        .all(lock.operation)
        .map((row): CardPart => ({
          slug: text(row, 'slug'),
          name: text(row, 'name'),
          words: text(row, 'words'),
          chat: optionalText(row, 'chat'),
          scope: optionalText(row, 'scope'),
          stop: optionalText(row, 'stop')
        }))
      return { operation: lock.operation, matched: lock.matched, parts }
    },
    /** Whether a lead has a part of the card queued and has yet to take it. */
    waits(card: HqIntake): boolean {
      const parts = this.of(card)?.parts ?? []
      return parts.some(({ chat, slug }) => !chat && !!turns.lookup({ ...card, splitPart: slug }))
    },
    /** False when any message of the card is already on its way. */
    begin(card: HqIntake, parts: readonly Pick<CardPart, 'slug' | 'name' | 'words'>[]) {
      const operation = `${HQ_SPLIT_TURN}${randomUUID()}`
      return turns.claim(
        card,
        { operation, message: operation, chat: '', scope: 'split' },
        false,
        (c) => {
          const insert = c.db.prepare(
            'INSERT INTO hq_card_parts(operation, slug, name, place, words) VALUES(?,?,?,?,?)'
          )
          parts.forEach(({ slug, name, words }, place) =>
            insert.run(operation, slug, name, place, words)
          )
        }
      )
    },
    had: (operation: string, slug: string, chat: string) =>
      set(operation, slug, { chat, stop: null }),
    stop: (operation: string, slug: string, stop: string | null) =>
      set(operation, slug, { chat: null, stop }),
    /** Frees the card while it stays open. */
    release(card: HqIntake) {
      const c = core()
      c.transaction(() => releaseSplitInTransaction(c, card))
    },
    /** Takes an unsent part off the card; without parts the card is an ordinary one again. */
    leave(card: HqIntake, operation: string, slug: string) {
      const c = core()
      c.transaction(() => {
        c.db
          .prepare('DELETE FROM hq_card_parts WHERE operation=? AND slug=? AND chat IS NULL')
          .run(operation, slug)
        if (!c.db.prepare('SELECT 1 FROM hq_card_parts WHERE operation=?').get(operation)) {
          releaseSplitInTransaction(c, card)
        }
      })
    }
  }
}

/** Whether closing this row would erase a part a lead has yet to take. */
export function partHoldsRow(c: PulseCore, item: PulseInboxItem | null | undefined): boolean {
  const card = item?.kind === HQ_INTAKE_KIND ? readHqIntake(item.refId) : null
  return !!card && cardParts(() => c).waits(card)
}

/** The one refusal behind every close: before what a close does elsewhere, and again as it is written. */
export function refuseHeldClose(c: PulseCore, item: PulseInboxItem | null | undefined): void {
  if (partHoldsRow(c, item)) {
    throw new Error(HQ_PART_ON_ITS_WAY)
  }
}

/** Whether a card is out in parts: they are found by its messages, whatever those say now. */
export function splitHolds(c: PulseCore): (card: HqIntake | null) => boolean {
  const held = new Set(
    c.db
      .prepare(`SELECT event FROM hq_intake_turns WHERE operation LIKE '${HQ_SPLIT_TURN}%'`)
      .all()
      .map((row) => text(row, 'event'))
  )
  return (card) =>
    !!card && held.size > 0 && [...splitEventsEver(card).keys()].some((e) => held.has(e))
}

/** The card is closed or whole again: its messages are free, and parts nothing refers to go. */
export function releaseSplitInTransaction(c: PulseCore, card: HqIntake) {
  const freed = c.db
    .prepare(
      `DELETE FROM hq_intake_turns WHERE operation LIKE '${HQ_SPLIT_TURN}%' AND event IN (SELECT value FROM json_each(?))`
    )
    .run(JSON.stringify([...splitEventsEver(card).keys()])).changes
  if (freed) {
    c.db
      .prepare(
        'DELETE FROM hq_card_parts WHERE operation NOT IN (SELECT operation FROM hq_intake_turns)'
      )
      .run()
  }
}
