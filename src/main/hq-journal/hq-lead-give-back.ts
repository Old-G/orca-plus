// Custom build (chat-folder-gone, T38): a Lead whose worktree was removed from Orca, with no chat after
// it, can never take its held messages. Each open sender gets its own back, once; every message also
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
import type { HqLeadHeld } from './hq-lead-batch'
import type { RelayDeps } from './hq-parent-reports'

const SOURCE = 'lead-give-back'

type GiveBackDeps = Required<Pick<RelayDeps, 'receipt' | 'deliver'>> & {
  pulse: Pick<HqThreadsDeps['pulse'], 'getSession' | 'record' | 'deliverySession'>
  /** The chat is open and its folder exists: a refusal is only for now. */
  canTake: (sessionId: string) => boolean
  now: () => number
}

const digestOf = (parts: unknown[]): string =>
  createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32)

function noticeText(address: string, prompts: string[]): string {
  const what = prompts.length === 1 ? 'your message' : `your ${prompts.length} messages`
  return [
    `Orca+ · not delivered: ${what} to ${address}. The folder that chat ran in no longer exists, and no chat continues it. If it still matters, send it to the chat that has the work now (\`orca hq sessions --json\`).`,
    ...prompts
  ].join('\n\n')
}

/** A row holds a limited body; a longer message takes several, so its end is not lost. */
function partsOf(prompt: string): { body: string; key: unknown[] }[] {
  const parts: { body: string; key: unknown[] }[] = []
  for (let at = 0; at < prompt.length; at += HQ_JOURNAL_BODY_MAX) {
    parts.push({ body: prompt.slice(at, at + HQ_JOURNAL_BODY_MAX), key: [prompt, at] })
  }
  return parts
}

/** The sender's chat now, when it took its messages back; null when it is closed or gone. Throws when
 *  an open one only refused for now. */
async function returnToSender(
  deps: GiveBackDeps,
  held: HqLeadHeld,
  sender: string,
  prompts: string[]
): Promise<string | null> {
  // The same id after a restart or a failed try: the host answers it from its receipt.
  const id = `${String(held.since).padStart(13, '0')}-${digestOf([SOURCE, held.sessionId, held.address, sender, prompts])}`
  const prior = await deps.receipt(id)
  if (prior) {
    return prior.sessionId
  }
  const current = () => (deps.pulse.deliverySession ? deps.pulse.deliverySession(sender) : sender)
  const target = current()
  if (!target) {
    return null
  }
  try {
    const taken = await deps.deliver(target, noticeText(held.address, prompts), id, () => {
      if (current() !== target) {
        throw new Error('The sender was handed off meanwhile.')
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
  if (now && deps.canTake(now)) {
    throw new Error(`The sender ${now} is open but did not take its messages back yet.`)
  }
  return null
}

/** Throws when a sender must be tried again, or a receipt or the journal fails: the batch then stays
 *  held, and a sender already told is not told twice. */
export async function hqGiveBackLeadBatch(deps: GiveBackDeps, held: HqLeadHeld): Promise<void> {
  const bySender = new Map<string | null, string[]>()
  held.prompts.forEach((prompt, index) => {
    const sender = held.senders?.[index] ?? null
    bySender.set(sender, [...(bySender.get(sender) ?? []), prompt])
  })
  const lead = deps.pulse.getSession(held.sessionId)
  const failures: unknown[] = []
  for (const [sender, prompts] of bySender) {
    let told: string | null = null
    try {
      told = sender ? await returnToSender(deps, held, sender, prompts) : null
    } catch (error) {
      failures.push(error)
      continue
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
        title: hqJournalTitle(
          `Not delivered to ${held.address}: its folder no longer exists; ${outcome}`
        ),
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
  }
  if (failures.length > 0) {
    throw failures[0]
  }
}
