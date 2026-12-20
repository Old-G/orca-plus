import { linkIncoming, duplicateReviews } from './pulse-incoming-duplicates'
import { submissionBoundary } from './pulse-incoming-index'
import type { PulseCore } from './pulse-core'
import { getInboxItem, listInbox, updateInTransaction } from './pulse-inbox'
import { getWaiting, finishReviewedWaiting } from './pulse-waitings'
import type { IncomingOrigin } from '../../hq-today/hq-incoming-origin'
import {
  incomingHeld,
  pinIncoming,
  reviewInboxActions,
  readOrigin,
  recordOrigin
} from './pulse-incoming-index'
import { incomingHash, incomingKeys, waitingKeys } from '../../hq-today/hq-incoming-hold'
import { isIncomingReview, type IncomingProvider } from '../../../shared/hq-incoming-review'
import { HQ_WAITING_REPLY_KIND, readHqWaitingReplyRef } from '../../../shared/hq-waiting-reply-bell'
import type { PulseInboxItem } from '../../../shared/pulse-types'
import { oneOf, optionalText, text } from './pulse-row-fields'

export function incomingSnapshot(item: PulseInboxItem) {
  return incomingHash(
    item.id,
    item.kind,
    item.refId,
    item.dedupeKey,
    item.title,
    item.body,
    item.actions
  )
}
const states = ['reserved', 'queued', 'unknown', 'accepted', 'skipped', 'rejected'] as const
export type ReviewState = (typeof states)[number]

type Claim = {
  item: PulseInboxItem
  keys: string[]
  operation: string
  provider: IncomingProvider
  changes: number
  session?: string
  previous?: true | 'withdrawn'
  identity?: string | null
}

function operation(core: PulseCore, id: string) {
  const row = core.db.prepare('SELECT * FROM hq_incoming_operations WHERE operation=?').get(id)
  if (!row) {
    return null
  }
  return {
    operation: text(row, 'operation'),
    item: text(row, 'item'),
    snapshot: text(row, 'snapshot'),
    session: optionalText(row, 'session'),
    message: optionalText(row, 'message'),
    state: oneOf(row, 'state', states),
    provider: text(row, 'provider'),
    changes: Number(row.changes)
  }
}

function prior(core: PulseCore, keys: string[]) {
  const row = core.db
    .prepare(
      'SELECT operation FROM hq_incoming_events WHERE event IN (SELECT value FROM json_each(?)) AND operation IS NOT NULL LIMIT 1'
    )
    .get(JSON.stringify(keys))
  return row ? operation(core, text(row, 'operation')) : null
}
function waitingOf(core: PulseCore, item: PulseInboxItem) {
  const ref = item.kind === HQ_WAITING_REPLY_KIND ? readHqWaitingReplyRef(item.refId) : null
  const w = ref ? getWaiting(core, ref.waitingId) : null
  return w && w.replyTs === ref?.replyTs && w.reply === ref?.reply && w.replyDeliveredAt === null
    ? w
    : null
}

function close(core: PulseCore, item: PulseInboxItem, skip: boolean, session?: string) {
  const waiting = waitingOf(core, item)
  if (item.kind === HQ_WAITING_REPLY_KIND && !waiting) {
    return false
  }
  if (
    waiting &&
    !finishReviewedWaiting(core, waiting.id, waiting.replyTs ?? undefined, skip, session)
  ) {
    return false
  }
  updateInTransaction(core, item.id, 'done', skip ? 'skipped' : 'sent')
  return true
}
function record(core: PulseCore, provider: string, outcome: ReviewState, changes: number) {
  core.db
    .prepare(`INSERT INTO hq_incoming_feedback(provider,outcome,changes,n) VALUES (?,?,?,1)
    ON CONFLICT(provider,outcome,changes) DO UPDATE SET n=n+1`)
    .run(provider, outcome, changes)
}

