import { HQ_JOURNAL_ALL_ROOMS, HQ_JOURNAL_KIND, hqJournalTitle } from '../../shared/hq-journal'
import type { HqThreadsDeps } from './hq-journal-threads'
import type { HqLeadHeld } from './hq-lead-batch'
import { hqLeadPassedOnLine, hqLeadSuccessorOf } from './hq-lead-successor'
import { deliverOrReopen, type HqDeliverDeps } from './hq-journal-send-live'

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

/** Custom build (hq-lead-batch): a held batch goes to the chat on the Lead's thread now.
 *  Custom build (hq-lead-successor, R3a): to the Lead that took over, when the plan names one. */
export async function hqDeliverLeadBatch(
  deps: HqDeliverDeps & { pulse: HqLeadPulse } & Pick<HqThreadsDeps, 'leadSuccessor'>,
  held: HqLeadHeld,
  prompt: string
): Promise<boolean> {
  const onThread = deps.pulse.deliverySession
    ? deps.pulse.deliverySession(held.sessionId)
    : hqLeadBatchSession(deps.pulse, held)
  if (!onThread) {
    return false
  }
  const next = await hqLeadSuccessorOf(deps, { sessionId: onThread }, null)
  const sessionId = next?.sessionId ?? onThread
  const original = deps.pulse.getSession(held.sessionId)
  const recipient = deps.pulse.getSession(sessionId)
  if (original && recipient?.workspace !== original.workspace) {
    return false
  }
  const worktreeId = recipient?.worktreeId ?? null
  const outgoing = next ? [hqLeadPassedOnLine(held.address), prompt].join('\n') : prompt
  return (await deliverOrReopen(deps, { sessionId, worktreeId }, outgoing)).taken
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
        `The Lead on ${held.address} took none of ${held.prompts.length} held messages; open it and send them again`
      ),
      body: prompt,
      needs: 'owner:reply',
      status: 'open',
      replyTo: null,
      refKind: 'session',
      refId: sessionId,
      source: LEAD_BATCH_SOURCE,
      dedupeKey: `${LEAD_BATCH_SOURCE}:${held.address}:${held.since}`
    }
  ])
}
