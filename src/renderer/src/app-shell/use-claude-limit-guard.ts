import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { toast } from 'sonner'
import {
  claudeLimitStopIsAuth,
  claudeLimitStopOnBaseSignIn,
  claudeLimitsAccountId,
  claudeLimitSwitchSuggestionKey,
  describeClaudeAccount,
  shouldAutoSwitchClaudeAccount,
  suggestClaudeAccountSwitch,
  CLAUDE_LIMIT_SWITCH_THRESHOLD_PERCENT,
  type ClaudeLimitStoppedAgent,
  type ClaudeLimitSwitchSuggestion
} from '../../../shared/claude-limit-guard'
import {
  claudeAccountsNotForAutoSwitch,
  nextClaudeSignInSwitch,
  withoutRejectedSignIns,
  type ClaudeRejectedSignIn
} from '../../../shared/claude-rejected-sign-in'
import type { InactiveAccountUsage } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { RuntimeClientTarget } from '../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { translate } from '@/i18n/i18n'
import { PULSE_BELL_ACTION, PULSE_BELL_KIND, type PulseBellInput } from '../../../shared/pulse-bell'
import { recordClaudeUsageSample } from '@/lib/claude-usage-pace-store'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { selectClaudeProviderAccount } from '@/runtime/provider-accounts/observations/runtime-provider-account-selection'
import { defaultScopeHost } from '@/runtime/hosts/selection/default-creation-host'
import { useAppStore } from '@/store'

const TOAST_ID = 'claude-limit-switch'
const INACTIVE_REFRESH_MS = 3 * 60_000
const AUTO_SWITCH_SETTLE_MS = 60_000

function accountLabel(settings: GlobalSettings | null, accountId: string | null): string {
  if (accountId === null) {
    return translate('auto.components.status.bar.StatusBar.c676918adc', 'System default')
  }
  const accounts = settings?.claudeManagedAccounts ?? []
  const account = accounts.find((entry) => entry.id === accountId)
  return account ? describeClaudeAccount(accounts, account) : accountId
}

function formatTime(at: number | null): string {
  return at === null
    ? '—'
    : new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
}

async function switchAccount(suggestion: ClaudeLimitSwitchSuggestion): Promise<void> {
  await switchClaudeAccountTo(suggestion.toAccountId)
}

async function autoSwitchAccount(
  settings: GlobalSettings | null,
  suggestion: ClaudeLimitSwitchSuggestion,
  stopped: number
): Promise<void> {
  await switchAccount(suggestion)
  toast.success(
    translate('auto.claudeLimit.auto.title', 'Claude switched to {{account}}', {
      account: accountLabel(settings, suggestion.toAccountId)
    }),
    {
      description: translate(
        'auto.claudeLimit.auto.body',
        '{{account}} hit its limit. Agents stopped on it: {{count}} — they continue now.',
        { account: accountLabel(settings, suggestion.fromAccountId), count: stopped }
      )
    }
  )
}

/** Custom build (pulse-bell): the bell's "Switch account" runs the same switch as the card.
 *  Resolves with why it did not switch, or null. */
export async function switchClaudeAccountTo(
  accountId: string,
  host?: RuntimeClientTarget
): Promise<string | null>
export async function switchClaudeAccountTo(
  accountId: string | null,
  host: RuntimeClientTarget
): Promise<string | null>
export async function switchClaudeAccountTo(
  accountId: string | null,
  host?: RuntimeClientTarget
): Promise<string | null> {
  const { settings, fetchSettings, recordFeatureInteraction } = useAppStore.getState()
  try {
    await selectClaudeProviderAccount(host ?? defaultScopeHost(settings), {
      accountId,
      runtime: 'host',
      wslDistro: null
    })
    recordFeatureInteraction('claude-account-switching')
    await fetchSettings()
    return null
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error)
    toast.error(translate('auto.claudeLimit.switchFailed', 'Could not switch the Claude account'), {
      description: why
    })
    return why
  }
}

// Custom build (pulse-bell): the bell mirrors the card; closing the card closes the item.
function syncLimitBell(items: PulseBellInput[]): void {
  if (isWebClientLocation()) {
    return
  }
  void window.api.pulseBell
    .syncKind(PULSE_BELL_KIND.claudeLimit, items)
    .catch((error: unknown) => console.warn('[pulse-bell] limit sync failed:', error))
}

async function leaveRejectedSignIn(
  settings: GlobalSettings | null,
  from: string | null,
  to: string | null,
  stopped: number
): Promise<void> {
  // Why local: the stops and the usage readings are this machine's, whatever the default host is.
  if ((await switchClaudeAccountTo(to, { kind: 'local' })) !== null) {
    return
  }
  toast.success(
    translate('auto.claudeLimit.auto.title', 'Claude switched to {{account}}', {
      account: accountLabel(settings, to)
    }),
    {
      description: translate(
        'auto.claudeLimit.auto.signInBody',
        'Claude rejected the sign-in of {{account}}. Agents stopped on it: {{count}}. The bell shows any that did not continue.',
        { account: accountLabel(settings, from), count: stopped }
      )
    }
  )
}