export function incomingReviews(open: () => PulseCore) {
  return {
    armed: () =>
      open().db.prepare('SELECT armed FROM hq_incoming_activation WHERE id=1').get()?.armed === 1,
    remember: (on: boolean) => {
      open()
        .db.prepare(
          'INSERT INTO hq_incoming_activation VALUES(1,?) ON CONFLICT(id) DO UPDATE SET armed=excluded.armed WHERE armed!=excluded.armed'
        )
        .run(Number(on))
    },
    held: (keys: string[]) => incomingHeld(open(), keys),
    origin: (key: string) => readOrigin(open(), key),
    capture: (key: string, origin: IncomingOrigin) => recordOrigin(open(), key, origin),
    item: (id: string) => getInboxItem(open(), id),
    initialize() {
      const core = open()
      core.transaction(() => {
        for (const item of listInbox(core)) {
          const actions = reviewInboxActions(core, item, item)
          if (actions === item.actions) {
            continue
          }
          const waiting = waitingOf(core, item)
          if (waiting) {
            pinIncoming(core, waitingKeys(waiting))
          }
          if (isIncomingReview(item)) {
            continue
          }
          core.db
            .prepare('UPDATE inbox SET actions=? WHERE id=? AND done_at IS NULL')
            .run(JSON.stringify(actions), item.id)
          core.emit('inbox.updated', 'inbox', item.id, { ...item, actions })
        }
      })
    },
    stats() {
      const db = open().db
      const row = db
        .prepare(`SELECT SUM(CASE WHEN outcome='accepted' THEN n ELSE 0 END) AS accepted,
        SUM(CASE WHEN outcome='accepted' AND changes<>0 THEN n ELSE 0 END) AS edited,
        SUM(CASE WHEN outcome='accepted' AND changes&1 THEN n ELSE 0 END) AS content,
        SUM(CASE WHEN outcome='accepted' AND changes&2 THEN n ELSE 0 END) AS target,
        SUM(CASE WHEN outcome='accepted' AND changes&4 THEN n ELSE 0 END) AS work,
        SUM(CASE WHEN outcome='skipped' THEN n ELSE 0 END) AS skipped FROM hq_incoming_feedback`)
        .get()
      const pending = db
        .prepare(
          "SELECT COUNT(*) AS n FROM hq_incoming_operations WHERE state IN ('queued','reserved','unknown')"
        )
        .get()
      const since = db.prepare('SELECT at FROM hq_incoming_since WHERE id=1').get()
      const accepted = Number(row?.accepted ?? 0),
        edited = Number(row?.edited ?? 0),
        skipped = Number(row?.skipped ?? 0)
      const unresolved = Number(pending?.n ?? 0)
      const active = listInbox(open()).filter(isIncomingReview).length
      const untouched = accepted - edited
      return {
        accepted,
        edited,
        skipped,
        pending: unresolved,
        open: Math.max(0, active - unresolved),
        total: active + accepted + skipped,
        untouched,
        changedText: Number(row?.content ?? 0),
        changedTarget: Number(row?.target ?? 0),
        changedWork: Number(row?.work ?? 0),
        since: since ? Number(since.at) : null
      }
    },
    prior: (keys: string[]) => prior(open(), keys),
    status: (id: string) => {
      const core = open()
      const row = core.db
        .prepare(
          'SELECT operation FROM hq_incoming_operations WHERE item=? ORDER BY rowid DESC LIMIT 1'
        )
        .get(incomingHash(id))
      return row ? operation(core, text(row, 'operation')) : null
    },
    claim(claim: Claim, skip = false) {
      const core = open()
      return core.transaction(() => {
        const { item, operation: id, keys, session, provider, changes } = claim
        const live = getInboxItem(core, item.id)
        if (
          !live ||
          !isIncomingReview(live) ||
          !keys.length ||
          incomingSnapshot(live) !== incomingSnapshot(item) ||
          prior(core, keys) ||
          operation(core, id)
        ) {
          return false
        }
        if (!incomingKeys(item).every((k) => keys.includes(k))) {
          return false
        }
        if (claim.previous === 'withdrawn') {
          if (skip || !session || !waitingOf(core, item)) {
            return false
          }
          const result = core.db
            .prepare(`INSERT INTO hq_incoming_operations(operation,item,snapshot,session,state,provider,changes)
          SELECT operation,?,?,session,'rejected',?,0 FROM hq_incoming_legacy WHERE operation=? AND session=?`)
            .run(incomingHash(item.id), incomingSnapshot(item), provider, id, incomingHash(session))
          return result.changes === 1
        }
        const previous = claim.previous === true
        if (previous && (skip || !session || !waitingOf(core, item))) {
          return false
        }
        if ((skip || previous) && !close(core, item, skip, session)) {
          return false
        }
        pinIncoming(core, keys)
        core.db
          .prepare(
            'INSERT INTO hq_incoming_operations(operation,item,snapshot,session,state,provider,changes) VALUES(?,?,?,?,?,?,?)'
          )
          .run(
            id,
            incomingHash(item.id),
            incomingSnapshot(item),
            session ? incomingHash(session) : null,
            previous ? 'accepted' : skip ? 'skipped' : 'reserved',
            provider,
            changes
          )
        core.db
          .prepare(
            'UPDATE hq_incoming_events SET operation=? WHERE event IN (SELECT value FROM json_each(?))'
          )
          .run(id, JSON.stringify(keys))
        linkIncoming(core, id, item.id, claim.identity)
        if (previous) {
          return true
        }
        if (!skip) {
          core.db.prepare('INSERT INTO hq_incoming_staging VALUES(?)').run(id)
        } else {
          record(core, provider, 'skipped', changes)
        }
        return true
      })
    },
    ...submissionBoundary(open),
    ...duplicateReviews(open),
    bind(id: string, session: string) {
      return (
        open()
          .db.prepare(
            "UPDATE hq_incoming_operations SET session=? WHERE operation=? AND session IS NULL AND state='reserved'"
          )
          .run(incomingHash(session), id).changes === 1
      )
    },
    settle(
      id: string,
      itemId: string,
      state: Exclude<ReviewState, 'reserved' | 'skipped'>,
      session?: string,
      message?: string
    ) {
      const core = open()
      return core.transaction(() => {
        const prior = operation(core, id)
        if (
          !prior ||
          prior.item !== incomingHash(itemId) ||
          !['queued', 'unknown'].includes(prior.state)
        ) {
          return prior?.state ?? 'unknown'
        }
        if (session && incomingHash(session) !== prior.session) {
          return 'unknown'
        }
        if ((state === 'accepted' || state === 'rejected') && !session) {
          return 'unknown'
        }
        core.db
          .prepare(
            'UPDATE hq_incoming_operations SET state=?, message=COALESCE(?,message) WHERE operation=?'
          )
          .run(state, message ?? null, id)
        if (state === 'rejected') {
          core.db.prepare('UPDATE hq_incoming_events SET operation=NULL WHERE operation=?').run(id)
        }
        if (state === 'accepted') {
          const item = getInboxItem(core, itemId)
          if (item && isIncomingReview(item) && incomingSnapshot(item) === prior.snapshot) {
            close(core, item, false, session)
          }
        }
        if (state !== prior.state) {
          record(core, prior.provider, state, prior.changes)
        }
        return state
      })
    }
  }
}
