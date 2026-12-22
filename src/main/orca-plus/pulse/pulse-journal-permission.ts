import type { HqJournalEntry, HqJournalInput } from '../../../shared/hq-journal'
import { HQ_PERMISSION_JOURNAL_SOURCE } from '../../../shared/pulse-permission'
import type { PulseCore } from './pulse-core'

// Custom build (agent-permission): a permission card follows where the owner's answer is on its way.
export function permissionSourceInTransaction(
  core: PulseCore,
  entry: HqJournalEntry,
  input: HqJournalInput
): void {
  if (
    entry.source === input.source ||
    !input.source ||
    !entry.source?.startsWith(HQ_PERMISSION_JOURNAL_SOURCE)
  ) {
    return
  }
  core.db.prepare('UPDATE journal SET source = ? WHERE id = ?').run(input.source, entry.id)
  core.emit('journal.sourced', 'journal', entry.id, { ...entry, source: input.source })
}