/** Agents stopped on a rejected sign-in: the work goes to an account whose sign-in still works. */
function useClaudeSignInSwitch(input: {
  settings: GlobalSettings | null
  activeAccountId: string | null
  inactive: readonly InactiveAccountUsage[]
  rejected: readonly ClaudeRejectedSignIn[]
  stoppedOnSignIn: number
  othersReadAt: number | null
  lastAutoSwitchAt: RefObject<number | null>
}): void {
  const { settings, activeAccountId, inactive, rejected, stoppedOnSignIn } = input
  const { othersReadAt, lastAutoSwitchAt } = input
  useEffect(() => {
    const now = Date.now()
    const next = nextClaudeSignInSwitch({
      activeAccountId,
      inactive,
      rejected,
      excluded: claudeAccountsNotForAutoSwitch(settings ?? {}),
      stoppedOnSignIn,
      othersReadAt,
      lastAutoSwitchAt: lastAutoSwitchAt.current,
      now
    })
    if (next) {
      lastAutoSwitchAt.current = now
      void leaveRejectedSignIn(settings, activeAccountId, next.toAccountId, stoppedOnSignIn)
    }
  }, [
    settings,
    activeAccountId,
    inactive,
    rejected,
    stoppedOnSignIn,
    othersReadAt,
    lastAutoSwitchAt
  ])
}

/**
 * Custom build (claude-limit-guard): when the active Claude account nears its limit (or agents
 * already stopped on it), offers the account with the most room. Main nudges the stopped agents
 * once the switch lands, however it was made.
 */
