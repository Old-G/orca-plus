import { mergeIncoming } from './pulse-incoming-coalesce'
import { reviewInboxActions, hasIncomingAttempt } from './pulse-incoming-index'
import { isIncomingReview } from '../../../shared/hq-incoming-review'
// Custom build (pulse): the bell's items. An item with a dedupe key is raised once while it is
// open, so a producer can re-announce the same thing on every tick without piling up copies.
import {
  keepChangedRows,
  resolveLedgerSkip,
  wantedCards,
  withLiveBadge,
  type InboxSeen
} from './pulse-inbox-desired'
import { HQ_PLUS_REPLY_ACTION } from '../../../shared/hq-plus-log'
import type { PulseAddResult, PulseInboxInput, PulseInboxItem } from '../../../shared/pulse-types'
import type { PulseCore } from './pulse-core'
import type { HqPlusFeedKeep } from '../../../shared/hq-plus-feed-inbox'
import { inboxFeedKeepSql } from './pulse-inbox-feed-keep'

import { toItem } from './pulse-inbox-row'
export function getInboxItem(core: PulseCore, id: string): PulseInboxItem | null {
  const row = core.db.prepare('SELECT * FROM inbox WHERE id = ?').get(id)
  return row ? toItem(row) : null
}

export function addInboxItem(
  core: PulseCore,
  input: PulseInboxInput
): PulseAddResult<PulseInboxItem> {
  return core.transaction(() => addInboxItemInTransaction(core, input))
}

