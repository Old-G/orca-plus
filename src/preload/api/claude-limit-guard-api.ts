import type { ClaudeLimitStoppedAgent } from '../../shared/claude-limit-guard'
import type { ClaudeRejectedSignIn } from '../../shared/claude-rejected-sign-in'
import type { ClaudeSwitchTargetFacts } from '../../shared/claude-automatic-switch'
import type { ClaudeBackgroundPause } from '../../shared/claude-background-pause'

export type ClaudeLimitGuardApi = {
  list: () => Promise<ClaudeLimitStoppedAgent[]>
  onStopsChanged: (callback: (stops: ClaudeLimitStoppedAgent[]) => void) => () => void
  /** Accounts whose sign-in the API rejected and nobody fixed yet. */
  rejectedSignIns: () => Promise<ClaudeRejectedSignIn[]>
  onRejectedSignInsChanged: (callback: (rejected: ClaudeRejectedSignIn[]) => void) => () => void
  /** What an automatic switch must know of each account; one that could not be read is absent. */
  switchTargets: () => Promise<Record<string, ClaudeSwitchTargetFacts>>
  /** Nudges the agents stopped on a rejected sign-in, after re-applying the selected account;
   *  `waiting`: still stopped, e.g. over unsent text. */
  continueAuthStops: () => Promise<{ resumed: number; waiting: number }>
  /** Custom build (claude-subscriptions): the same chat continues on another subscription. */
  continueOnSubscription: (args: {
    sessionId: string
    subscriptionId: string
  }) => Promise<{ ok: true } | { ok: false; reason: string }>
  /** Custom build (claude-background-pause): background work held off at 95% of the weekly limit. */
  backgroundPause: () => Promise<ClaudeBackgroundPause | null>
  /** true: background runs despite the current pause (the badge stays, struck through); false: pause again. */
  setBackgroundPauseOverride: (on: boolean) => Promise<ClaudeBackgroundPause | null>
  onBackgroundPauseChanged: (callback: (pause: ClaudeBackgroundPause | null) => void) => () => void
}
