import type { HqRouterStop } from '../../shared/hq-router-stop'
import type { HqIntake } from '../../shared/hq-slack-intake'
import type { runIntakeTurn } from './hq-intake-turn'

type Project = { repoId: string; name: string }

/** `insteadOf`: the stop that kept it from the project's lead, for the log. */
export type HqRouterStarted = {
  sessionId: string
  title: string
  project?: Project
  insteadOf?: HqRouterStop
}
/** Submitted, or under way elsewhere, and not confirmed: its receipt settles it, never a second send. */
export type HqRouterPending = {
  pending: true
  /** This start sent it; without it the wait is for someone else's send, and nothing here describes it. */
  submitted?: true
  sessionId?: string
  project?: Project
  insteadOf?: HqRouterStop
}
export type HqRouterRefused = { refused: HqRouterStop }
/** The card as its chat has it, or as it waits for the receipt. */
export type HqRouterPlaced =
  | { card: HqIntake; pending?: undefined; insteadOf?: HqRouterStop }
  | (HqRouterPending & { card: HqIntake })

/** Carries the stop's code through a throw; the message stays for callers that show it. */
export class HqRouterStopError extends Error {
  constructor(
    readonly stop: HqRouterStop,
    message: string = stop
  ) {
    super(message)
  }
}

export function hqRouterRefusal(error: unknown): HqRouterRefused {
  return { refused: error instanceof HqRouterStopError ? error.stop : 'error' }
}

/** A turn that was not accepted. `launched`: its chat was opened for it, so it is not tried again. */
export function hqRouterUnsettled(
  result: Exclude<Awaited<ReturnType<typeof runIntakeTurn>>, { state: 'accepted' }>,
  launched: boolean,
  project?: Project
): HqRouterPending | HqRouterRefused {
  if (result.state === 'pending') {
    return {
      pending: true,
      ...(result.sessionId ? { sessionId: result.sessionId } : {}),
      ...(result.submitted ? { submitted: true, ...(project ? { project } : {}) } : {})
    }
  }
  if (result.state === 'refused' && result.stopped !== undefined) {
    return hqRouterRefusal(result.stopped)
  }
  if (result.state === 'rejected' && result.unpaired) {
    return { refused: 'phone-unpaired' }
  }
  return {
    refused: result.state === 'rejected' ? 'rejected' : launched ? 'new-chat-refused' : 'refused'
  }
}
