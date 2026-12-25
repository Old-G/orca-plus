import type { HqOpenLead } from '../../shared/hq-send-to-project'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { LedProject } from './hq-project-lead-plans'
import { projectChats } from './hq-project-launch'

/** The leads a «several leads» refusal is about, for the owner to pick one; none once they cannot be read. */
export async function openLeadsOf(
  runtime: OrcaRuntimeService,
  store: Store,
  target: LedProject
): Promise<HqOpenLead[]> {
  try {
    const chats = await projectChats(runtime, store, target)
    return chats.candidates().map(({ sessionId }) => ({
      sessionId,
      name: runtime.pulseGetSession(sessionId)?.address ?? `Lead · ${sessionId.slice(0, 8)}`
    }))
  } catch (error) {
    console.warn('[hq-router] the open leads were not listed:', error)
    return []
  }
}
