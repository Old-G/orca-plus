// Custom build (hq-organism, B1 29.11): puts `orca hq board` on the host — the plan's Lead, the plan text,
// the dispatcher's read-only sweep and the open waitings.
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { getHqSessions } from '../hq-sessions/hq-sessions'
import { createHqBoard, provideHqBoard } from './hq-board'
import { getHqThreads } from './hq-journal-threads'
import { createHqLeadPlanOf, type HqLeadOfDeps, type HqPlanText } from './hq-lead-of'

export function registerHqBoard(
  runtime: Pick<OrcaRuntimeService, 'pulseListWaitings'>,
  plans: () => Promise<HqPlanText[]>,
  sessions: Pick<HqLeadOfDeps, 'getSession' | 'listSessionsByAddress'>
): void {
  provideHqBoard(
    createHqBoard({
      lead: async (caller, plan) => {
        const threads = getHqThreads()
        if (!threads) {
          throw new Error('HQ+ threads are not available on this host.')
        }
        return threads.lead(caller, plan)
      },
      plans,
      ownPlan: createHqLeadPlanOf({ plans, ...sessions }),
      sweep: async () => {
        const sessions = getHqSessions()
        if (!sessions) {
          throw new Error('The HQ+ session dispatcher is not available on this host.')
        }
        return sessions.sweep({ run: false })
      },
      ownerNames: () => (process.env.ORCA_HQ_OWNER_NAMES ?? '').split(','),
      waitings: () =>
        runtime.pulseListWaitings({ status: 'open' }).map((waiting) => ({
          direction: waiting.direction,
          title: waiting.title,
          person: waiting.project
        }))
    })
  )
}