export function useClaudeLimitGuard(): void {
  const claude = useAppStore((s) => s.rateLimits.claude)
  const inactive = useAppStore((s) => s.rateLimits.inactiveClaudeAccounts)
  const settings = useAppStore((s) => s.settings)
  const fetchInactiveClaudeAccountUsage = useAppStore((s) => s.fetchInactiveClaudeAccountUsage)
  const activeAccountId =
    settings?.activeClaudeManagedAccountIdsByRuntime?.host ??
    settings?.activeClaudeManagedAccountId ??
    null
  const [stops, setStops] = useState<ClaudeLimitStoppedAgent[]>([])
  const [rejected, setRejected] = useState<ClaudeRejectedSignIn[]>([])
  const [othersReadAt, setOthersReadAt] = useState<number | null>(null)
  const dismissedKeys = useRef(new Set<string>())
  const shownKey = useRef<string | null>(null)
  const lastAutoSwitchAt = useRef<number | null>(null)
  const enabled = !isWebClientLocation() && (settings?.claudeManagedAccounts.length ?? 0) > 0

  useEffect(() => {
    if (isWebClientLocation()) {
      return
    }
    const off = window.api.claudeLimitGuard.onStopsChanged(setStops)
    const offRejected = window.api.claudeLimitGuard.onRejectedSignInsChanged(setRejected)
    void window.api.claudeLimitGuard.list().then(setStops)
    void window.api.claudeLimitGuard.rejectedSignIns().then(setRejected)
    return () => {
      off()
      offRejected()
    }
  }, [])

  // Why: right after a switch the reading can still belong to the previous account.
  const activeLimits = claude && claudeLimitsAccountId(claude) === activeAccountId ? claude : null

  useEffect(() => {
    if (activeLimits) {
      recordClaudeUsageSample(activeAccountId, activeLimits)
    }
  }, [activeLimits, activeAccountId])

  // Why: a chat on another subscription gets its own continue item; switching here would not help it.
  const baseStopsOnActive = stops.filter(
    (stop) => stop.accountId === activeAccountId && claudeLimitStopOnBaseSignIn(stop)
  )
  // Why: a rejected sign-in also switches by itself, by its own rule; its card is main's bell item.
  const stoppedOnSignIn = enabled ? baseStopsOnActive.filter(claudeLimitStopIsAuth).length : 0
  const stopsOnActive = baseStopsOnActive.filter((stop) => !claudeLimitStopIsAuth(stop))
  const stoppedOnActive = stopsOnActive.length
  const lastStopAt = stopsOnActive.reduce((latest, stop) => Math.max(latest, stop.stoppedAt), 0)
  const hot =
    enabled &&
    (stoppedOnActive + stoppedOnSignIn > 0 ||
      [activeLimits?.session, activeLimits?.weekly].some(
        (window) => (window?.usedPercent ?? 0) >= CLAUDE_LIMIT_SWITCH_THRESHOLD_PERCENT
      ))

  // Why the start: a read begun before a rejection says nothing about the others since.
  const readOthers = useCallback(async () => {
    const startedAt = Date.now()
    await fetchInactiveClaudeAccountUsage()
    setOthersReadAt(startedAt)
  }, [fetchInactiveClaudeAccountUsage])

  useEffect(() => {
    if (!hot) {
      return
    }
    void readOthers()
    const timer = window.setInterval(() => void readOthers(), INACTIVE_REFRESH_MS)
    return () => window.clearInterval(timer)
  }, [hot, readOthers])

  const suggestion = useMemo(
    () =>
      hot && (activeLimits || stoppedOnActive > 0)
        ? suggestClaudeAccountSwitch({
            activeAccountId,
            active: activeLimits,
            inactive: withoutRejectedSignIns(inactive, rejected),
            // Why: judge the other accounts' freshness against the active reading's own clock.
            now: activeLimits?.updatedAt ?? lastStopAt,
            limitStopObserved: stoppedOnActive > 0
          })
        : null,
    [hot, activeLimits, activeAccountId, inactive, rejected, stoppedOnActive, lastStopAt]
  )

  useEffect(() => {
    // Custom build (claude-limit-guard): agents already stopped and the other account has room — no
    // reason to wait for a click. Main nudges the stopped agents once the switch lands.
    const now = Date.now()
    if (
      suggestion &&
      shouldAutoSwitchClaudeAccount({
        suggestion,
        stoppedOnLimit: stoppedOnActive,
        lastAutoSwitchAt: lastAutoSwitchAt.current,
        now
      })
    ) {
      lastAutoSwitchAt.current = now
      syncLimitBell([])
      toast.dismiss(TOAST_ID)
      shownKey.current = null
      void autoSwitchAccount(settings, suggestion, stoppedOnActive)
      return
    }
    const key = suggestion ? claudeLimitSwitchSuggestionKey(suggestion) : null
    // Why: until the switch lands, the old account's suggestion is still computed.
    const switching = now - (lastAutoSwitchAt.current ?? 0) < AUTO_SWITCH_SETTLE_MS
    if (!suggestion || !key || switching || dismissedKeys.current.has(key)) {
      syncLimitBell([])
      if (shownKey.current) {
        toast.dismiss(TOAST_ID)
        shownKey.current = null
      }
      return
    }
    shownKey.current = key
    const windowLabel =
      suggestion.window === 'session'
        ? translate('auto.claudeLimit.window.session', '5-hour limit')
        : translate('auto.claudeLimit.window.weekly', 'weekly limit')
    const description = [
      suggestion.targetFreePercent === null
        ? translate(
            'auto.claudeLimit.card.targetUnknown',
            "{{account}}'s usage could not be read; it may still have room.",
            { account: accountLabel(settings, suggestion.toAccountId) }
          )
        : translate('auto.claudeLimit.card.target', '{{account}} has {{free}}% free.', {
            account: accountLabel(settings, suggestion.toAccountId),
            free: suggestion.targetFreePercent
          }),
      stoppedOnActive > 0
        ? translate(
            'auto.claudeLimit.card.stopped',
            'Agents stopped on the limit: {{count}} — they continue after the switch.',
            { count: stoppedOnActive }
          )
        : translate(
            'auto.claudeLimit.card.running',
            'Running agents pick up the new account on their own.'
          )
    ].join(' ')
    const title = translate(
      'auto.claudeLimit.card.title',
      '{{account}}: {{percent}}% of the {{window}}, resets at {{time}}',
      {
        account: accountLabel(settings, suggestion.fromAccountId),
        percent: suggestion.usedPercent,
        window: windowLabel,
        time: formatTime(suggestion.resetsAt)
      }
    )
    syncLimitBell([
      {
        kind: PULSE_BELL_KIND.claudeLimit,
        title,
        body: description,
        urgency: stoppedOnActive > 0 ? 'urgent' : 'normal',
        refKind: 'claude-account',
        refId: suggestion.toAccountId,
        actions: [
          {
            id: PULSE_BELL_ACTION.switchAccount,
            label: translate('auto.claudeLimit.card.switch', 'Switch account')
          },
          {
            id: PULSE_BELL_ACTION.dismiss,
            label: translate('auto.claudeLimit.card.dismiss', 'Not now')
          }
        ],
        dedupeKey: `claude-limit:${key}`
      }
    ])
    toast.warning(title, {
      id: TOAST_ID,
      description,
      duration: Number.POSITIVE_INFINITY,
      action: {
        label: translate('auto.claudeLimit.card.switch', 'Switch account'),
        onClick: () => {
          shownKey.current = null
          void switchAccount(suggestion)
        }
      },
      cancel: {
        label: translate('auto.claudeLimit.card.dismiss', 'Not now'),
        onClick: () => {
          dismissedKeys.current.add(key)
          shownKey.current = null
        }
      }
    })
  }, [suggestion, settings, stoppedOnActive])

  // Why after the limit's effect: the two share one cooldown, and a limit switch goes first.
  useClaudeSignInSwitch({
    settings,
    activeAccountId,
    inactive,
    rejected,
    stoppedOnSignIn,
    othersReadAt,
    lastAutoSwitchAt
  })
}
