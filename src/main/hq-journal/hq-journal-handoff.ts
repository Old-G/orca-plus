// Custom build (hq-plus-reports): a handoff's new chat takes over the old one's thread — its address,
// role and open questions. Custom build (hq-handoff-parked, T7 25.11): also when the old chat had no
// address; the parent link and the `session.handoff` row are what park it.
import {
  HQ_JOURNAL_KIND,
  HQ_JOURNAL_MAX_LIMIT,
  HQ_PHONE_UNSENT_SOURCE
} from '../../shared/hq-journal'
import { journalEntryAsInput } from './hq-journal-adapters'
import { carriedQuestion, DELIVERY_CARD_SOURCE } from './hq-current-report'
import { hqCarryChatRole } from './hq-journal-chat-role'
import type { HqThreadsDeps } from './hq-journal-threads'

/** False when nothing was written: HQ+ is off, or Orca+ never saw the old chat. */
export function hqHandOff(
  deps: Pick<HqThreadsDeps, 'pulse' | 'enabled' | 'now' | 'onHandoff'>,
  fromSessionId: string,
  toSessionId: string
): boolean {
  const from = deps.pulse.getSession(fromSessionId)
  if (!from || !deps.enabled() || !toSessionId || fromSessionId === toSessionId) {
    return false
  }
  // Why: a chat started by `orca agent launch` is known already, in its own worktree and project.
  const own = deps.pulse.getSession(toSessionId)
  if (
    own &&
    (own.workspace !== from.workspace ||
      (own.parentSessionId && own.parentSessionId !== fromSessionId))
  ) {
    return false
  }
  const continueTo = deps.pulse.deliverySession ?? deps.pulse.liveSessionOf
  const continued = continueTo?.(fromSessionId)
  if (
    continued === null ||
    (continued && continued !== fromSessionId && continued !== toSessionId)
  ) {
    return false
  }
  if (own && continueTo && continueTo(toSessionId) !== toSessionId) {
    return false
  }
  const dedupeKey = `session.handoff:${fromSessionId}:${toSessionId}`
  if (own?.parentSessionId === fromSessionId && deps.pulse.list({ dedupeKey, limit: 1 }).length) {
    return true
  }
  const at = deps.now()
  deps.pulse.noteSessions([
    {
      ...from,
      agent: own?.agent ?? from.agent,
      worktreeId: own?.worktreeId ?? from.worktreeId,
      workspace: own?.workspace ?? from.workspace,
      project: own?.project ?? from.project,
      sessionId: toSessionId,
      parentSessionId: fromSessionId,
      state: 'working',
      at
    }
  ])
  hqCarryChatRole(deps.pulse, fromSessionId, toSessionId, at)
  // Why: the new chat carries the old one's open questions; they are no longer the owner's move there.
  const asked = deps.pulse
    .list({
      sessionId: fromSessionId,
      needs: 'owner',
      status: 'open',
      limit: HQ_JOURNAL_MAX_LIMIT
    })
    .filter((entry) => entry.kind === HQ_JOURNAL_KIND.chatReport && entry.dedupeKey)
  deps.pulse.record([
    ...asked.map((entry) => journalEntryAsInput(entry, { status: 'done' })),
    // A delivery card asks who takes the old chat's report: now the new chat's Lead, not the owner.
    ...asked.flatMap((entry) =>
      entry.source === DELIVERY_CARD_SOURCE && entry.replyTo
        ? [carriedQuestion(entry, entry.replyTo, at)]
        : []
    ),
    ...asked
      .filter((entry) => entry.source !== DELIVERY_CARD_SOURCE)
      .map((entry) =>
        journalEntryAsInput(entry, {
          at,
          project: own?.project ?? from.project,
          sessionId: toSessionId,
          address: from.address ?? own?.address ?? entry.address,
          body: entry.body,
          links: entry.links,
          refKind: 'session',
          refId: toSessionId,
          replyTo: entry.id,
          // Why kept: the new chat's reports do not answer a message that did not go.
          source: entry.source === HQ_PHONE_UNSENT_SOURCE ? entry.source : 'handoff',
          dedupeKey: `${dedupeKey}:question:${entry.id}`
        })
      ),
    {
      workspace: from.workspace,
      placement: 'firm',
      kind: HQ_JOURNAL_KIND.sessionHandoff,
      at,
      project: from.project,
      address: from.address,
      sessionId: toSessionId,
      personId: null,
      title: `Handoff: a new chat continues ${from.address ?? fromSessionId.slice(0, 8)}`,
      needs: 'nobody',
      status: 'done',
      replyTo: null,
      refKind: 'session',
      refId: fromSessionId,
      source: 'handoff',
      dedupeKey
    }
  ])
  deps.onHandoff?.(fromSessionId, toSessionId)
  return true
}
