// Custom build (hq-organism, B1 29.11): `orca hq board` reads the Lead's plan, the live chats, the open
// waitings and the sweep's «lost» rows, and hands them to the pure builder in shared/hq-board.
import { buildHqBoard, type HqBoard, type HqBoardWaiting } from '../../shared/hq-board'
import { hqPlanRows } from '../../shared/hq-plan-rows'
import type { HqLeadResult } from '../../shared/hq-lead-of'
import type { HqLiveSession, HqSweepAction } from '../../shared/hq-sessions'
import type { HqCaller } from './hq-journal-rooms'
import type { HqPlanText } from './hq-lead-of'

export type HqBoardDeps = {
  lead: (caller: HqCaller, plan?: string) => Promise<HqLeadResult>
  plans: () => Promise<HqPlanText[]>
  /** The plan this chat leads now (C2 bug 5); without it `board` asks `lead` only. */
  ownPlan?: (sessionId: string | null | undefined) => Promise<string | null>
  sweep: () => Promise<{ sessions: HqLiveSession[]; actions: HqSweepAction[] }>
  waitings: () => HqBoardWaiting[]
  ownerNames?: () => string[]
}

export type HqBoardService = { board: (caller: HqCaller, plan?: string) => Promise<HqBoard> }

export function createHqBoard(deps: HqBoardDeps): HqBoardService {
  return {
    async board(caller, plan) {
      // Why: a Lead's `board` is its own plan; `lead` answers «who is my Lead», which skips the plan it leads.
      const own = plan ? null : ((await deps.ownPlan?.(caller.sessionId)) ?? null)
      const lead = await deps.lead(caller, plan ?? own ?? undefined)
      if (!lead.plan) {
        throw new Error(
          'This chat has a supervising chat but no plan in HQ/runs. Pass --plan <file>.'
        )
      }
      const text = (await deps.plans()).find((candidate) => candidate.file === lead.plan)
      if (!text) {
        throw new Error(`Plan ${lead.plan} not found in HQ/runs.`)
      }
      const swept = await deps.sweep()
      return buildHqBoard({
        plan: lead.plan,
        rows: hqPlanRows(text.text),
        sessions: swept.sessions,
        waitings: deps.waitings(),
        ownerNames: deps.ownerNames?.(),
        lost: swept.actions.flatMap((action) => (action.kind === 'lost' ? [action.address] : []))
      })
    }
  }
}

let provided: HqBoardService | null = null

export function provideHqBoard(service: HqBoardService | null): void {
  provided = service
}

export function getHqBoard(): HqBoardService | null {
  return provided
}
