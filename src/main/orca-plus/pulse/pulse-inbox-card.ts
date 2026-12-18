// Custom build (hq-ai-marks card, owner 10.12): rewriting an open card in place, apart from pulse-inbox.
import { hqDmParts, hqJoinDm } from '../../../shared/hq-dm-burst'
import {
  hqIntakeKey,
  hqIntakeBellItem,
  readHqIntake,
  type HqIntake
} from '../../../shared/hq-slack-intake'
import type { PulseCore } from './pulse-core'
import { getInboxItem, addInboxItemInTransaction, updateInTransaction } from './pulse-inbox'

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

// A newer poll can extend the open card while the native chat is confirming its first turn.
export function finishDirectSend(core: PulseCore, id: string, admitted: HqIntake): boolean {
  return core.transaction(() => {
    const row = getInboxItem(core, id)
    const latest = readHqIntake(row?.refId ?? null)
    if (
      !row ||
      row.doneAt !== null ||
      !latest ||
      row.dedupeKey !== hqIntakeKey(admitted) ||
      latest.channel !== admitted.channel ||
      latest.ts !== admitted.ts
    ) {
      return false
    }
    const sent = new Set([admitted.ts, ...(admitted.more ?? [])])
    const later = (latest.more ?? []).filter((ts) => !sent.has(ts))
    if (later.length) {
      const parts = hqDmParts(latest).filter((part) => !sent.has(part.ts))
      const pending =
        parts.length === later.length
          ? hqJoinDm(parts)
          : {
              ...latest,
              ts: later[0],
              more: later.slice(1),
              dmParts: undefined,
              permalink: null
            }
      const next = hqIntakeBellItem({
        ...pending,
        route: undefined,
        sent: undefined,
        taken: undefined,
        noChat: undefined,
        project: null,
        repoId: null,
        waitingReview: [],
        summary: 'New messages arrived during delivery. Review them before sending.'
      })
      addInboxItemInTransaction(core, { ...next, kind: row.kind })
    }
    const accepted = hqIntakeBellItem(admitted)
    core.db
      .prepare('UPDATE inbox SET title=?, body=?, ref_id=? WHERE id=?')
      .run(accepted.title, accepted.body ?? null, accepted.refId ?? null, id)
    updateInTransaction(core, id, 'done', 'sent')
    return true
  })
}
