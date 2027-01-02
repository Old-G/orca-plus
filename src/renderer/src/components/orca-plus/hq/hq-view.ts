// Custom build (hq): opening and closing Orca+'s HQ screen, a main-area view like Skills or Tasks,
// optionally on a given tab.
import { useSyncExternalStore } from 'react'
import type { AppState } from '@/store/types'
import type { RouterTarget } from '../hq-plus/hq-router-visit'
import { hqRouterModeOf } from '../../../../../shared/hq-router-mode'
import type { TopLevelView } from '../../../../../shared/ui-chrome/ui-chrome-types'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { leaveSettingsThen } from '@/components/settings/page/settings-leave-guard'
import { useAppStore } from '@/store'
import { requestHqCard, type HqCardTarget } from './hq-card-request'
import { hqPlusLayout, revealBoard, setHqPlusLayout } from '../hq-plus/hq-plus-layout'

// Why: below this width the sidebar would leave HQ a sliver; on a phone it gives way to HQ.
const NARROW_WEB_QUERY = '(max-width: 767px)'

let viewBeforePlus: TopLevelView | null = null
let requestedTab: string | null = null
const tabListeners = new Set<(tab: string) => void>()

/** What a request shows in the Board's own blocks; «approve» is a held message or a decision. */
const BOARD_REQUEST: Partial<Record<string, Parameters<typeof revealBoard>[0]>> = {
  today: ['approve', 'asks', 'feed'],
  approve: ['approve']
}

export function isHqBoardRequest(tab: string | null): boolean {
  return tab !== null && BOARD_REQUEST[tab] !== undefined
}

type Visit = { target: RouterTarget; scope: string; stale?: true } | 'expired' | null
let visit: Visit = null
let release: (() => void) | undefined
const listeners = new Set<() => void>()
export const currentRouterVisit = () => visit
function setVisit(next: Visit) {
  if (next === visit) {
    return
  }
  visit = next
  if (!next) {
    release?.()
    release = undefined
  }
  listeners.forEach((listener) => listener())
}

export function expireRouterVisit(expected: NonNullable<Visit>) {
  if (visit === expected) {
    setVisit('expired')
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
export function useRouterVisit() {
  return useSyncExternalStore(subscribe, currentRouterVisit)
}

export function routerScope({
  settings,
  activeOrcaProfileId
}: Pick<AppState, 'settings' | 'activeOrcaProfileId'>) {
  if (!settings || settings.activeRuntimeEnvironmentId || isWebClientLocation()) {
    return null
  }
  return JSON.stringify([activeOrcaProfileId, settings.hqPath])
}

export function openSelectedRoute(target: RouterTarget, scope: string | null) {
  const state = useAppStore.getState()
  if (
    state.activeView !== 'og' ||
    !scope ||
    routerScope(state) !== scope ||
    (state.settings?.hqActiveSpace ?? null) !== target.room
  ) {
    return false
  }
  requestHqCard(null)
  requestedTab = null
  setVisit({ target, scope })
  const membership = (s: AppState) =>
    JSON.stringify([
      s.settings?.hqActiveSpace,
      s.settings && hqRouterModeOf(s.settings),
      s.repos?.map((r) => [r.id, r.executionHostId, r.connectionId, r.projectGroupId]),
      s.projectGroups?.map((g) => [g.id, g.parentGroupId])
    ])
  const original = membership(state)
  release = useAppStore.subscribeKeys(
    ['activeView', 'activeOrcaProfileId', 'settings', 'repos', 'projectGroups'],
    () => {
      const current = useAppStore.getState()
      if (current.activeView !== 'hq') {
        setVisit(null)
      } else if (routerScope(current) !== scope) {
        setVisit('expired')
      } else if (visit && visit !== 'expired' && !visit.stale && membership(current) !== original) {
        setVisit({ ...visit, stale: true })
      }
    }
  )
  enterPlus('hq')
  return true
}

/** Opens HQ; with `tab`, on that tab — the open screen switches, a new one starts there; with
 *  `target`, in the room that card or note is in. */
export function openHqScreen(tab?: string, target?: HqCardTarget): void {
  setVisit(null)
  requestHqCard(target ?? null)
  const blocks = BOARD_REQUEST[tab ?? '']
  if (blocks) {
    revealBoard(blocks)
  } else if (tab && tab !== 'chats' && hqPlusLayout() === 'headquarters') {
    // Why here: Headquarters has a place for chats only, and may not be mounted to say so.
    setHqPlusLayout('board')
  }
  if (tab) {
    requestedTab = tab
    for (const listener of tabListeners) {
      listener(tab)
    }
  }
  enterPlus('hq')
}

export function showPlus(view: 'hq' | 'og'): Promise<void> {
  return leaveSettingsThen(
    () => useAppStore.getState().activeView === 'settings',
    () => (view === 'hq' ? openHqScreen() : enterPlus(view))
  )
}

function enterPlus(view: 'hq' | 'og'): void {
  const { activeView, setActiveView, setSidebarOpen } = useAppStore.getState()
  if (isWebClientLocation() && window.matchMedia?.(NARROW_WEB_QUERY).matches) {
    setSidebarOpen(false)
  }
  if (activeView !== 'hq' && activeView !== 'og') {
    viewBeforePlus = activeView
  }
  if (activeView !== view) {
    setActiveView(view)
  }
}

/** The tab a caller asked HQ to open on, once; null when nobody asked. */
export function takeRequestedHqTab(): string | null {
  const tab = requestedTab
  requestedTab = null
  return tab
}

export function onHqTabRequested(listener: (tab: string) => void): () => void {
  tabListeners.add(listener)
  return () => {
    tabListeners.delete(listener)
  }
}

/** Back to where HQ was opened from; the workbench after a restart restored HQ itself. */
export function closeHqScreen(): void {
  leavePlus('hq')
}

export function leavePlus(view: 'hq' | 'og'): void {
  const { activeView, setActiveView } = useAppStore.getState()
  if (activeView !== view) {
    return
  }
  setActiveView(viewBeforePlus ?? 'terminal')
  viewBeforePlus = null
}
