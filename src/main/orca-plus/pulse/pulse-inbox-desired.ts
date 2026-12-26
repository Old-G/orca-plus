import { refuseHeldClose, releaseSplitInTransaction, splitHolds } from './pulse-card-parts'
import { skipLegacyInTransaction } from './pulse-intake-turns'
import {
  HQ_INTAKE_KIND,
  hqIntakeBellItem,
  readHqIntake,
  type HqIntake
} from '../../../shared/hq-slack-intake'
import { ledgerVersion } from '../../../shared/hq-ledger-version'

import type { PulseInboxInput, PulseInboxItem } from '../../../shared/pulse-types'
import type { PulseCore } from './pulse-core'
import { optionalText } from './pulse-row-fields'

export function wantedCards(
  core: PulseCore,
  kind: string,
  desired: readonly (PulseInboxInput & { dedupeKey: string })[],
  gone: string
) {
  // Ledger polls can backfill a thread after its former contents were handled.
  // Compare before both replacement and insertion; a routing hint is not a new message.
  const ledgerKeys = new Set<string>()
  const settled = new Set<string>()
  const wanted = new Map(
    desired
      .filter((input) => {
        const card = kind === HQ_INTAKE_KIND ? readHqIntake(input.refId ?? null) : null
        if (!card?.conversationId) {
          return true
        }
        const version = ledgerVersion(card)
        ledgerKeys.add(input.dedupeKey)
        const old = core.db
          .prepare(`SELECT ref_id FROM inbox WHERE kind=? AND dedupe_key=? AND done_at IS NOT NULL
        AND (done_action IS NULL OR done_action != ?)`)
          .all(kind, input.dedupeKey, gone)
        const suppress = old.some((row) => {
          const previous = readHqIntake(optionalText(row, 'ref_id'))
          return previous && ledgerVersion(previous) === version
        })
        if (suppress) {
          settled.add(input.dedupeKey)
        }
        return !suppress
      })
      .map((input) => [input.dedupeKey, input])
  )

  const alreadyHandled = (key: string) =>
    !ledgerKeys.has(key) &&
    core.db
      .prepare(
        'SELECT 1 FROM inbox WHERE dedupe_key = ? AND done_at IS NOT NULL AND ' +
          '(done_action IS NULL OR done_action != ?) LIMIT 1'
      )
      .get(key, gone)
  return { wanted, settled, alreadyHandled }
}

/** Before a row is written: throws while a lead has a part of the card queued, else frees its messages. */
export function resolveLedgerSkip(
  core: PulseCore,
  existing: PulseInboxItem,
  change: 'read' | 'done',
  action?: string
) {
  const { kind, refId } = existing
  // Why not «gone»: it keeps the parts on record, and a sync must not fail over one row.
  if (change === 'done' && kind === HQ_INTAKE_KIND && action !== 'gone') {
    refuseHeldClose(core, existing)
    const card = readHqIntake(refId)
    if (card) {
      releaseSplitInTransaction(core, card)
    }
  }
  if (
    change === 'done' &&
    existing.doneAt === null &&
    kind === HQ_INTAKE_KIND &&
    (action === 'done' || action === 'skipped')
  ) {
    const card = readHqIntake(refId)
    if (card?.conversationId) {
      skipLegacyInTransaction(core, card)
    }
  }
}

type Wanted = PulseInboxInput & { dedupeKey: string }
/** The open rows a producer read before it worked out what it wants: key → payload. */
export type InboxSeen = ReadonlyMap<string, string | null>

const contentOf = (refId: string | null) => {
  const card = readHqIntake(refId)
  return card ? JSON.stringify({ ...card, deliveryPending: undefined }) : refId
}
const messagesOf = (card: HqIntake | null) =>
  !card || card.conversationId
    ? []
    : [card.ts, ...(card.more ?? [])].map((ts) => `${card.channel}|${ts}`)

/** Rows that changed after the producer read them: they stay as they are, and what it wants for their
 *  messages waits for its next pass. A send that began meanwhile keeps the messages it was sent with, and
 *  a card out in parts stays until each has gone or is left out, unless the new one still finds them. */
export function keepChangedRows(
  core: PulseCore,
  open: readonly PulseInboxItem[],
  wanted: Map<string, Wanted>,
  seen?: InboxSeen
): Set<string> {
  const split = splitHolds(core)
  const kept = new Set<string>()
  const keys: string[] = []
  const messages = new Set<string>()
  for (const { id, dedupeKey, refId } of open) {
    if (!dedupeKey) {
      continue
    }
    const live = readHqIntake(refId)
    // Why not an edit: the parts are found by the message, so its new words may show on the card.
    const held = split(live) && !split(readHqIntake(wanted.get(dedupeKey)?.refId ?? null))
    if (!seen && !held) {
      continue
    }
    const read = seen?.get(dedupeKey)
    let changed = held || read === undefined || contentOf(read) !== contentOf(refId)
    if (!changed && live?.deliveryPending) {
      const input = wanted.get(dedupeKey)
      const next = readHqIntake(input?.refId ?? null)
      changed = input
        ? !next?.deliveryPending &&
          // Why the done: the new send may come back, and a card saved as done is not closed again.
          (messagesOf(next).join() !== messagesOf(live).join() ||
            (!!next?.sent?.done && !live.sent?.done))
        : !readHqIntake(read ?? null)?.deliveryPending
    }
    if (changed) {
      kept.add(id)
      keys.push(dedupeKey)
      messagesOf(live).forEach((message) => messages.add(message))
    }
  }
  for (const [key, input] of wanted) {
    const { replaces } = input
    if (
      (replaces && keys.some((other) => other.startsWith(replaces))) ||
      messagesOf(readHqIntake(input.refId ?? null)).some((message) => messages.has(message))
    ) {
      wanted.delete(key)
      const own = open.find((row) => row.dedupeKey === key)
      if (own) {
        kept.add(own.id)
      }
    }
  }
  return kept
}

/** The «Delivering» badge is the live row's: only its turn's record changes it. */
export function withLiveBadge(input: Wanted, live: PulseInboxItem): Wanted {
  const card = readHqIntake(input.refId ?? null)
  const deliveryPending = readHqIntake(live.refId)?.deliveryPending
  if (!card || card.deliveryPending === deliveryPending) {
    return input
  }
  const { title, body, refId } = hqIntakeBellItem({ ...card, deliveryPending })
  return { ...input, title, body, refId }
}
