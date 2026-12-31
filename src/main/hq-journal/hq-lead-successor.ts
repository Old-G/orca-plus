// Custom build (hq-lead-successor, R3a 29.11): a Lead's address outlives a handover.
// HL1 (31.12): the one place that says who gets a message for a chat — direct, urgent, held or handed back.
// It is asked when a message is sent and once more as the chat takes it, so keep it synchronous.
import type { HqThreadsDeps } from './hq-journal-threads'
import type { HqPlanHeir } from './hq-lead-of'

/** How often a message picks its chat anew when a handover lands while it is being given out. */
export const HQ_RECIPIENT_TRIES = 3

/** Custom build (hq-lead-successor, R3a): the line that tells the new Lead whom a message was for. */
export function hqLeadPassedOnLine(oldLead: string): string {
  return `(sent to ${oldLead}, which no longer leads this plan; Orca+ passed it to you, its Lead now)`
}

/** The chat was replaced between the choice and its taking the message: nothing was sent. */
export class HqRecipientChangedError extends Error {}

export type HqRecipientDeps = Pick<HqThreadsDeps, 'openTabs' | 'planHeirs'> & {
  pulse: Pick<HqThreadsDeps['pulse'], 'workChain'>
}

/** What the plans say now; plans that cannot be read say nothing. */
export async function hqPlanHeirOf(deps: HqRecipientDeps): Promise<HqPlanHeir | undefined> {
  return deps.planHeirs?.().catch((error: unknown) => {
    console.warn('[hq-lead-successor] plans not read:', error)
    return undefined
  })
}

const chainOf = (deps: HqRecipientDeps, id: string, planned?: HqPlanHeir): string[][] | null =>
  deps.pulse.workChain ? deps.pulse.workChain(id, planned) : [[id]]

/** The last of `chats` with an open tab, else the last. */
const lastOpen = (deps: HqRecipientDeps, chats: readonly string[]): string | null => {
  const open = deps.openTabs?.()
  return chats.findLast((id) => open?.has(id)) ?? chats.at(-1) ?? null
}

/** The chat that goes on with `id` itself by handoffs, whoever leads its team now. */
export function hqContinuationOf(deps: HqRecipientDeps, id: string): string | null {
  return lastOpen(deps, chainOf(deps, id)?.[0] ?? [])
}

/**
 * Who gets a message `from` wrote for `target`: the last open chat that had the work, else the last one.
 * Never the writer or a chat after it: a new Lead that asks the old one reaches the old one. `tookOver`:
 * another Lead gets it. Null when two chats continue the work.
 */
export function hqRecipientOf(
  deps: HqRecipientDeps,
  target: string,
  from: string | null,
  planned?: HqPlanHeir
): { sessionId: string; tookOver: boolean } | null {
  const threads = chainOf(deps, target, planned)
  if (!threads) {
    return null
  }
  const own = threads[0]
  const writer = from === null ? -1 : threads.findIndex((thread) => thread.includes(from))
  const reach =
    writer < 0
      ? threads
      : writer > 0
        ? threads.slice(0, writer)
        : [own.slice(0, Math.max(1, own.indexOf(from ?? '')))]
  const sessionId = lastOpen(deps, reach.flat()) ?? target
  return { sessionId, tookOver: !own.includes(sessionId) }
}
