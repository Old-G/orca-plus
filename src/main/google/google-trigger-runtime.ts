// Google rules ride the host's automation tick beside Look around, on desktop and `orca serve` alike.
import { access } from 'node:fs/promises'
import type { AutomationService } from '../automations/automation-service'
import type { Store } from '../persistence/loading-store/store'
import type { RuntimeAutomationCommands } from '../runtime/integrations/automations/runtime-automation-commands'
import { googleTriggerStatePath } from './google-trigger-state-path'
import type { RetirableGoogleTriggerChecker } from './google-trigger-retire'
// Custom build (google-disconnect-forget)
import { GOOGLE_RUN_EVENT_KEEP_MS, isGoogleTrigger } from '../../shared/automation-google-triggers'

const TICK_MS = 60_000
// Custom build (google-disconnect-forget): how often run history drops Google words past 30 days.
const RUN_HISTORY_SWEEP_MS = 60 * 60_000
// How long a disconnected account's runs are scrubbed again each tick: a run going at the disconnect,
// or an event already on its way into a run, saves its words when it settles. Only events from before
// the disconnect: the same address connected again keeps its new runs.
const REMOVED_ACCOUNT_SCRUB_MS = 6 * 60 * 60_000

function hasEnabledGoogleRule(store: Pick<Store, 'listAutomations' | 'getBots'>): boolean {
  const bots = store.getBots()
  for (const automation of store.listAutomations()) {
    const botId = automation.bot?.botId
    if (!automation.enabled || !botId || !(automation.on ?? []).some(isGoogleTrigger)) {
      continue
    }
    if (bots.some((bot) => bot.id === botId && bot.google === true)) {
      return true
    }
  }
  return false
}

export function bindGoogleTriggersToAutomations(
  service: Pick<AutomationService, 'onTick' | 'stop'>,
  store: Pick<Store, 'listAutomations' | 'getBots' | 'forgetAutomationRunGoogleEvents'>,
  runtime: { parts: { commands: { automations: Pick<RuntimeAutomationCommands, 'runForEvent'> } } }
): void {
  let checker: RetirableGoogleTriggerChecker | null = null
  let loading: Promise<RetirableGoogleTriggerChecker> | null = null
  let stopped = false
  let reconciledIdleState = false
  const loadChecker = (): Promise<RetirableGoogleTriggerChecker> => {
    if (checker) {
      return Promise.resolve(checker)
    }
    if (!loading) {
      const pending = Promise.all([
        import('./google-trigger-retire'),
        import('./google-api-client'),
        import('./google-credential-store'),
        import('./google-trigger-state')
      ])
        .then(
          ([
            { retirableGoogleTriggerChecker },
            { googleApi },
            { listGoogleAccounts, readGoogleDefaultAccount },
            { readGoogleTriggerState, writeGoogleTriggerState }
          ]) => {
            // Custom build (google-disconnect-forget): retirable, so a disconnect drops the checker's memory.
            const instance = retirableGoogleTriggerChecker({
              automations: () => store.listAutomations(),
              bots: () => store.getBots(),
              accounts: async () =>
                (await listGoogleAccounts()).flatMap((entry) =>
                  'record' in entry && entry.record.status === 'connected'
                    ? [entry.record.email]
                    : []
                ),
              defaultAccount: readGoogleDefaultAccount,
              api: (account) => googleApi(account),
              runForEvent: (automationId, event, skip) =>
                runtime.parts.commands.automations.runForEvent(automationId, event, skip),
              readState: () => readGoogleTriggerState(),
              writeState: (state) => writeGoogleTriggerState(state),
              now: () => Date.now(),
              tickMs: TICK_MS
            })
            if (stopped) {
              instance.stop()
            }
            checker = instance
            return instance
          }
        )
        .catch((error: unknown) => {
          if (loading === pending) {
            loading = null
          }
          throw error
        })
      loading = pending
    }
    return loading
  }
  // Custom build (google-disconnect-forget): a disconnected account's meetings, timers, in-flight
  // checks and run history go at once; every account's Gmail and Calendar words leave run history
  // after 30 days.
  const removedAt = new Map<string, number>()
  // Loaded on demand: a static import would pull the forget module into the bots chunk and the integrations chunk would require it.
  let stopForgetting = () => {}
  const onAccountRemoved = (email: string) => {
    // A checker not loaded yet holds nothing in memory; the caller forgets the saved state.
    if (checker && !stopped) {
      checker.retire()
      // The fresh checker sets the other accounts' Calendar timers again now, not up to a minute later.
      void checker.tick()
    }
    const at = Date.now()
    removedAt.set(email.toLowerCase(), at)
    store.forgetAutomationRunGoogleEvents({ account: email, occurredBefore: at })
  }
  void import('./google-account-forget')
    .then(({ onGoogleAccountRemoved }) => {
      stopForgetting = stopped ? () => {} : onGoogleAccountRemoved(onAccountRemoved)
    })
    .catch((error: unknown) => console.warn('[google] could not watch for removed accounts', error))
  const scrubRemovedAccounts = () => {
    for (const [account, at] of removedAt) {
      if (Date.now() - at > REMOVED_ACCOUNT_SCRUB_MS) {
        removedAt.delete(account)
        continue
      }
      try {
        store.forgetAutomationRunGoogleEvents({ account, occurredBefore: at })
      } catch (error) {
        console.warn('[google] could not drop a disconnected account from run history', error)
      }
    }
  }
  let sweptAt = -Infinity
  const sweepRunHistory = () => {
    const now = Date.now()
    if (now - sweptAt < RUN_HISTORY_SWEEP_MS) {
      return
    }
    sweptAt = now
    try {
      store.forgetAutomationRunGoogleEvents({ before: now - GOOGLE_RUN_EVENT_KEEP_MS })
    } catch (error) {
      console.warn('[google] could not drop old Google events from run history', error)
    }
  }
  const lookAround = service.onTick
  service.onTick = () => {
    lookAround?.()
    if (stopped) {
      return
    }
    scrubRemovedAccounts()
    sweepRunHistory()
    if (checker) {
      void checker.tick()
      return
    }
    if (!hasEnabledGoogleRule(store)) {
      if (!reconciledIdleState && !loading) {
        reconciledIdleState = true
        // The eager checker pruned saved history on its first no-listener tick ("the next one
        // starts from now"); without this, a later re-enable would replay mail from the gap.
        // No saved state reads as empty, so there is nothing to prune or load the Google closure for.
        void access(googleTriggerStatePath())
          .then(() => import('./google-trigger-state'))
          .then(({ readGoogleTriggerState, writeGoogleTriggerState }) => {
            const state = readGoogleTriggerState()
            if (Object.keys(state.accounts).length > 0 || Object.keys(state.listeners).length > 0) {
              writeGoogleTriggerState({ accounts: {}, listeners: {} })
            }
          })
          .catch(() => undefined)
      }
      return
    }
    void loadChecker()
      .then((instance) => {
        if (!stopped) {
          void instance.tick()
        }
      })
      .catch(() => undefined)
  }
  const stop = service.stop.bind(service)
  service.stop = () => {
    stopped = true
    stopForgetting()
    checker?.stop()
    stop()
  }
}
