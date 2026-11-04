import { RefreshCw, Trash2 } from 'lucide-react'
import type { ClaudeRateLimitAccountsState } from '../../../../../../shared/agent-accounts/managed-account-types'
import { getManagedAccountPrimaryLabel } from '../../../../../../shared/agent-accounts/managed-account-display-names'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { selectClaudeProviderAccount } from '@/runtime/provider-accounts/observations/runtime-provider-account-selection'
import { signInClaudeAccountOnHost } from '@/runtime/provider-accounts/sign-in/runtime-host-account-sign-in-client'
import { ButtonGroup } from '../../../ui/button-group'
import {
  getProviderAccountRuntime,
  providerAccountIsActiveInView
} from '../../../provider-accounts/provider-account-visibility'
import {
  formatAccountTimestamp,
  getClaudeAccountRuntimeLabel,
  joinAccountDetails
} from '../scope/accounts-pane-runtime'
import type { AccountsPaneSectionModel } from '../accounts-pane-types'
import {
  canOfferClaudeSignInLink,
  ClaudeSignInLinkMenu,
  withCopiedClaudeLink
} from './claude-sign-in-link-menu'
import { AccountRenameButton, renameTargetFor } from '../account-rename-button'
import { AccountCard, AccountCardTag } from '../account-card'
import { AccountRowActionButton } from '../provider-account-list'
import { getObservedAccountPlan } from '@/lib/provider-accounts/observed-account-plans'
import { getClaudeAccountOrganizationLabel } from '@/lib/provider-accounts/claude-account-label'
import { Badge } from '../../../ui/badge'
import { claudeAccountKind } from './claude-account-kind'

export function renderClaudeAccountRow(
  account: ClaudeRateLimitAccountsState['accounts'][number],
  model: AccountsPaneSectionModel,
  t: Translate = translate,
  intlLocale?: string,
  orderHandle?: React.ReactNode
): React.JSX.Element {
  const {
    accountOwner,
    accountRuntime,
    accountRuntimeUnavailable,
    accountVisibilityOptions,
    claudeAccountUsage,
    claudeAccounts,
    claudeAction,
    isRemoteAccountScope,
    renamingAccountKeys,
    runClaudeAccountAction,
    setRemoveClaudeTarget,
    setRenameTarget
  } = model
  const isActive = providerAccountIsActiveInView(
    account,
    claudeAccounts,
    accountRuntime,
    accountVisibilityOptions
  )
  const isReauthing = claudeAction === `reauth:${account.id}`
  const isBusy = claudeAction !== 'idle' || accountRuntimeUnavailable
  const accountRuntimeView = getProviderAccountRuntime(account)
  // Custom build (claude-account-kind): an unnamed row reads «Personal» or the team's name with a
  // Personal/Team badge and the email below; a name the user gave still leads.
  const accountKind = claudeAccountKind(account)
  const accountLabel = account.displayName
    ? getManagedAccountPrimaryLabel(account)
    : accountKind.title
  const plan = getObservedAccountPlan(claudeAccountUsage, account.id, accountRuntimeView)
  // A named row keeps its sign-in email visible, most of all when it needs signing in.
  const namedEmail = account.displayName ? account.email : null
  const organization = getClaudeAccountOrganizationLabel(account, t)
  const reauthenticate = (copyLink: boolean): Promise<void> =>
    runClaudeAccountAction(
      `reauth:${account.id}`,
      () =>
        // A server's login runs there; its prompt in this section relays the link and code.
        accountOwner.kind === 'environment'
          ? signInClaudeAccountOnHost(accountOwner, account.id)
          : withCopiedClaudeLink(
              copyLink,
              window.api.claudeAccounts.reauthenticate({
                accountId: account.id,
                copyLink
              })
            ),
      accountRuntimeView
    )

  // Custom build (claude-account-kind): the title and badge already say which organization, so
  // the email goes below instead.
  const detailEmail = accountKind.kind ? account.email : namedEmail
  const detailOrganization = accountKind.kind ? null : organization
  const subtitle = joinAccountDetails(
    account.needsSignIn
      ? [
          detailEmail,
          detailOrganization,
          t('accounts.claude.signInRequired', 'Sign in again to use this account')
        ]
      : [detailOrganization, plan, detailEmail]
  )
  const lastSignedInTitle = account.lastAuthenticatedAt
    ? t('accounts.lastSignedInTooltip', 'Last signed in: {{value0}}', {
        value0: formatAccountTimestamp(account.lastAuthenticatedAt, intlLocale)
      })
    : undefined

  return (
    <AccountCard
      key={account.id}
      title={accountLabel}
      orderHandle={orderHandle}
      tags={
        <>
          {accountKind.kind ? (
            <Badge
              variant={accountKind.kind === 'team' ? 'default' : 'secondary'}
              className="h-4 shrink-0 rounded px-1.5 text-3xs font-medium leading-none"
            >
              {accountKind.kind === 'team' ? 'Team' : 'Personal'}
            </Badge>
          ) : null}
          <AccountCardTag tone="runtime">
            {getClaudeAccountRuntimeLabel(account, accountRuntime.label)}
          </AccountCardTag>
        </>
      }
      active={isActive}
      detail={
        subtitle ? (
          <span className="truncate" title={subtitle}>
            {subtitle}
          </span>
        ) : undefined
      }
      tooltip={lastSignedInTitle}
      onSelect={() => {
        void runClaudeAccountAction(
          `select:${account.id}`,
          () =>
            selectClaudeProviderAccount(accountOwner, {
              accountId: account.id,
              ...accountRuntimeView
            }),
          accountRuntimeView
        )
      }}
      selectDisabled={isBusy || account.needsSignIn}
      actions={
        <>
          <AccountRenameButton
            t={t}
            disabled={claudeAction === `remove:${account.id}`}
            pending={renamingAccountKeys.has(`claude:${account.id}`)}
            onRename={() => setRenameTarget(renameTargetFor('claude', account, accountRuntimeView))}
          />
          {canOfferClaudeSignInLink(accountRuntimeView.runtime) ? (
            <ButtonGroup>
              <AccountRowActionButton
                icon={<RefreshCw className="size-3.5" />}
                label={t('accounts.claude.signInAgain', 'Sign in again')}
                onClick={(event) => {
                  event.stopPropagation()
                  void reauthenticate(false)
                }}
                disabled={isBusy}
                pending={isReauthing}
              />
              <ClaudeSignInLinkMenu
                variant="ghost-muted"
                disabled={isRemoteAccountScope || isBusy}
                onCopyLink={() => void reauthenticate(true)}
                className="h-[26px] w-4"
              />
            </ButtonGroup>
          ) : (
            <AccountRowActionButton
              icon={<RefreshCw className="size-3.5" />}
              label={t('accounts.claude.signInAgain', 'Sign in again')}
              onClick={(event) => {
                event.stopPropagation()
                void reauthenticate(false)
              }}
              disabled={isBusy}
              pending={isReauthing}
            />
          )}
          <AccountRowActionButton
            icon={<Trash2 className="size-3.5" />}
            label={t('auto.components.settings.AccountsPane.db209ee572', 'Remove')}
            onClick={(event) => {
              event.stopPropagation()
              setRemoveClaudeTarget({
                id: account.id,
                runtime: getProviderAccountRuntime(account)
              })
            }}
            disabled={isBusy}
            destructive
          />
        </>
      }
    />
  )
}
