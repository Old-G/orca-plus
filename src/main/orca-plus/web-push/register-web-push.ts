// Custom build (web-push): turns new bell items into pushes for paired phones.
import { powerMonitor } from 'electron'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  isOrcaPlusQuietHour,
  orcaPlusQuietHours,
  type OrcaPlusQuietHours
} from '../../../shared/orca-plus-quiet-hours'
import type { PulseInboxItem } from '../../../shared/pulse-types'
import { isQuietBellItem } from '../../../shared/notifications/owner-attention-rule'
import { readDesktopAwayState } from '../../notifications/desktop-away-state'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { mainProcessState } from '../../startup/main-process-state'
import { onPulseChanged } from '../pulse/pulse-change-events'
import { WebPushService, setWebPushService } from './web-push-service'
import { WebPushStore, webPushFilePath } from './web-push-store'

// Why: startup re-raises every waiting agent the last run already announced.
const STARTUP_QUIET_MS = 2 * 60_000
const DRAIN_DEBOUNCE_MS = 300

function isInboxItem(payload: unknown): payload is PulseInboxItem {
  return (
    !!payload &&
    typeof payload === 'object' &&
    'id' in payload &&
    typeof payload.id === 'string' &&
    'title' in payload &&
    typeof payload.title === 'string'
  )
}

export function registerWebPush(
  runtime: OrcaRuntimeService,
  /** Custom build (quiet-hours): the owner's settings, read on every push. */
  readSettings: () => {
    orcaPlusQuietHours?: OrcaPlusQuietHours | null
    notifications?: { ownerNames?: string[] }
  } = () => ({})
): void {
  const service = new WebPushService({
    store: new WebPushStore(webPushFilePath(getAppEnvironment().getPath('userData'))),
    isDevicePaired: (deviceId) => {
      const registry = mainProcessState.core.runtimeRpc?.getDeviceRegistry()
      return registry ? Boolean(registry.getDevice(deviceId)) : null
    },
    // Unknown presence counts as away, like the native phone app's pushes.
    isOwnerAtMac: () => readDesktopAwayState(powerMonitor) === false,
    isQuietHour: () => isOrcaPlusQuietHour(orcaPlusQuietHours(readSettings()), new Date()),
    openBellCount: () => runtime.pulseListInbox(false).length,
    now: Date.now
  })
  setWebPushService(service)

  // Custom build (quiet-notifications, Codex 22.12): reports and finished turns that need nobody stay in the bell.
  const isQuiet = (item: PulseInboxItem): boolean =>
    isQuietBellItem(item, {
      ownerNames: readSettings().notifications?.ownerNames ?? [],
      isAgentOpenedChat: (sessionId) => {
        try {
          return runtime.pulseChats().isAgentOpened(sessionId) === true
        } catch {
          return false
        }
      }
    })
  const startedAt = Date.now()
  let seq: number | null = null
  const drain = (): void => {
    try {
      if (seq === null) {
        seq = runtime.pulseEvents(Number.MAX_SAFE_INTEGER, 1).latestSeq
        return
      }
      const quiet = Date.now() - startedAt < STARTUP_QUIET_MS
      for (;;) {
        const page = runtime.pulseEvents(seq)
        for (const event of page.events) {
          seq = event.seq
          if (
            !quiet &&
            event.kind === 'inbox.added' &&
            isInboxItem(event.payload) &&
            !isQuiet(event.payload)
          ) {
            void service.notifyBellItem(event.payload)
          }
        }
        if (page.events.length === 0 || seq >= page.latestSeq) {
          break
        }
      }
    } catch (error) {
      console.warn('[web-push] reading bell events failed:', error)
    }
  }
  drain()
  let timer: ReturnType<typeof setTimeout> | null = null
  onPulseChanged(() => {
    if (timer) {
      return
    }
    timer = setTimeout(() => {
      timer = null
      drain()
    }, DRAIN_DEBOUNCE_MS)
  })
}
