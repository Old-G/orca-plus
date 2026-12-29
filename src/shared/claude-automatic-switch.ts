// Custom build (claude-limit-guard): the one question every Claude switch nobody asked for must pass.
import {
  switchDestinationBlock,
  type SwitchDestinationAccount
} from './agent-accounts/switch-destination'
import {
  automaticAccountSwitchAfter,
  type AutomaticAccountSwitchSettings
} from './settings/host-owned-settings'
import { readPausedAccountIds, type PausedAccounts } from './settings/paused-accounts'

export type ClaudeSwitchTargetFacts = {
  /** Its sign-in is the system default's, whose refusal is known under another name. */
  runsOnSystemDefault: boolean
  /** Its launches would bill an API key or another endpoint, or that could not be told. */
  billsApiKey: boolean
}

export type ClaudeAutomaticSwitchSettings = Pick<
  AutomaticAccountSwitchSettings,
  'automaticAccountSwitching'
> & { pausedAccounts?: PausedAccounts }

export const CLAUDE_AUTOMATIC_SWITCH_BLOCK_MESSAGES = {
  off: 'Automatic account switching is turned off.',
  'other-runtime': 'Automatic switching never moves to an account that runs in WSL.',
  paused: 'That Claude account is paused from automatic switching.',
  rejected: 'Claude rejected the sign-in of that account.',
  unknown: 'Orca could not check how that Claude account pays.',
  'system-default': 'Automatic switching never moves to the system default sign-in.',
  billed: 'Automatic switching never moves to an account that would bill an API key.'
} as const

/** Why a switch without the owner may not land on this Claude account; undefined when it may. */
export function claudeAutomaticSwitchBlock(
  account: SwitchDestinationAccount,
  settings: ClaudeAutomaticSwitchSettings,
  /** Usage ids of the accounts whose sign-in Claude refused. */
  rejected: ReadonlySet<string>,
  facts: ClaudeSwitchTargetFacts | undefined
): keyof typeof CLAUDE_AUTOMATIC_SWITCH_BLOCK_MESSAGES | undefined {
  if (automaticAccountSwitchAfter(settings) === Infinity) {
    return 'off'
  }
  const block = switchDestinationBlock(account, readPausedAccountIds(settings, 'claude'), rejected)
  if (block) {
    return block
  }
  if (!facts) {
    return 'unknown'
  }
  if (facts.runsOnSystemDefault) {
    return 'system-default'
  }
  return facts.billsApiKey ? 'billed' : undefined
}
