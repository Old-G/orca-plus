// Custom build (hq-ai-marks card, owner 10.12): rewriting an open card in place, apart from pulse-inbox.
import { isIncomingReview } from '../../../shared/hq-incoming-review'
import { incomingOrigin, originKey, type IncomingOrigin } from '../../hq-today/hq-incoming-origin'
import { incomingKey } from '../../hq-today/hq-incoming-hold'
import { readOrigin } from './pulse-incoming-index'
import { hqDmParts, hqJoinDm } from '../../../shared/hq-dm-burst'
import {
  hqIntakeKey,
  hqIntakeBellItem,
  readHqIntake,
  type HqIntake
} from '../../../shared/hq-slack-intake'
import { slackMessageUrl } from '../../slack/slack-intake-links'
import type { PulseCore } from './pulse-core'
import {
  getInboxItem,
  listInbox,
  addInboxItemInTransaction,
  updateInTransaction,
  INBOX_GONE_ACTION
} from './pulse-inbox'

// Advance the version only in the same transaction as the still-open note.
function advanceNote(
  core: PulseCore,
  previous: string | null,
  next: string | null,
  proof: IncomingOrigin
) {
  const old = readHqIntake(previous)
  const card = readHqIntake(next)
  if (
    !old ||
    !card ||
    old.channel !== 'gitlab' ||
    card.channel !== old.channel ||
    old.ts !== card.ts ||
    old.at !== card.at ||
    !old.permalink ||
    old.permalink !== card.permalink ||
    !proof.sourceAccount ||
    old.sourceAccount !== proof.sourceAccount ||
    card.sourceAccount !== proof.sourceAccount
  ) {
    return false
  }
  const key = originKey(old.channel, old.ts)
  const prior = readOrigin(core, key)
  if (
    !prior ||
    !proof.sourceAuthorId ||
    !proof.sourceProjectId ||
    prior.sourceAccount !== proof.sourceAccount ||
    prior.sourceAuthorId !== proof.sourceAuthorId ||
    prior.sourceProjectId !== proof.sourceProjectId ||
    !prior.sourceUpdatedAt ||
    !proof.sourceUpdatedAt ||
    !(Date.parse(proof.sourceUpdatedAt) > Date.parse(prior.sourceUpdatedAt)) ||
    Date.parse(prior.sourceUpdatedAt) < old.at
  ) {
    return false
  }
  return !!core.db
    .prepare(`UPDATE hq_incoming_origins SET metadata=? WHERE event=?
    AND EXISTS(SELECT 1 FROM hq_incoming_events WHERE event=? AND operation IS NULL)`)
    .run(
      JSON.stringify({ ...prior, sourceUpdatedAt: proof.sourceUpdatedAt }),
      key,
      incomingKey(old.channel, old.ts)
    ).changes
}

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
    if (!existing || existing.doneAt !== null) {
      return
    }
    const proof = incomingOrigin(change)
    if (proof) {
      if (!isIncomingReview(existing) || !advanceNote(core, existing.refId, change.refId, proof)) {
        return
      }
    } else if (
      existing.title === change.title &&
      existing.body === change.body &&
      existing.refId === change.refId
    ) {
      return
    }
    core.db
      .prepare('UPDATE inbox SET title = ?, body = ?, ref_id = ? WHERE id = ?')
      .run(change.title, change.body, change.refId, id)
    core.emit('inbox.updated', 'inbox', id, {
      ...existing,
      title: change.title,
      body: change.body,
      refId: change.refId
    })
  })
}

/** The message's own address, on the site the card's link names. */
function linkTo(card: HqIntake, ts: string): string | null {
  return card.permalink && URL.canParse(card.permalink)
    ? slackMessageUrl(new URL(card.permalink).origin, card.channel, ts, card.threadTs)
    : null
}

/** What a poll added below the words a chat got: such a card keeps no bounds, only its text grows at the end. */
function addedBelow(latest: HqIntake, admitted: HqIntake, ids: string[]): HqIntake | null {
  const bounded = new Set(hqDmParts(latest).flatMap((part) => [part.ts, ...(part.more ?? [])]))
  if (latest.directRequest || (latest.dmParts && ids.every((ts) => bounded.has(ts)))) {
    return null
  }
  // Why the whole text when it did not just grow: a repeated word is better than a lost one.
  const text = `${latest.text}\n`.startsWith(`${admitted.text}\n`)
    ? latest.text.slice(admitted.text.length + 1)
    : latest.text
  const files = latest.files.filter((one) => !admitted.files.includes(one))
  const [ts, ...more] = ids
  return {
    ...latest,
    ts,
    at: Math.round(Number(ts) * 1000),
    more: more.length ? more : undefined,
    text,
    links: latest.links.filter((one) => !admitted.links.includes(one)),
    files,
    permalink: linkTo(latest, ts),
    dmParts: undefined,
    summary:
      text.replace(/\s+/g, ' ').trim().slice(0, 200) ||
      files.join(', ').slice(0, 200) ||
      'Open Slack to see this message: it has no text.',
    route: undefined,
    sent: undefined,
    taken: undefined,
    noChat: undefined,
    notMine: undefined,
    ask: undefined,
    deliveryPending: undefined
  }
}

function remainingMessages(latest: HqIntake, admitted: HqIntake): HqIntake | null {
  const sent = new Set([admitted.ts, ...(admitted.more ?? [])])
  const unsent = [latest.ts, ...(latest.more ?? [])].filter((ts) => !sent.has(ts))
  const added = unsent.length ? addedBelow(latest, admitted, unsent) : null
  if (added) {
    return added
  }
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
      permalink: linkTo(part, ts)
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
      const pending = remainingMessages(live, admitted)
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

/** Custom build (hq-router mode): a closed card opens again in its own row, new and unread. */
export function reopenInboxCard(
  core: PulseCore,
  id: string,
  change: { title: string; body: string | null; refId: string | null }
): void {
  core.transaction(() => {
    const existing = getInboxItem(core, id)
    if (!existing || existing.doneAt === null) {
      return
    }
    const next = {
      ...existing,
      ...change,
      createdAt: core.clock.now(),
      readAt: null,
      doneAt: null,
      doneAction: null
    }
    core.db
      .prepare(
        'UPDATE inbox SET title = ?, body = ?, ref_id = ?, created_at = ?, read_at = NULL, ' +
          'done_at = NULL, done_action = NULL WHERE id = ?'
      )
      .run(next.title, next.body, next.refId, next.createdAt, id)
    core.emit('inbox.updated', 'inbox', id, next)
  })
}
