import { skipLegacyInTransaction } from './pulse-intake-turns'
import { HQ_INTAKE_KIND, readHqIntake } from '../../../shared/hq-slack-intake'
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

export function resolveLedgerSkip(
  core: PulseCore,
  existing: PulseInboxItem,
  change: 'read' | 'done',
  action?: string
) {
  const { kind, refId } = existing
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
