// Custom build (claude-limit-guard): what the stopped-agents list hears and what it may do.
import type { ClaudeLimitStoppedAgent } from '../../shared/claude-limit-guard'
import type { ClaudeNetworkLink, ClaudeNetworkStopsFile } from './claude-network-stops'

export type ClaudeLimitHookEvent = {
  paneKey: string
  source?: string
  worktreeId?: string
  hookEventName?: string
  stopFailureError?: string
  toolAgentId?: string
  isReplay?: boolean
  providerSession?: { key: string; id: string }
  /** What Claude said as the turn failed. */
  payload?: { mainAgent?: { failure?: { message?: string } } }
}

/** `restarted`: on the new account, its continue prompt not confirmed; `stays`: not moved; `gone`: closed;
 *  `held`: its input holds unsent text or cannot be read. */
export type ClaudeTerminalMove = 'continued' | 'restarted' | 'stays' | 'gone' | 'held'

export type ClaudeLimitStopsDeps = {
  now: () => number
  activeAccountId: () => string | null
  /** Esc + the continue prompt; `prompt` replaces the plain one (a network nudge names itself).
   *  `inputIsFree` is asked right before the prompt; a no returns 'held' with no prompt typed. */
  resumeTerminal: (
    paneKey: string,
    prompt?: string,
    inputIsFree?: () => Promise<boolean>
  ) => Promise<boolean | 'held'>
  resumeNativeChat: (sessionId: string, prompt?: string) => Promise<boolean>
  /** The subscription a native chat runs on; null for the base sign-in. */
  nativeChatSubscription?: (sessionId: string) => string | null
  onChanged: (stops: ClaudeLimitStoppedAgent[]) => void
  /** Whether a stopped native chat's live child runs on another account than launches use now. */
  nativeChatOnOtherAccount?: (sessionId: string) => Promise<boolean>
  /** The account a native chat's live child spends (null: base sign-in); undefined when unknown. */
  nativeChatAccountId?: (sessionId: string) => string | null | undefined
  /** The account a terminal's Claude runs on (null: base sign-in); undefined when unknown. */
  terminalAccountId?: (paneKey: string) => string | null | undefined
  /** Whether the prompt holds unsent text; null when its screen cannot be read. */
  terminalHoldsDraft?: (paneKey: string) => Promise<boolean | null>
  terminalIsOpen?: (paneKey: string) => boolean
  /** The API refused, or answered, an agent known to run on this account. */
  onSignInRejected?: (accountId: string | null, at: number) => void
  onSignInAnswered?: (accountId: string | null) => void
  /** Runs `step` once the refused turn has settled. */
  scheduleLateFollow?: (step: () => Promise<void>) => void
  /** Restarts a terminal's Claude on the selected account and continues its work there. */
  moveTerminal?: (paneKey: string) => Promise<ClaudeTerminalMove>
  /** True when the stopped turn had written a handoff: that session moves on, it is not continued. */
  checkHandoff?: (stop: ClaudeLimitStoppedAgent) => Promise<boolean>
  /** Custom build (network auto-continue): the owner's switch; unset = on. */
  networkContinueEnabled?: () => boolean
  /** Calls `onNetworkTick` once after `delayMs`: when the network stop just recorded falls due. */
  scheduleNetworkTick?: (delayMs: number) => void
  /** The probe a native chat past its three nudges waits for; `scheduleProbe` calls `onNetworkProbe`. */
  networkLink?: ClaudeNetworkLink
  networkStopsFile?: ClaudeNetworkStopsFile
  log?: (message: string) => void
}
