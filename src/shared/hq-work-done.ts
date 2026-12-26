// Custom build (P6, owner 26.12): a task leaves Progress only by the owner's Done, and he can take it back.

import type { PulseWorkTask } from './hq-work-plan'

/** 26.12.2026 in Moscow. Rows closed before it are history: they do not come back to the screen. */
export const HQ_PROGRESS_KEEPS_SINCE = Date.UTC(2026, 11, 25, 21)

/**
 * The task under Done, as it stood on the screen: `seen` is its last record then, null when it had none;
 * `shown` — its plan row word for word (hqWorkPlanRowShown), null when it had none.
 */
export type HqWorkDonePress = {
  work: string
  /** The plan's lasting id then; absent from a window or host before P2f. */
  workId?: string | null
  task: string
  seen: number | null
  shown: string | null
}

/** What the screen says of a plan row; any other text is a row he has not seen. */
export const hqWorkPlanRowShown = ({
  id,
  task,
  status,
  done
}: Pick<PulseWorkTask, 'id' | 'task' | 'status' | 'done'>): string =>
  JSON.stringify([id, task, status, done])

export type HqWorkDoneResult = {
  accepted: number
  /** Something was recorded after the screen was read: these stay for another look. */
  changed: number
}

export type HqWorkReturnResult = { returned: number }
