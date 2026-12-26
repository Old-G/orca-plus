// Custom build (P6, owner 26.12): a task leaves Progress only by the owner's Done, and he can take it back.

/** 26.12.2026 in Moscow. Rows closed before it are history: they do not come back to the screen. */
export const HQ_PROGRESS_KEEPS_SINCE = Date.UTC(2026, 11, 25, 21)

/**
 * The task under Done, as it stood on the screen: `seen` is its last record then, null when it had none;
 * `closed` — whether its plan called it done.
 */
export type HqWorkDonePress = { work: string; task: string; seen: number | null; closed: boolean }

export type HqWorkDoneResult = {
  accepted: number
  /** Something was recorded after the screen was read: these stay for another look. */
  changed: number
}

export type HqWorkReturnResult = { returned: number }