export function addInboxItemInTransaction(
  core: PulseCore,
  input: PulseInboxInput
): PulseAddResult<PulseInboxItem> {
  if (input.dedupeKey) {
    const row = core.db
      .prepare('SELECT * FROM inbox WHERE dedupe_key = ? AND done_at IS NULL')
      .get(input.dedupeKey)
    if (row) {
      return { record: toItem(row), created: false }
    }
  }
  const merged = mergeIncoming(core, input)
  if (merged) {
    return { record: merged, created: false }
  }
  const item: PulseInboxItem = {
    id: core.clock.newId(),
    kind: input.kind,
    title: input.title,
    body: input.body ?? null,
    urgency: input.urgency ?? 'normal',
    refKind: input.refKind ?? null,
    refId: input.refId ?? null,
    actions: reviewInboxActions(core, input),
    dedupeKey: input.dedupeKey ?? null,
    createdAt: core.clock.now(),
    readAt: null,
    doneAt: null,
    doneAction: null
  }
  core.db
    .prepare(
      'INSERT INTO inbox (id, kind, title, body, urgency, ref_kind, ref_id, actions, ' +
        'dedupe_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    )
    .run(
      item.id,
      item.kind,
      item.title,
      item.body,
      item.urgency,
      item.refKind,
      item.refId,
      JSON.stringify(item.actions),
      item.dedupeKey,
      item.createdAt
    )
  core.emit('inbox.added', 'inbox', item.id, item)
  return { record: item, created: true }
}

/**
 * Custom build (hq-plus-ui): the owner's own answer from HQ+ replaces the bell's automatic close; a
 * finished turn closes itself as soon as its chat works again, which an answer makes it do.
 */
function replacesAutoClose(previous: string | null, action: string | undefined): boolean {
  return (
    (previous === INBOX_GONE_ACTION || previous === 'seen') &&
    action?.startsWith(HQ_PLUS_REPLY_ACTION) === true
  )
}

function update(core: PulseCore, id: string, change: 'read' | 'done', action?: string) {
  return core.transaction(() => updateInTransaction(core, id, change, action))
}

export function updateInTransaction(
  core: PulseCore,
  id: string,
  change: 'read' | 'done',
  action?: string
): PulseInboxItem {
  const existing = getInboxItem(core, id)
  if (!existing) {
    throw new Error(`pulse: no inbox item ${id}`)
  }
  const now = core.clock.now()
  const next: PulseInboxItem =
    change === 'read'
      ? { ...existing, readAt: existing.readAt ?? now }
      : {
          ...existing,
          readAt: existing.readAt ?? now,
          doneAt: existing.doneAt ?? now,
          doneAction: existing.doneAt
            ? replacesAutoClose(existing.doneAction, action)
              ? (action ?? null)
              : existing.doneAction
            : (action ?? null)
        }
  if (
    next.readAt === existing.readAt &&
    next.doneAt === existing.doneAt &&
    next.doneAction === existing.doneAction
  ) {
    return existing
  }
  core.db
    .prepare('UPDATE inbox SET read_at = ?, done_at = ?, done_action = ? WHERE id = ?')
    .run(next.readAt, next.doneAt, next.doneAction, id)
  resolveLedgerSkip(core, existing, change, action)
  core.emit(`inbox.${change}`, 'inbox', id, next)
  return next
}

export function markInboxRead(core: PulseCore, id: string): PulseInboxItem {
  return update(core, id, 'read')
}

/** Custom build (hq-router T7): an open item's words change in place — a route line added to a card
 *  the owner may be reading; its place, read state and key stay. */
export function setInboxBody(core: PulseCore, id: string, body: string): void {
  const existing = getInboxItem(core, id)
  if (!existing || existing.body === body) {
    return
  }
  core.db.prepare('UPDATE inbox SET body = ? WHERE id = ?').run(body, id)
  core.emit('inbox.updated', 'inbox', id, { ...existing, body })
}

/** Done with the button that was pressed, if any; done twice keeps the first answer. */
export function markInboxDone(core: PulseCore, id: string, action?: string): PulseInboxItem {
  if (isIncomingReview(getInboxItem(core, id))) {
    throw new Error('Review this incoming message in Feed first.')
  }
  return update(core, id, 'done', action)
}

export type ListInboxOptions = {
  /** Custom build (t9c-inbox-select): closed agent-finished cards come only
   *  with kind, kinds, pressed or keep. */
  includeDone?: boolean
  // Custom build (hq-history): one kind since a time, so a long log is not read whole.
  kind?: string
  since?: number
  /** Custom build (t8b-feed-sql): any of these kinds. */
  kinds?: readonly string[]
  /** Custom build (t8b-feed-sql): only the settled rows HQ+'s feed still draws (hqPlusFeedInbox). */
  keep?: HqPlusFeedKeep
  /** Custom build (pulse-main-stalls): only items closed with a button (done_action set) — the
   *  journal's owner decisions, without reading a day of agent-finished cards. */
  pressed?: boolean
  /** Custom build (pulse-pressed): only items closed at or after this moment, so a poller that
   *  remembers its last pass reads the new closures instead of two weeks of them. */
  doneSince?: number
}

/** Open items (not done), urgent first, then newest. */
export function listInbox(core: PulseCore, options: ListInboxOptions = {}) {
  const where: string[] = []
  const args: (string | number)[] = []
  if (!options.includeDone) {
    where.push('done_at IS NULL')
  } else if (
    options.kind === undefined &&
    options.kinds === undefined &&
    !options.pressed &&
    !options.keep
  ) {
    // Why: closed agent-finished cards are a log of most inbox rows; a read of everything skips it.
    where.push('NOT (kind = ? AND done_at IS NOT NULL)')
    args.push('agent-finished')
  }
  if (options.kind !== undefined) {
    where.push('kind = ?')
    args.push(options.kind)
  }
  if (options.since !== undefined) {
    where.push('created_at >= ?')
    args.push(options.since)
  }
  if (options.kinds !== undefined) {
    where.push('kind IN (SELECT value FROM json_each(?))')
    args.push(JSON.stringify(options.kinds))
  }
  if (options.pressed) {
    where.push('done_at IS NOT NULL AND done_action IS NOT NULL')
  }
  if (options.doneSince !== undefined) {
    where.push('done_at >= ?')
    args.push(options.doneSince)
  }
  if (options.keep) {
    const keep = inboxFeedKeepSql(options.keep)
    where.push(keep.sql)
    args.push(...keep.args)
  }
  const whereSql = where.length > 0 ? ` WHERE ${where.join(' AND ')}` : ''
  const sql = `SELECT * FROM inbox${whereSql} ORDER BY urgency = 'urgent' DESC, created_at DESC, rowid DESC`
  return core.db
    .prepare(sql)
    .all(...args)
    .map(toItem)
}

// Custom build (pulse-bell): closing reason for an item whose source no longer reports it.
export const INBOX_GONE_ACTION = 'gone'

/**
 * Makes the open items of `kind` match what a producer reports now: raises the missing ones,
 * closes those it no longer reports. One the user already answered stays closed for its key.
 */
/** Custom build (hq-reply-in-place): an open item takes a newer version of itself — new words and
 *  key, moved to now and unread — so a card follows what it is about instead of piling up copies. */
function refreshInTransaction(
  core: PulseCore,
  existing: PulseInboxItem,
  input: PulseInboxInput & { dedupeKey: string },
  news?: string
): void {
  const next: PulseInboxItem = {
    ...existing,
    title: input.title,
    body: input.body ?? null,
    urgency: input.urgency ?? existing.urgency,
    refKind: input.refKind ?? null,
    refId: input.refId ?? null,
    actions: reviewInboxActions(core, input, existing),
    dedupeKey: input.dedupeKey,
    createdAt: core.clock.now(),
    readAt: null
  }
  core.db
    .prepare(
      'UPDATE inbox SET title = ?, body = ?, urgency = ?, ref_kind = ?, ref_id = ?, actions = ?, ' +
        'dedupe_key = ?, created_at = ?, read_at = NULL WHERE id = ?'
    )
    .run(
      next.title,
      next.body,
      next.urgency,
      next.refKind,
      next.refId,
      JSON.stringify(next.actions),
      next.dedupeKey,
      next.createdAt,
      existing.id
    )
  core.emit(news ? 'inbox.raised' : 'inbox.updated', 'inbox', existing.id, { ...next, news })
}

export function syncInboxKind(
  core: PulseCore,
  kind: string,
  desired: readonly (PulseInboxInput & { dedupeKey: string })[],
  seen?: InboxSeen
): { raised: number; closed: number } {
  return core.transaction(() => {
    const { wanted, settled, alreadyHandled } = wantedCards(core, kind, desired, INBOX_GONE_ACTION)
    // Custom build (pulse-hot-indexes): only this kind's open rows, not every open row of the bell.
    const open = listInbox(core, { kind })
    const openKeys = new Set(open.map((entry) => entry.dedupeKey))
    const kept = seen ? keepChangedRows(open, wanted, seen) : null
    let closed = 0
    for (const item of open) {
      if (kept?.has(item.id) || (item.dedupeKey && settled.has(item.dedupeKey))) {
        continue
      }
      const input = item.dedupeKey ? wanted.get(item.dedupeKey) : undefined
      const same = input && seen ? withLiveBadge(input, item) : input
      // Custom build (hq-ledger-draft): a conversation's card learns its draft after it popped — the
      // words change in place, the card stays where it was and as read as it was.
      if (same?.replaces && (same.refId ?? null) !== item.refId) {
        if (isIncomingReview(item) && hasIncomingAttempt(core, item.id)) {
          continue
        }
        if (same.raise) {
          refreshInTransaction(core, item, { ...same, kind }, same.raise)
          continue
        }
        const changed = {
          title: same.title,
          body: same.body ?? null,
          refId: same.refId ?? null,
          actions: reviewInboxActions(core, { ...same, kind }, item)
        }
        core.db
          .prepare('UPDATE inbox SET title = ?, body = ?, ref_id = ?, actions = ? WHERE id = ?')
          .run(changed.title, changed.body, changed.refId, JSON.stringify(changed.actions), item.id)
        core.emit('inbox.updated', 'inbox', item.id, { ...item, ...changed })
        continue
      }
      if (!item.dedupeKey || !wanted.has(item.dedupeKey)) {
        const successor = [...wanted.values()].find(
          (input) =>
            input.replaces &&
            item.dedupeKey?.startsWith(input.replaces) &&
            !openKeys.has(input.dedupeKey)
        )
        if (successor && !isIncomingReview(item)) {
          const next = seen ? withLiveBadge(successor, item) : successor
          refreshInTransaction(core, item, { ...next, kind })
          openKeys.add(successor.dedupeKey)
          continue
        }
        if (!isIncomingReview(item)) {
          updateInTransaction(core, item.id, 'done', INBOX_GONE_ACTION)
          closed += 1
        }
      }
    }
    let raised = 0
    for (const input of wanted.values()) {
      const answered = alreadyHandled(input.dedupeKey)
      if (!answered && addInboxItemInTransaction(core, { ...input, kind }).created) {
        raised += 1
      }
    }
    return { raised, closed }
  })
}
