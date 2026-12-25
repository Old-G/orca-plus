import type { OrcaRuntimeService } from '../runtime/orca-runtime'

/** Of several open leads, the one every other reports up to; null when the reports name no such lead. */
export function mainLead<T extends { sessionId: string }>(
  runtime: Pick<OrcaRuntimeService, 'pulseChats'>,
  leads: readonly T[]
): T | null {
  const pulse = runtime.pulseChats()
  const above = new Map(leads.map(({ sessionId }) => [sessionId, chainAbove(sessionId)]))
  const tops = leads.filter((lead) =>
    leads.every((other) => other === lead || above.get(other.sessionId)?.has(lead.sessionId))
  )
  // Why exactly one: leads that report to each other in a circle have no top.
  return tops.length === 1 ? tops[0] : null

  function chainAbove(start: string): Set<string> {
    const seen = new Set<string>()
    let next = pulse.reportParent(start)?.sessionId
    while (next && !seen.has(next) && seen.size < 32) {
      seen.add(next)
      next = pulse.reportParent(next)?.sessionId
    }
    return seen
  }
}
