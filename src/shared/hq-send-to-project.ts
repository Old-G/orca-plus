// What «send to this project» on an incoming card came to. No runtime imports: the window, the phone and main read it.
import { hqRouterStopLine, type HqRouterStop } from './hq-router-stop'

const STOPS = {
  gone: 'This card is already handled or has changed. Open it again in Feed to send.',
  unsupported: 'This card cannot be sent to a project. Pick a chat for it.',
  'no-project': 'HQ has no page for this project.',
  remote: 'This project lives on another computer. Pick one of its chats.',
  hq: 'This is HQ itself, not a project. Pick a chat instead.',
  'other-room': 'This message belongs to another room than the project. Pick a chat instead.',
  unverified:
    'Could not check that this message may go to the project: its room or source cannot be confirmed now. Try again or pick a chat.',
  routed: 'The router has already given this message to a chat.',
  pending: 'The project lead has not confirmed the message yet.'
}

export type HqSendToProjectStop = keyof typeof STOPS | HqRouterStop

export type HqSendToProjectResult =
  /** The card is closed here once the chat has all of it: the caller closes nothing. */
  | { ok: true; sessionId: string; started: boolean; tabId?: string }
  | {
      ok: false
      reason: HqSendToProjectStop
      /** One sentence for the owner; the card stays open. */
      error: string
      /** The message may have arrived: ask again with `check`, which sends nothing. */
      canCheck?: true
      waitingFor?: string
    }

export function hqSendToProjectStop(
  reason: HqSendToProjectStop
): Extract<HqSendToProjectResult, { ok: false }> {
  const error = isOwnStop(reason) ? STOPS[reason] : hqRouterStopLine(reason)
  return { ok: false, reason, error }
}

function isOwnStop(reason: HqSendToProjectStop): reason is keyof typeof STOPS {
  return Object.hasOwn(STOPS, reason)
}
