import {
  HQ_JOURNAL_ALL_ROOMS,
  HQ_JOURNAL_BODY_MAX,
  HQ_JOURNAL_KIND,
  HQ_LEAD_BATCH_SOURCE,
  hqJournalTitle,
  type HqJournalEntry
} from '../../shared/hq-journal'
import { journalEntryAsInput } from './hq-journal-adapters'
import type { HqThreadsDeps } from './hq-journal-threads'
import type { HqLeadFlush, HqLeadHeld } from './hq-lead-batch'
import { hqLeadPassedOnLine, hqOpenChatOf, hqRecipientOf } from './hq-lead-successor'
import { partsOf } from './hq-lead-give-back'
import type { RelayDeps } from './hq-parent-reports'
import type { HqDeliverDeps } from './hq-journal-send-live'

type HqLeadPulse = Pick<
  HqThreadsDeps['pulse'],
  'getSession' | 'listSessionsByAddress' | 'liveSessionOf' | 'deliverySession' | 'recordedChain'
>

/** Custom build (hq-lead-batch): the chat on the Lead's thread now — a handoff's new chat takes it over.
 *  Custom build (hq-handoff-parked, T7): followed to the live end of the chain, so a successor that got
 *  another address (or none yet) still takes the batch instead of the parked chat. */
export function hqLeadBatchSession(
  pulse: HqLeadPulse,
  held: HqLeadHeld,
  openTabs?: HqThreadsDeps['openTabs']
): string {
  if (pulse.deliverySession || pulse.liveSessionOf) {
    return hqOpenChatOf({ pulse, openTabs }, held.sessionId) ?? held.sessionId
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
  Pick<RelayDeps, 'successor'> & {
    enabled?: () => boolean
    sendHeld?: RelayDeps['deliver']
    /** Custom build (T38): the chat's folder was removed from Orca, so it can never start again. */
    folderGone?: (sessionId: string) => boolean
    /** The chat is in a turn or waits on a prompt. */
    working?: (sessionId: string) => boolean
    log?: (message: string) => void
  }

/** Custom build (hq-lead-batch): a held batch goes to the chat that has the Lead's work now (hq-lead-successor). */
export async function hqDeliverLeadBatch(
  deps: BatchDelivery,
  held: HqLeadHeld,
  prompt: string,
  operationId?: string
): Promise<HqLeadFlush> {
  const refused = (why: string, result: HqLeadFlush = false): HqLeadFlush => {
    deps.log?.(`batch ${held.since} for ${held.sessionId} not taken: ${why}`)
    return result
  }
  if (deps.enabled?.() === false) {
    return refused('HQ+ journal is off', 'wait')
  }
  const linked = !!(deps.pulse.deliverySession || deps.pulse.liveSessionOf)
  const onThread = linked
    ? hqOpenChatOf(deps, held.sessionId)
    : hqLeadBatchSession(deps.pulse, held)
  if (!onThread) {
    return refused('several chats continue it')
  }
  const { sessionId, tookOver } = await hqRecipientOf(
    deps,
    linked ? held.sessionId : onThread,
    null,
    true
  )
  if (!sessionId) {
    return refused('several chats continue its Lead')
  }
  if (deps.folderGone?.(sessionId)) {
    return refused(`the folder of ${sessionId} is gone`, 'folder-gone')
  }
  const open = () => !deps.openTabs || deps.openTabs()?.has(sessionId) === true
  if (!open()) {
    return refused(`${sessionId} has no open tab`)
  }
  const passedOn =
    tookOver !== null ||
    (sessionId !== held.sessionId && deps.pulse.getSession(sessionId)?.address !== held.address)
  const outgoing = passedOn ? [hqLeadPassedOnLine(held.address), prompt].join('\n') : prompt
  if (!deps.sendHeld) {
    return deps.deliver(sessionId, outgoing)
  }
  if (!operationId) {
    return false
  }
  const taken = await deps.sendHeld(sessionId, outgoing, operationId, () => {
    if (
      deps.enabled?.() === false ||
      !open() ||
      hqOpenChatOf(deps, sessionId) !== sessionId ||
      hqOpenChatOf(deps, held.sessionId) !== onThread
    ) {
      throw new Error('The supervising chat changed during batch admission.')
    }
  })
  if (taken) {
    return true
  }
  return deps.working?.(sessionId)
    ? refused(`${sessionId} is in a turn`, 'wait')
    : refused(`${sessionId} refused it`)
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
  const dedupeKey = `${HQ_LEAD_BATCH_SOURCE}:${held.sessionId}:${held.address}:${held.since}`
  // Why: a batch given up twice (a crash before the save) adds no row, so nothing would hold the texts.
  const known = deps.pulse.list({ dedupeKey, limit: 1 }).length > 0
  const older = known
    ? []
    : linesToFold(
        deps.pulse.list({
          address: held.address,
          source: HQ_LEAD_BATCH_SOURCE,
          status: 'open',
          workspaces: [workspace]
        }),
        prompt
      )
  const note =
    prompt.length > HQ_JOURNAL_BODY_MAX
      ? 'Only the start; the full text is in this thread’s history.\n\n'
      : ''
  const count = older.reduce((sum, line) => sum + heldCount(line.title), held.prompts.length)
  // Why: a row's body is cut at its limit, and these rows are the last copy of a long message.
  const parts = prompt.length > HQ_JOURNAL_BODY_MAX ? partsOf(prompt) : []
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
      body: note + [...older.map((line) => line.body), prompt].filter(Boolean).join('\n\n'),
      needs: 'owner:reply',
      status: 'open',
      replyTo: null,
      refKind: 'session',
      refId: sessionId,
      source: HQ_LEAD_BATCH_SOURCE,
      dedupeKey
    },
    ...parts.map((part, index) => ({
      workspace,
      kind: HQ_JOURNAL_KIND.chatMessage,
      at: deps.now(),
      project: session?.project ?? 'hq',
      address: held.address,
      sessionId,
      personId: null,
      title: hqJournalTitle(
        `Held messages for ${held.address}, full text, part ${index + 1} of ${parts.length}`
      ),
      body: part.body,
      needs: 'nobody',
      status: 'dropped' as const,
      replyTo: null,
      refKind: 'session' as const,
      refId: sessionId,
      source: HQ_LEAD_BATCH_SOURCE,
      dedupeKey: `${dedupeKey}:part-${index + 1}`
    })),
    ...older.map((line) => journalEntryAsInput(line, { status: 'done' }))
  ])
}
