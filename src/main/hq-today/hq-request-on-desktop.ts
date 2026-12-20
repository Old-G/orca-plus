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

/** Custom build (hq-reports): the owner's decisions on a report, for an HQ chat in the window. */
export function runHqReportDecisionsOnDesktop(path: string, text: string): Run {
  return sender?.('hqProjects:runReportDecisions', { path, text }) ? { ok: true } : NO_WINDOW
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
