import {
  HQ_JOURNAL_ALL_ROOMS,
  HQ_JOURNAL_BODY_MAX,
  HQ_JOURNAL_KIND,
  hqJournalTitle,
  type HqJournalEntry
} from '../../shared/hq-journal'
import { journalEntryAsInput } from './hq-journal-adapters'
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
    /** Custom build (T38): the chat's folder was removed from Orca, so it can never start again. */
    folderGone?: (sessionId: string) => boolean
  }

/** Custom build (hq-lead-batch): a held batch goes to the chat on the Lead's thread now.
 *  Custom build (hq-lead-successor, R3a): to the Lead that took over, when the plan names one. */
export async function hqDeliverLeadBatch(
  deps: BatchDelivery,
  held: HqLeadHeld,
  prompt: string,
  operationId?: string
): Promise<boolean | 'folder-gone'> {
  const onThread = deps.pulse.deliverySession
    ? deps.pulse.deliverySession(held.sessionId)
    : hqLeadBatchSession(deps.pulse, held)
  if (!onThread) {
    return false
  }
  const next = await hqLeadSuccessorOf(deps, { sessionId: onThread }, null)
  const confirmed = deps.successor?.(held.sessionId)
  const sessionId = next?.sessionId ?? confirmed ?? onThread
  // Only for the one certain recipient: a doubtful one is tried again and then goes to the owner.
  if (
    deps.folderGone?.(sessionId) &&
    deps.enabled?.() !== false &&
    (!deps.successor || confirmed === sessionId)
  ) {
    return 'folder-gone'
  }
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

const heldCount = (title: string) => Number(/^Check (\d+) held/.exec(title)?.[1] ?? 1)

/** The Lead's open lines whose messages fit in the new one, oldest first; one that does not stays open. */
function linesToFold(open: readonly HqJournalEntry[], prompt: string): HqJournalEntry[] {
  let size = prompt.length
  const fold: HqJournalEntry[] = []
  for (const line of open) {
    size += (line.body?.length ?? 0) + 2
    if (size > HQ_JOURNAL_BODY_MAX) {
      break
    }
    fold.unshift(line)
  }
  return fold
}

/** Custom build (hq-lead-batch): a batch no Lead took becomes the owner's card, with every message.
 *  T18: a Lead has one such open line — the new one takes over the messages of those before it. */
export function hqLeadBatchGiveUp(
  deps: {
    pulse: HqLeadPulse & Pick<HqThreadsDeps['pulse'], 'record' | 'list'>
    now: () => number
  },
  held: HqLeadHeld,
  prompt: string
): void {
  const sessionId = hqLeadBatchSession(deps.pulse, held)
  const session = deps.pulse.getSession(sessionId)
  const workspace = session?.workspace ?? HQ_JOURNAL_ALL_ROOMS
  const dedupeKey = `${LEAD_BATCH_SOURCE}:${held.sessionId}:${held.address}:${held.since}`
  // Why: a batch given up twice (a crash before the save) adds no row, so nothing would hold the texts.
  const known = deps.pulse.list({ dedupeKey, limit: 1 }).length > 0
  const older = known
    ? []
    : linesToFold(
        deps.pulse.list({
          address: held.address,
          source: LEAD_BATCH_SOURCE,
          status: 'open',
          workspaces: [workspace]
        }),
        prompt
      )
  const count = older.reduce((sum, line) => sum + heldCount(line.title), held.prompts.length)
  // One record call is one transaction: the older lines close only with their messages in the new one.
  deps.pulse.record([
    {
      workspace,
      // Why: a chat.message row is the chats' own talk and stays out of the feed; a report with the
      // owner's move is a card.
      kind: HQ_JOURNAL_KIND.chatReport,
      at: deps.now(),
      project: session?.project ?? 'hq',
      address: held.address,
      sessionId,
      personId: null,
      title: hqJournalTitle(`Check ${count} held messages for ${held.address} before resending`),
      body: [...older.map((line) => line.body), prompt].filter(Boolean).join('\n\n'),
      needs: 'owner:reply',
      status: 'open',
      replyTo: null,
      refKind: 'session',
      refId: sessionId,
      source: LEAD_BATCH_SOURCE,
      dedupeKey
    },
    ...older.map((line) => journalEntryAsInput(line, { status: 'done' }))
  ])
}
