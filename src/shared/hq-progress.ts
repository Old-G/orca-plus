// Custom build (P3 26.12): the Progress screen's model — project → tasks → six points of a line,
// built by buildHqProgress (hq-progress-build.ts).
// A stage comes only from a written record (hq-work-stage.ts); without one it is unknown, never guessed.
import type { HqProgressKnownProject } from './hq-progress-project'
import type { PulseWorkCard } from './hq-work-plan'
import { HQ_WORK_AGENT_STAGES, type HqWorkStage, type HqWorkStageState } from './hq-work-stage'

export const HQ_PROGRESS_STAGES = ['ask', ...HQ_WORK_AGENT_STAGES, 'accepted'] as const
export type HqProgressStage = (typeof HQ_PROGRESS_STAGES)[number]

/**
 * `passed`/`current`/`ahead`: by the records. `skipped`: the task is past it, but nothing says this stage
 * was done. `unknown`: no record to judge by.
 */
export type HqProgressPointState = 'passed' | 'current' | 'ahead' | 'skipped' | 'unknown'

export type HqProgressPoint = {
  stage: HqProgressStage
  state: HqProgressPointState
  /** The chat to open: the recorded one itself, never its successor. Null: none is known. */
  chat: { sessionId: string; messageId: string | null } | null
  /** Opens instead of a chat: the plan file, for a plan nobody recorded. */
  page: string | null
  at: number | null
  evidence: string | null
}

export type HqProgressLabel = 'read-report' | 'not-finished'

/** Why the task stands where it does in the list: `owner` and `stuck` come first. */
export type HqProgressGroup = 'owner' | 'stuck' | 'going' | 'unknown' | 'accepted'

export type HqProgressTask = {
  key: string
  /** Plan key, or `chat:<first session>` for a chat without a plan. */
  work: string
  /** Plan row id; '' for a chat without a plan. */
  row: string
  /** Null: a chat nobody named. */
  title: string | null
  /** `plan`: the row's own Status cell — the plan's words, not a stage. */
  caption: { text: string; source: 'record' | 'plan' } | null
  /** Null: stage unknown. */
  stage: HqWorkStage | null
  /** Always six, in HQ_PROGRESS_STAGES order. */
  points: HqProgressPoint[]
  group: HqProgressGroup
  labels: HqProgressLabel[]
  /** Seven days without a new record: «stands», never «done». */
  stalled: boolean
  /** The plan marks the row closed — which does not mean it works. */
  closedInPlan: boolean
  report: string | null
  /** The last record; null when there is none. */
  lastAt: number | null
}

export type HqProgressProject = {
  key: string
  repoId: string
  name: string
  /** What waits for the owner, then what is stuck, going, unknown. */
  tasks: HqProgressTask[]
  accepted: HqProgressTask[]
  /** No record, and the plan's row or the plan itself is closed or stands: old work, to fold away. */
  unrecorded: HqProgressTask[]
  chatsWithoutTask: number
}

export type HqProgress = {
  projects: HqProgressProject[]
  /** All of them, also those of projects the screen leaves out. */
  chatsWithoutTask: number
  /** The last record of all; null when nothing is recorded. */
  lastAt: number | null
}

export type HqProgressWork = Pick<
  PulseWorkCard,
  'key' | 'planPath' | 'state' | 'stateWhy' | 'chats' | 'tasks'
> & {
  /** The plan's Lead chats, past ones too: what a Lead records for a row, another chat did. */
  leads: readonly string[]
}

/** What `hq.workStages` answers. */
export type HqProgressFacts = { tasks: HqProgressState[]; works: HqProgressWork[] }

/** `chatProject`, `chatRepoId`: only for a chat without a plan, as the host last saw it. */
export type HqProgressState = HqWorkStageState & {
  chatProject?: string | null
  chatRepoId?: string | null
}

export type HqProgressChat = {
  sessionId: string
  project: string | null
  title: string | null
  /** The chats it continued, back to the first. */
  continues: readonly string[]
}

export type HqProgressInput = {
  works: readonly HqProgressWork[]
  stages: readonly HqProgressState[]
  /** The chats the screen would show in the chat tree. */
  chats: readonly HqProgressChat[]
  /** The projects Orca has: a task is grouped only under one of these. */
  projects: readonly HqProgressKnownProject[]
  now: number
}
