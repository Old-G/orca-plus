// Custom build (P4): the words of the Progress lines. The words come in, each side's own translation.
import type { HqProgressLabel, HqProgressPointState, HqProgressStage } from '../hq-progress'

export type HqProgressWords = {
  stages: Record<HqProgressStage, string>
  states: Record<HqProgressPointState, string>
  labels: Record<HqProgressLabel, string>
  stalled: string
  stageUnknown: string
  closedInPlan: string
  /** Before the plan's own Status text, which is not a stage. */
  planSays: (text: string) => string
  /** «Checking · 4 of 6», where the stages have no names over them. */
  stageOf: (stage: string, place: number) => string
  openReport: (title: string) => string
  accepted: (count: number) => string
  unrecorded: (count: number) => string
  chatsWithoutTask: (count: number) => string
  lastRecord: (at: number) => string
  noProject: string
  noTitle: string
  empty: string
}
