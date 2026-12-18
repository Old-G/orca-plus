// Custom build (hq-ai-marks card, owner 10.12): rewriting an open card in place, apart from pulse-inbox.
import { hqDmParts, hqJoinDm } from '../../../shared/hq-dm-burst'
import {
  hqIntakeKey,
  hqIntakeBellItem,
  readHqIntake,
  type HqIntake
} from '../../../shared/hq-slack-intake'
import type { PulseCore } from './pulse-core'
import {
  getInboxItem,
  listInbox,
  addInboxItemInTransaction,
  updateInTransaction,
  INBOX_GONE_ACTION
} from './pulse-inbox'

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

function remainingMessages(latest: HqIntake, sent: ReadonlySet<string>): HqIntake | null {
  const parts = hqDmParts(latest).flatMap((part): HqIntake[] => {
    const all = [part.ts, ...(part.more ?? [])]
    const ids = all.filter((ts) => !sent.has(ts))
    if (!ids.length) {
      return []
    }
    if (ids.length === all.length) {
      return [part]
    }
    // Never reconstruct a missing boundary from message text or duplicate legacy attachments.
    return ids.map((ts) => ({
      ...part,
      ts,
      more: undefined,
      text: '',
      links: [],
      files: [],
      permalink: null
    }))
  })
  if (!parts.length) {
    return null
  }
  const pending = hqJoinDm(parts)
  return {
    ...pending,
    route: undefined,
    sent: undefined,
    taken: undefined,
    noChat: undefined,
    project: null,
    repoId: null,
    waitingReview: [],
    deliveryPending: undefined,
    summary:
      pending.text || pending.files.length
        ? 'New messages arrived during delivery. Review them before sending.'
        : 'Open Slack to review the remaining messages. This older card lacks message boundaries.'
  }
}

// A poll can regroup the selected messages under a different head while the native turn settles.
export function finishDirectSend(core: PulseCore, id: string, admitted: HqIntake): boolean {
  return core.transaction(() => {
    const row = getInboxItem(core, id)
    if (!row || (row.doneAt !== null && row.doneAction !== INBOX_GONE_ACTION)) {
      return false
    }
    const key = hqIntakeKey(admitted)
    const sent = new Set([admitted.ts, ...(admitted.more ?? [])])
    const remaining: HqIntake[] = []
    for (const item of listInbox(core, { kind: row.kind })) {
      const live = readHqIntake(item.refId)
      if (
        !live ||
        live.pasted ||
        live.channel !== admitted.channel ||
        live.authorSlackId !== admitted.authorSlackId ||
        live.threadTs !== admitted.threadTs ||
        ![live.ts, ...(live.more ?? [])].some((ts) => sent.has(ts))
      ) {
        continue
      }
      const pending = remainingMessages(live, sent)
      if (pending) {
        remaining.push(pending)
      }
      if (item.id !== id || item.dedupeKey !== key) {
        updateInTransaction(core, item.id, 'done', INBOX_GONE_ACTION)
      }
    }
    const accepted = { ...hqIntakeBellItem(admitted), kind: row.kind }
    const acceptedId =
      row.dedupeKey === key ? id : addInboxItemInTransaction(core, accepted).record.id
    core.db
      .prepare(
        'UPDATE inbox SET title=?, body=?, ref_id=?, done_at=NULL,done_action=NULL WHERE id=?'
      )
      .run(accepted.title, accepted.body ?? null, accepted.refId ?? null, acceptedId)
    updateInTransaction(core, acceptedId, 'done', 'sent')
    for (const pending of remaining) {
      addInboxItemInTransaction(core, { ...hqIntakeBellItem(pending), kind: row.kind })
    }
    return true
  })
}
