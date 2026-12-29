// Custom build (sign-in-catch-up): what the scheduler may know about the Claude sign-in. The host that
// has the accounts (desktop, headless orcad) provides it; without it nothing is recorded or caught up.
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { claudeLimitsAccountId } from '../../../shared/claude-limit-guard'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { normalizeClaudeRuntimeSelection } from '../../claude-accounts/selection/runtime-selection'

export type ClaudeSignInFacts = {
  /** Null is the system default account. */
  activeAccountId: () => string | null
  lastAuthenticatedAt: (accountId: string) => number | null
  /** When the active account last answered a usage reading; null when the last one failed or is another's. */
  activeAccountReadAt: () => number | null
  /** Panes the limit guard holds and will continue by itself after a switch. */
  heldPaneKeys: () => readonly string[]
}

let provided: ClaudeSignInFacts | null = null

export function provideClaudeSignInFacts(facts: ClaudeSignInFacts | null): void {
  provided = facts
}

export function claudeSignInFacts(): ClaudeSignInFacts | null {
  return provided
}

export function claudeSignInFactsOf(deps: {
  settings: () => Pick<
    GlobalSettings,
    | 'claudeManagedAccounts'
    | 'activeClaudeManagedAccountId'
    | 'activeClaudeManagedAccountIdsByRuntime'
  >
  reading: () => ProviderRateLimits | null
  heldPaneKeys: () => readonly string[]
}): ClaudeSignInFacts {
  const activeAccountId = (): string | null => normalizeClaudeRuntimeSelection(deps.settings()).host
  return {
    activeAccountId,
    lastAuthenticatedAt: (accountId) =>
      deps.settings().claudeManagedAccounts.find((account) => account.id === accountId)
        ?.lastAuthenticatedAt ?? null,
    activeAccountReadAt: () => {
      const reading = deps.reading()
      return reading?.status === 'ok' && claudeLimitsAccountId(reading) === activeAccountId()
        ? reading.updatedAt
        : null
    },
    heldPaneKeys: deps.heldPaneKeys
  }
}
