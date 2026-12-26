import type { ClaudeRateLimitAccountsState } from '../../../../../../shared/agent-accounts/managed-account-types'
import { getManagedAccountPrimaryLabel } from '../../../../../../shared/agent-accounts/managed-account-display-names'
import type { Translate } from '@/i18n/use-translate'
import {
  formatClaudeMismatchedLogin,
  getClaudeAccountOrganizationLabel
} from '@/lib/provider-accounts/claude-account-label'
import { getProviderAccountRuntime } from '../../../provider-accounts/provider-account-visibility'
import {
  formatLastSignedIn,
  getClaudeAccountRuntimeLabel,
  joinAccountDetails
} from '../scope/accounts-pane-runtime'
import { claudeAccountKind } from './claude-account-kind'

export function claudeAccountRowCopy({
  account,
  plan,
  scopeRuntimeLabel,
  isRemoteScope,
  t,
  intlLocale
}: {
  account: ClaudeRateLimitAccountsState['accounts'][number]
  plan: string | null
  scopeRuntimeLabel: string
  isRemoteScope: boolean
  t: Translate
  intlLocale?: string
}) {
  const isWsl = getProviderAccountRuntime(account).runtime === 'wsl'
  // Custom build (claude-account-kind): an unnamed row reads «Personal» or the team's name with a
  // Personal/Team badge and the email below; a name the user gave still leads.
  const { title, kind: accountKind } = claudeAccountKind(account)
  const name = account.displayName ? getManagedAccountPrimaryLabel(account) : title
  // A named row keeps its sign-in email visible, most of all when it needs signing in.
  const namedEmail = account.displayName ? account.email : null
  const organization = getClaudeAccountOrganizationLabel(account, t)
  const runtimeLabel = getClaudeAccountRuntimeLabel(account, scopeRuntimeLabel)
  const mismatchedLogin = account.mismatchedLogin
    ? formatClaudeMismatchedLogin(account.mismatchedLogin, t)
    : null
  const status = mismatchedLogin
    ? t(
        'accounts.claude.signedInAsOther',
        'Signed in as {{value0}} instead. Sign in again to use this account',
        { value0: mismatchedLogin }
      )
    : account.needsSignIn
      ? t('accounts.claude.signInRequired', 'Sign in again to use this account')
      : plan
  const identity = joinAccountDetails([
    'Claude',
    name,
    namedEmail,
    organization,
    isRemoteScope && isWsl ? scopeRuntimeLabel : null,
    runtimeLabel
  ])
  return {
    name,
    // Custom build (claude-account-kind): the title and badge already say which organization.
    subtitle: joinAccountDetails([
      accountKind ? account.email : namedEmail,
      accountKind ? null : organization,
      status
    ]),
    accountKind,
    identity,
    menuLabel: account.displayName || isWsl || organization ? identity : name,
    runtimeLabel,
    mismatchedLogin,
    lastSignedIn: formatLastSignedIn(account.lastAuthenticatedAt, t, intlLocale)
  }
}
