import { randomUUID } from 'node:crypto'
import { holdRequest, heldInboxAction } from './hq-incoming-hold'
// Custom build (hq-mobile): what the paired phone presses — Do / Just reply on a request, a bell
// item's button — runs where that button's code lives, in the Orca+ window, exactly as it runs there.
import type { HqRequestDesktopAction } from '../../shared/rpc-contract/hq-projects-params'

/** Hands a payload to one window on a channel; false when no window can take it. */
type Sender = (channel: string, payload: unknown) => boolean

let sender: Sender | null = null

export function setHqDesktopSender(next: Sender | null): void {
  sender = next
}

type Run = { ok: true } | { ok: false; error: string }

const NO_WINDOW: Run = { ok: false, error: 'Orca+ has no open window on the Mac to run this in.' }

export function runHqRequestOnDesktop(id: string, action: HqRequestDesktopAction): Run {
  if (holdRequest(id)) {
    return { ok: false, error: 'Review this incoming request on your Mac.' }
  }
  return sender?.('hqProjects:runRequest', { id, action }) ? { ok: true } : NO_WINDOW
}

// Why: longer than the window waits for a new chat's pane (120 s), so its own reason comes first.
const REPORT_ANSWER_WAIT_MS = 150_000
const reportRuns = new Map<string, (run: Run) => void>()

/** The window says whether a report's decisions reached a chat; `error` null when they did. */
export function settleHqReportDecisions(id: string, error: string | null): void {
  reportRuns.get(id)?.(error === null ? { ok: true } : { ok: false, error })
}

/** Custom build (hq-reports): the owner's decisions on a report, for an HQ chat in the window. */
export function runHqReportDecisionsOnDesktop(path: string, text: string): Promise<Run> {
  const id = randomUUID()
  return new Promise((resolve) => {
    const finish = (run: Run): void => {
      clearTimeout(timer)
      reportRuns.delete(id)
      resolve(run)
    }
    // Why not a plain failure: the chat may still start, and words sent again would run twice.
    const timer = setTimeout(
      () =>
        finish({
          ok: false,
          error: 'Unconfirmed: no answer from the Mac window. Check there before you send it again.'
        }),
      REPORT_ANSWER_WAIT_MS
    )
    reportRuns.set(id, finish)
    if (!sender?.('hqProjects:runReportDecisions', { id, path, text })) {
      finish(NO_WINDOW)
    }
  })
}

/** Custom build (hq-plus-phone): HQ+'s «Write to HQ» on the phone, for the Ask HQ chat in the window. */
export function runHqAskOnDesktop(text: string): Run {
  return sender?.('hqProjects:askHq', { text }) ? { ok: true } : NO_WINDOW
}

export function runHqBellActionOnDesktop(itemId: string, actionId: string): Run {
  if (heldInboxAction(itemId)) {
    return { ok: false, error: 'Review this incoming request on your Mac.' }
  }
  return sender?.('hqProjects:runBellAction', { itemId, actionId }) ? { ok: true } : NO_WINDOW
}

/** Custom build (hq-plus-reports): brings a closed native chat back, for `orca chat send`. */
export function runHqReopenChatOnDesktop(sessionId: string, worktreeId: string): Run {
  return sender?.('hqProjects:reopenChat', { sessionId, worktreeId }) ? { ok: true } : NO_WINDOW
}
