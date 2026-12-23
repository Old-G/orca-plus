// Custom build (codex-fix-skip, owner 23.12): the one way a journal row leaves its chat.
import type { PulseCore } from './pulse-core'
import { getJournalEntry } from './pulse-journal'

/** Custom build (codex-fix-skip, owner 23.12): open rows a chat never took up go back to nobody's, so routing sees them again. */
export function releaseJournalAddress(
  core: PulseCore,
  ids: readonly string[],
  address: string
): number {
  return core.transaction(() => {
    let released = 0
    for (const id of ids) {
      const entry = getJournalEntry(core, id)
      if (!entry || entry.status !== 'open' || entry.address !== address) {
        continue
      }
      core.db.prepare('UPDATE journal SET address = NULL WHERE id = ?').run(id)
      core.emit('journal.addressed', 'journal', id, { ...entry, address: null })
      released += 1
    }
    return released
  })
}
