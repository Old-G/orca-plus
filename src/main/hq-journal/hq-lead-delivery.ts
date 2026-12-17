import { HQ_JOURNAL_ALL_ROOMS, HQ_JOURNAL_KIND, hqJournalTitle } from '../../shared/hq-journal'
import type { HqThreadsDeps } from './hq-journal-threads'
import type { HqLeadHeld } from './hq-lead-batch'
import { hqLeadPassedOnLine, hqLeadSuccessorOf } from './hq-lead-successor'
import { hqSessionClosed } from '../../shared/hq-sessions'
import type { RelayDeps } from './hq-parent-reports'
import type { HqDeliverDeps } from './hq-journal-send-live'

const LEAD_BATCH_SOURCE = 'lead-batch'
type HqLeadPulse = Pick<
  HqThreadsDeps['pulse'],
  'getSession' | 'listSessionsByAddress' | 'liveSessionOf' | 'deliverySession'
>

/** Custom build (hq-lead-batch): the chat on the Lead's thread now — a handoff's new chat takes it over.
 *  Custom build (hq-handoff-parked, T7): followed to the live end of the chain, so a successor that got
 *  another address (or none yet) still takes the batch instead of the parked chat. */
export function hqLeadBatchSession(pulse: HqLeadPulse, held: HqLeadHeld): string {
  if (pulse.deliverySession) {
    return pulse.deliverySession(held.sessionId) ?? held.sessionId
  }
  if (pulse.liveSessionOf) {
    return pulse.liveSessionOf(held.sessionId)
  }
  const next = pulse
    .listSessionsByAddress(held.address)
    .filter((s) => s.parentSessionId === held.sessionId)
  return next.length === 1 ? next[0].sessionId : held.sessionId
}

export type BatchDelivery = HqDeliverDeps & { pulse: HqLeadPulse } & Pick<
    HqThreadsDeps,
    'leadSuccessor' | 'openTabs'
  > &
  Pick<RelayDeps, 'sameHost' | 'successor'> & {
    enabled?: () => boolean
    sendHeld?: RelayDeps['deliver']
  }

/** Custom build (hq-lead-batch): a held batch goes to the chat on the Lead's thread now.
 *  Custom build (hq-lead-successor, R3a): to the Lead that took over, when the plan names one. */
export async function hqDeliverLeadBatch(
  deps: BatchDelivery,
  held: HqLeadHeld,
  prompt: string,
  operationId?: string
): Promise<boolean> {
  const onThread = deps.pulse.deliverySession
    ? deps.pulse.deliverySession(held.sessionId)
    : hqLeadBatchSession(deps.pulse, held)
  if (!onThread) {
    return false
  }
  const next = await hqLeadSuccessorOf(deps, { sessionId: onThread }, null)
  const confirmed = deps.successor?.(held.sessionId)
  const sessionId = next?.sessionId ?? confirmed ?? onThread
  const valid = () => {
    if (deps.enabled && !deps.enabled()) {
      return false
    }
    if (deps.openTabs && !deps.openTabs()?.has(sessionId)) {
      return false
    }
    if (deps.successor && deps.successor(held.sessionId) !== sessionId) {
      return false
    }
    if (deps.sameHost && !deps.sameHost(held.sessionId, sessionId)) {
      return false
    }
    const original = deps.pulse.getSession(held.sessionId)
    const recipient = deps.pulse.getSession(sessionId)
    if (
      !original ||
      !recipient ||
      hqSessionClosed(recipient) ||
      original.workspace !== recipient.workspace
    ) {
      return false
    }
    if (deps.pulse.deliverySession && deps.pulse.deliverySession(sessionId) !== sessionId) {
      return false
    }
    return (
      !deps.sendHeld ||
      (!!recipient.worktreeId && deps.sessionWorkspace(sessionId) === recipient.worktreeId)
    )
  }
  if (!valid()) {
    return false
  }
  const outgoing =
    sessionId !== onThread ? [hqLeadPassedOnLine(held.address), prompt].join('\n') : prompt
  if (!deps.sendHeld) {
    return deps.deliver(sessionId, outgoing)
  }
  if (!operationId) {
    return false
  }
  return !!(await deps.sendHeld(sessionId, outgoing, operationId, () => {
    if (!valid()) {
      throw new Error('The supervising chat changed during batch admission.')
    }
  }))
}

/** Custom build (hq-lead-batch): a batch no Lead took becomes the owner's card, with every message. */
export function hqLeadBatchGiveUp(
  deps: { pulse: HqLeadPulse & Pick<HqThreadsDeps['pulse'], 'record'>; now: () => number },
  held: HqLeadHeld,
  prompt: string
): void {
  const sessionId = hqLeadBatchSession(deps.pulse, held)
  const session = deps.pulse.getSession(sessionId)
  deps.pulse.record([
    {
      workspace: session?.workspace ?? HQ_JOURNAL_ALL_ROOMS,
      // Why: a chat.message row is the chats' own talk and stays out of the feed; a report with the
      // owner's move is a card.
      kind: HQ_JOURNAL_KIND.chatReport,
      at: deps.now(),
      project: session?.project ?? 'hq',
      address: held.address,
      sessionId,
      personId: null,
      title: hqJournalTitle(
        `Check ${held.prompts.length} held messages for ${held.address} before resending`
      ),
      body: prompt,
      needs: 'owner:reply',
      status: 'open',
      replyTo: null,
      refKind: 'session',
      refId: sessionId,
      source: LEAD_BATCH_SOURCE,
      dedupeKey: `${LEAD_BATCH_SOURCE}:${held.sessionId}:${held.address}:${held.since}`
    }
  ])
}
