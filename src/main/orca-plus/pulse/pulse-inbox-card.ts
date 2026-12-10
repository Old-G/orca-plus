// Custom build (hq-ai-marks card, owner 10.12): rewriting an open card in place, apart from pulse-inbox.
import type { PulseCore } from './pulse-core'
import { getInboxItem } from './pulse-inbox'

/** Custom build (hq-ai-marks card, owner 10.12): an open card takes new words and payload in place — a
 *  card already up for a message a chat just took learns that chat; its place, read state and key stay. */
export function setInboxCard(
  core: PulseCore,
  id: string,
  change: { title: string; body: string | null; refId: string | null }
): void {
  // Why (Codex 10.12): the transaction publishes the change to the board; a bare emit does not.
  core.transaction(() => {
    const existing = getInboxItem(core, id)
    if (
      !existing ||
      existing.doneAt !== null ||
      (existing.title === change.title &&
        existing.body === change.body &&
        existing.refId === change.refId)
    ) {
      return
    }
    core.db
      .prepare('UPDATE inbox SET title = ?, body = ?, ref_id = ? WHERE id = ?')
      .run(change.title, change.body, change.refId, id)
    core.emit('inbox.updated', 'inbox', id, { ...existing, ...change })
  })
}
