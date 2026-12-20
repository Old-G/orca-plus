import { HQ_WAITING_REPLY_KIND, readHqWaitingReplyRef } from '../../../shared/hq-waiting-reply-bell'
import { HQ_INTAKE_KIND } from '../../../shared/hq-slack-intake'
import { HQ_SLACK_REQUEST_BELL_KIND } from '../../../shared/hq-slack-request-bell'
import { isIncomingReview } from '../../../shared/hq-incoming-review'
import type { PulseInboxInput } from '../../../shared/pulse-types'
import { incomingKeys, waitingKeys } from '../../hq-today/hq-incoming-hold'
import { incomingHeld, pinIncoming, reviewInboxActions } from './pulse-incoming-index'
import type { PulseCore } from './pulse-core'
import { getWaiting } from './pulse-waitings'
import { toItem } from './pulse-inbox-row'

function physicalKeys(core: PulseCore, item: PulseInboxInput) {
  if (item.kind !== HQ_WAITING_REPLY_KIND) {
    return incomingKeys(item)
  }
  const ref = readHqWaitingReplyRef(item.refId ?? null)
  const waiting = ref && getWaiting(core, ref.waitingId)
  if (!waiting || waiting.replyTs !== ref?.replyTs) {
    return []
  }
  return waitingKeys(waiting).slice(1)
}

// One message may be discovered first as a direct request and then as an answer.
export function mergeIncoming(core: PulseCore, input: PulseInboxInput) {
  const keys = physicalKeys(core, input)
  if (!incomingHeld(core, keys)) {
    return null
  }
  const rows = core.db
    .prepare('SELECT * FROM inbox WHERE kind IN (?,?,?) AND done_at IS NULL')
    .all(HQ_INTAKE_KIND, HQ_WAITING_REPLY_KIND, HQ_SLACK_REQUEST_BELL_KIND)
  for (const raw of rows) {
    const old = toItem(raw)
    if (!isIncomingReview(old)) {
      continue
    }
    const known = physicalKeys(core, old)
    if (!known.length) {
      continue
    }
    if (
      keys.every((k) => known.includes(k)) &&
      (old.kind === HQ_WAITING_REPLY_KIND || input.kind === HQ_SLACK_REQUEST_BELL_KIND)
    ) {
      return old
    }
    if (!known.every((k) => keys.includes(k)) || old.kind === HQ_WAITING_REPLY_KIND) {
      continue
    }
    if (old.kind === input.kind && old.dedupeKey === input.dedupeKey) {
      return old
    }
    if (
      core.db
        .prepare(
          'SELECT 1 FROM hq_incoming_events WHERE event IN (SELECT value FROM json_each(?)) AND operation IS NOT NULL LIMIT 1'
        )
        .get(JSON.stringify(known))
    ) {
      return old
    }
    const next = {
      ...old,
      kind: input.kind,
      refId: input.refId ?? null,
      refKind: input.refKind ?? null,
      title: input.title,
      body: input.body ?? null,
      dedupeKey: input.dedupeKey ?? null,
      actions: reviewInboxActions(core, input, old)
    }
    pinIncoming(core, keys)
    core.db
      .prepare(
        'UPDATE inbox SET kind=?,ref_id=?,ref_kind=?,title=?,body=?,dedupe_key=?,actions=? WHERE id=?'
      )
      .run(
        next.kind,
        next.refId,
        next.refKind,
        next.title,
        next.body,
        next.dedupeKey,
        JSON.stringify(next.actions),
        old.id
      )
    core.emit('inbox.updated', 'inbox', old.id, next)
    return next
  }
  return null
}
