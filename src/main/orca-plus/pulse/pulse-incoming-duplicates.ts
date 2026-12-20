import type { PulseInboxItem } from '../../../shared/pulse-types'
import { isIncomingReview } from '../../../shared/hq-incoming-review'
import { HQ_WAITING_REPLY_KIND, readHqWaitingReplyRef } from '../../../shared/hq-waiting-reply-bell'
import { incomingHash, incomingKeys, waitingKeys } from '../../hq-today/hq-incoming-hold'
import type { PulseCore } from './pulse-core'
import { getInboxItem, updateInTransaction } from './pulse-inbox'
import { getWaiting, finishReviewedWaiting } from './pulse-waitings'
import { pinIncoming } from './pulse-incoming-index'

export function linkIncoming(
  core: PulseCore,
  operation: string,
  itemId: string,
  identity: string | null | undefined
) {
  if (identity) {
    core.db.prepare('INSERT INTO hq_incoming_links VALUES(?,?,?)').run(operation, itemId, identity)
  }
}

export function duplicateReviews(open: () => PulseCore) {
  const original = (operation: string, identity: string) => {
    const row = open()
      .db.prepare(`SELECT l.inbox,o.item FROM hq_incoming_links l
      JOIN hq_incoming_operations o ON o.operation=l.operation
      WHERE l.operation=? AND l.identity=?`)
      .get(operation, identity)
    return typeof row?.inbox === 'string' && row.item === incomingHash(row.inbox) ? row.inbox : null
  }
  return {
    original,
    resolveDuplicate(item: PulseInboxItem, operation: string, identity: string, session?: string) {
      const core = open()
      return core.transaction(() => {
        const live = getInboxItem(core, item.id)
        const source = original(operation, identity)
        if (
          !live ||
          !source ||
          source === item.id ||
          !isIncomingReview(live) ||
          live.refId !== item.refId ||
          live.kind !== item.kind ||
          live.dedupeKey !== item.dedupeKey
        ) {
          return false
        }
        const receipt = core.db
          .prepare('SELECT session,state FROM hq_incoming_operations WHERE operation=?')
          .get(operation)
        const skipped = receipt?.state === 'skipped'
        if (
          !skipped &&
          (!session || receipt?.state !== 'accepted' || receipt.session !== incomingHash(session))
        ) {
          return false
        }
        const answer =
          live.kind === HQ_WAITING_REPLY_KIND ? readHqWaitingReplyRef(live.refId) : null
        const waiting = answer ? getWaiting(core, answer.waitingId) : null
        if (
          live.kind === HQ_WAITING_REPLY_KIND &&
          (!waiting ||
            waiting.status !== 'open' ||
            waiting.replyDeliveredAt !== null ||
            waiting.replyTs !== answer?.replyTs ||
            waiting.reply !== answer?.reply)
        ) {
          return false
        }
        const keys = waiting ? waitingKeys(waiting) : incomingKeys(live)
        const physical = waiting ? keys.slice(1) : keys
        if (!physical.length) {
          return false
        }
        const records = core.db
          .prepare(
            'SELECT event,operation FROM hq_incoming_events WHERE event IN (SELECT value FROM json_each(?))'
          )
          .all(JSON.stringify(keys))
        if (
          records.some((r) => r.operation != null && r.operation !== operation) ||
          !physical.every((k) => records.some((r) => r.event === k && r.operation === operation))
        ) {
          return false
        }
        if (
          waiting &&
          !finishReviewedWaiting(core, waiting.id, waiting.replyTs ?? undefined, skipped, session)
        ) {
          return false
        }
        pinIncoming(core, keys)
        core.db
          .prepare(
            'UPDATE hq_incoming_events SET operation=? WHERE event IN (SELECT value FROM json_each(?))'
          )
          .run(operation, JSON.stringify(keys))
        updateInTransaction(core, live.id, 'done', skipped ? 'skipped' : 'sent')
        return true
      })
    }
  }
}
