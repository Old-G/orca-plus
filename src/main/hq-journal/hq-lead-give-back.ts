// Custom build (chat-folder-gone, T38): a Lead whose worktree was removed from Orca, with no chat after
// it, can never take its held messages; LB1 (owner 31.12): nor can a closed Lead no open chat continues. Each open sender gets its own back, once; every message also
// gets a «not delivered» row in the journal, the only trace when its sender is closed or unknown.
import { createHash } from 'node:crypto'
import {
  HQ_JOURNAL_ALL_ROOMS,
  HQ_JOURNAL_BODY_MAX,
  HQ_JOURNAL_KIND,
  hqJournalTitle,
  type HqJournalInput
} from '../../shared/hq-journal'
import type { HqThreadsDeps } from './hq-journal-threads'
import type { HqLeadGivenBack, HqLeadHeld } from './hq-lead-batch'
import type { HqLeadReturnReason } from './hq-lead-held'
import { hqPlanHeirOf, hqRecipientOf } from './hq-lead-successor'
import { AGENT_SESSION_MAX_NEW_OPERATION_AGE_MS } from '../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import type { RelayDeps } from './hq-parent-reports'

const SOURCE = 'lead-give-back'

type GiveBackDeps = Required<Pick<RelayDeps, 'receipt' | 'deliver'>> & {
  pulse: Pick<HqThreadsDeps['pulse'], 'getSession' | 'record' | 'workChain'>
  openTabs?: HqThreadsDeps['openTabs']
  planHeirs?: HqThreadsDeps['planHeirs']
  /** The chat is open and its folder exists: a refusal is only for now. */
  canTake: (sessionId: string) => boolean
  /** The chat is in a turn or waits on a prompt. */
  working: (sessionId: string) => boolean
  /** The HQ+ journal is switched off. */
  paused?: () => boolean
  now: () => number
}

const digestOf = (parts: unknown[]): string =>
  createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32)

/** The sender surely did not take its messages, and may later. */
class SenderRefusedError extends Error {}

const WHY: Record<HqLeadReturnReason, { notice: string; row: string }> = {
  'folder-gone': {
    notice: 'The folder that chat ran in no longer exists, and no chat continues it.',
    row: 'its folder no longer exists'
  },
  'not-taken': {
    notice: 'That chat is closed or did not take it, and no open chat continues its work.',
    row: 'it is closed or did not take it'
  }
}

function noticeText(address: string, prompts: string[], why: HqLeadReturnReason): string {
  const what = prompts.length === 1 ? 'your message' : `your ${prompts.length} messages`
  return [
    `Orca+ · not delivered: ${what} to ${address}. ${WHY[why].notice} If it still matters, send it to the chat that has the work now (\`orca hq sessions --json\`).`,
    ...prompts
  ].join('\n\n')
}

/** A row holds a limited body; a longer message takes several, so its end is not lost. */
export function partsOf(prompt: string): { body: string; key: unknown[] }[] {
  const parts: { body: string; key: unknown[] }[] = []
  for (let at = 0, end = 0; at < prompt.length; at = end) {
    end = Math.min(at + HQ_JOURNAL_BODY_MAX, prompt.length)
    // A cut in the middle of a two-unit character moves before it.
    if (end < prompt.length && /[\uD800-\uDBFF]/.test(prompt[end - 1])) {
      end -= 1
    }
    parts.push({ body: prompt.slice(at, end), key: [prompt, at] })
  }
  return parts
}

/** The host refuses a new operation older than a day, so a later day has an id of its own; oldest first. */
function returnIds(deps: GiveBackDeps, held: HqLeadHeld, sender: string, prompts: string[]) {
  const day = AGENT_SESSION_MAX_NEW_OPERATION_AGE_MS
  const digest = digestOf([SOURCE, held.sessionId, held.address, sender, prompts])
  const days = Math.max(0, Math.floor((deps.now() - held.since) / day))
  return Array.from(
    { length: days + 1 },
    (_, i) => `${String(held.since + i * day).padStart(13, '0')}-${digest}`
  )
}

/** The chat that has the sender's work, when it took the messages back; null when it is closed or gone.
 *  Throws SenderRefusedError when an open one only refused for now. */
