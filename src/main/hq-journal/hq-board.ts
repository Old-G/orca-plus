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
  sweep: () => Promise<{ sessions: HqLiveSession[]; actions: HqSweepAction[] }>
  waitings: () => HqBoardWaiting[]
  ownerNames?: () => string[]
}

export type HqBoardService = { board: (caller: HqCaller, plan?: string) => Promise<HqBoard> }

export function createHqBoard(deps: HqBoardDeps): HqBoardService {
  return {
    async board(caller, plan) {
      const lead = await deps.lead(caller, plan)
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
