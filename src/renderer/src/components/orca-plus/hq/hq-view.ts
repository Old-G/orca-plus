// Custom build (hq): opening and closing Orca+'s HQ screen, a main-area view like Skills or Tasks,
// optionally on a given tab.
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

/** Opens HQ; with `tab`, on that tab — the open screen switches, a new one starts there; with
 *  `target`, in the room that card or note is in. */
export function openHqScreen(tab?: string, target?: HqCardTarget): void {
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