async function returnToSender(
  deps: GiveBackDeps,
  held: HqLeadHeld,
  sender: string,
  prompts: string[],
  why: HqLeadReturnReason,
  last: boolean
): Promise<string | null> {
  // The same ids after a restart or a failed try: the host answers them from its receipts.
  const ids = returnIds(deps, held, sender, prompts)
  for (const id of ids) {
    const prior = await deps.receipt(id)
    if (prior) {
      return prior.sessionId
    }
  }
  const id = ids.at(-1) ?? ''
  const planned = await hqPlanHeirOf(deps)
  const current = () => hqRecipientOf(deps, sender, null, planned)?.sessionId ?? null
  const target = current()
  if (!target) {
    return null
  }
  try {
    const taken = await deps.deliver(target, noticeText(held.address, prompts, why), id, () => {
      if (deps.paused?.() || current() !== target) {
        throw new Error('The sender was handed off meanwhile, or the HQ+ journal is off.')
      }
    })
    if (taken) {
      return target
    }
  } catch (error) {
    // A send may fail after the chat took it; only the receipt tells.
    console.warn('[hq-lead-batch] could not hand messages back:', error)
    const admitted = await deps.receipt(id)
    if (admitted) {
      return admitted.sessionId
    }
  }
  const now = current()
  if (now && deps.canTake(now) && (!last || deps.working(now))) {
    throw new SenderRefusedError(
      `The sender ${now} is open but did not take its messages back yet.`
    )
  }
  return null
}

/** What is left to try again: the messages of a sender that refused for now, and apart from them those
 *  whose receipt or journal row failed. A sender's own messages keep their return id meanwhile. */
export async function hqGiveBackLeadBatch(
  deps: GiveBackDeps,
  held: HqLeadHeld,
  why: HqLeadReturnReason,
  last = false
): Promise<HqLeadGivenBack> {
  const bySender = new Map<string | null, string[]>()
  held.prompts.forEach((prompt, index) => {
    const sender = held.senders?.[index] ?? null
    bySender.set(sender, [...(bySender.get(sender) ?? []), prompt])
  })
  const lead = deps.pulse.getSession(held.sessionId)
  const refused = new Set<string | null>()
  const unsettled = new Set<string | null>()
  for (const [sender, prompts] of bySender) {
    try {
      const told = sender ? await returnToSender(deps, held, sender, prompts, why, last) : null
      if (!told && deps.paused?.()) {
        throw new SenderRefusedError('The HQ+ journal is off.')
      }
      const outcome = told
        ? `returned to ${deps.pulse.getSession(told)?.address ?? told}`
        : 'its sender could not be told'
      deps.pulse.record(
        prompts.flatMap(partsOf).map((part): HqJournalInput => ({
          workspace: lead?.workspace ?? HQ_JOURNAL_ALL_ROOMS,
          kind: HQ_JOURNAL_KIND.chatMessage,
          at: deps.now(),
          project: lead?.project ?? 'hq',
          address: held.address,
          sessionId: held.sessionId,
          personId: null,
          title: hqJournalTitle(`Not delivered to ${held.address}: ${WHY[why].row}; ${outcome}`),
          body: part.body,
          needs: 'nobody',
          status: 'dropped',
          replyTo: null,
          refKind: 'session',
          refId: held.sessionId,
          source: SOURCE,
          dedupeKey: `${SOURCE}:${held.sessionId}:${held.since}:${digestOf([held.address, sender, ...part.key])}`
        }))
      )
    } catch (error) {
      console.warn('[hq-lead-batch] messages not handed back yet:', error)
      const list = error instanceof SenderRefusedError ? refused : unsettled
      list.add(sender)
    }
  }
  const partOf = (senders: ReadonlySet<string | null>): HqLeadHeld | null => {
    const keep = held.prompts.flatMap((prompt, index) => {
      const sender = held.senders?.[index] ?? null
      return senders.has(sender) ? [{ prompt, sender }] : []
    })
    return keep.length > 0
      ? { ...held, prompts: keep.map((k) => k.prompt), senders: keep.map((k) => k.sender) }
      : null
  }
  return { refused: partOf(refused), unsettled: partOf(unsettled) }
}
