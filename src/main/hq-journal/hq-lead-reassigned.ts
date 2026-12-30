// Custom build (T12, 02.12): the Lead `orca hq reassign --from <old> --to <new>` named, for a message that
// comes to the old Lead after the move (hq-lead-of's successor asks it before its launched-Lead guess).
import type { HqLeadResult } from '../../shared/hq-lead-of'
import type { HqLeadSuccessorAsk, HqLeadSuccessorDeps, HqPlanText } from './hq-lead-of'
import type { hqPlanLeadRefs } from './hq-lead-plan-line'

const SHORT_ID = 8
const MAX_REASSIGN_HOPS = 8

export type HqPlanRef = {
  plan: HqPlanText
  ref: ReturnType<typeof hqPlanLeadRefs>[number] | undefined
}

/**
 * Custom build (T12): the Lead `orca hq reassign` moved the old Lead's chats to — of several, the newest a
 * plan names as its Lead now, else the newest. A Lead that leads no plan and gave its chats on too is
 * followed (old → new → newer); one a plan names leads, and the chain stops there.
 */
export function hqReassignedLead(
  deps: HqLeadSuccessorDeps,
  ask: HqLeadSuccessorAsk,
  self: ReadonlySet<string>,
  refs: readonly HqPlanRef[],
  open: ReadonlySet<string> | null
): HqLeadResult | null {
  if (!deps.reassignedTo) {
    return null
  }
  const namesOf = (sessionId: string, address: string | null): string[] => [
    ...new Set([
      ...(address ? [address] : []),
      sessionId,
      ...(address ? deps.listSessionsByAddress(address).map((s) => s.sessionId) : [])
    ])
  ]
  const planOf = (names: readonly string[]): HqPlanText | undefined => {
    const words = new Set([...names, ...names.map((name) => name.slice(0, SHORT_ID))])
    return refs.find(({ ref }) => ref?.current.some((word) => words.has(word)))?.plan
  }
  const resolve = (next: { lead: string; sessionId: string }) => {
    const address = next.lead.includes('/') ? next.lead : null
    const onThread = address ? deps.listSessionsByAddress(address)[0]?.sessionId : undefined
    const start = next.sessionId || onThread || next.lead
    let sessionId = deps.liveSessionOf?.(start) ?? start
    let byThreadOnly = false
    const thread = deps.getSession(sessionId)?.address ?? address
    // Why: a Lead relaunched on its thread without a recorded handoff; its one open chat leads now.
    if (open && !open.has(sessionId) && thread) {
      const ends = [
        ...new Set(
          deps
            .listSessionsByAddress(thread)
            .map((s) => deps.liveSessionOf?.(s.sessionId) ?? s.sessionId)
        )
      ].filter((id) => open.has(id))
      if (ends.length === 1) {
        sessionId = ends[0]
        byThreadOnly = true
      }
    }
    const names = [...new Set([next.lead, ...namesOf(sessionId, thread)])]
    return { lead: next.lead, sessionId, address: thread, names, plan: planOf(names), byThreadOnly }
  }
  let names = namesOf(ask.sessionId, ask.address)
  const seen = new Set(names)
  let found: ReturnType<typeof resolve> | null = null
  for (let hop = 0; hop < MAX_REASSIGN_HOPS; hop += 1) {
    const candidates = deps
      .reassignedTo(names)
      .filter((next) => !seen.has(next.lead))
      .map(resolve)
    const pick = candidates.find((lead) => lead.plan) ?? candidates[0]
    if (!pick) {
      break
    }
    found = pick
    if (pick.plan) {
      break
    }
    names = pick.names
    for (const name of names) {
      seen.add(name)
    }
  }
  if (!found || self.has(found.sessionId)) {
    return null
  }
  return {
    plan: found.plan?.file ?? '',
    address: found.address,
    sessionId: found.sessionId,
    open: open ? open.has(found.sessionId) : null,
    ...(found.byThreadOnly ? { byThreadOnly: true } : {})
  }
}
