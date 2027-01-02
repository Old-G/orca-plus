import { useAppStore } from '@/store'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => {
  const value: {
    repos: { id: string }[]
    notify: () => void
    activeOrcaProfileId: string | null
    settings: { hqActiveSpace: string | null; activeRuntimeEnvironmentId: string | null }
    activeView: string
    sidebarOpen: boolean
    web: boolean
    setActiveView: (view: string) => void
    setSidebarOpen: (open: boolean) => void
  } = {
    repos: [],
    notify: () => {},
    activeOrcaProfileId: null,
    settings: { hqActiveSpace: null, activeRuntimeEnvironmentId: null },
    activeView: 'skills',
    sidebarOpen: true,
    web: false,
    setActiveView: (view: string) => {
      value.activeView = view
      value.notify()
    },
    setSidebarOpen: (open: boolean) => {
      value.sidebarOpen = open
    }
  }
  return value
})
vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => state,
    subscribeKeys: (_keys: string[], notify: () => void) => {
      state.notify = notify
      return () => {
        state.notify = () => {}
      }
    }
  }
}))
vi.mock('@/app-shell/platform/web-client-location', () => ({
  isWebClientLocation: () => state.web
}))

import { registerSettingsLeaveGuard } from '@/components/settings/page/settings-leave-guard'
import {
  currentRouterVisit,
  openSelectedRoute,
  routerScope,
  closeHqScreen,
  openHqScreen,
  showPlus,
  leavePlus
} from './hq-view'

describe('the HQ view', () => {
  beforeEach(() => {
    state.activeView = 'skills'
    state.sidebarOpen = true
    state.web = false
    state.activeOrcaProfileId = null
    state.settings = { hqActiveSpace: null, activeRuntimeEnvironmentId: null }
    vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) })
  })

  it('opens over the current view and closes back to it', () => {
    openHqScreen()
    expect(state.activeView).toBe('hq')
    closeHqScreen()
    expect(state.activeView).toBe('skills')
  })

  it('closes to the workbench when HQ was restored at startup', () => {
    state.activeView = 'hq'
    closeHqScreen()
    expect(state.activeView).toBe('terminal')
  })

  it('folds the sidebar away in the web client at phone width only', () => {
    openHqScreen()
    expect(state.sidebarOpen).toBe(true)
    closeHqScreen()
    state.web = true
    openHqScreen()
    expect(state.sidebarOpen).toBe(false)
  })

  it('keeps the settings draft on cancel and returns to settings after an approved switch', async () => {
    state.activeView = 'settings'
    let discard = false
    const unregister = registerSettingsLeaveGuard(async () => discard)
    try {
      await showPlus('og')
      expect(state.activeView).toBe('settings')
      await showPlus('hq')
      expect(state.activeView).toBe('settings')
      discard = true
      await showPlus('og')
      expect(state.activeView).toBe('og')
      leavePlus('og')
      expect(state.activeView).toBe('settings')
    } finally {
      unregister()
    }
  })

  it('clears a router visit before ordinary HQ entry even if the page never mounted', () => {
    state.activeView = 'og'
    const target = {
      id: 'selected',
      refId: 'version',
      kind: 'hq-intake',
      createdAt: 1,
      title: 'Export',
      body: null,
      room: null,
      project: null
    }
    const scope = routerScope(useAppStore.getState())
    expect(openSelectedRoute(target, scope)).toBe(true)
    expect(currentRouterVisit()).toMatchObject({ target })
    state.setActiveView('terminal')
    openHqScreen()
    expect(currentRouterVisit()).toBeNull()
    closeHqScreen()
  })

  it('invalidates the selected version across profile and runtime switches and on a normal HQ request', () => {
    state.activeView = 'og'
    const target = {
      id: 'selected',
      refId: 'version',
      kind: 'hq-intake',
      createdAt: 1,
      title: 'Export',
      body: null,
      room: null,
      project: null
    }
    const scope = routerScope(useAppStore.getState())
    state.settings.activeRuntimeEnvironmentId = 'remote'
    expect(openSelectedRoute(target, scope)).toBe(false)
    state.settings.activeRuntimeEnvironmentId = null
    expect(openSelectedRoute(target, scope)).toBe(true)
    state.activeOrcaProfileId = 'another'
    state.notify()
    expect(currentRouterVisit()).toBe('expired')
    openHqScreen()
    expect(currentRouterVisit()).toBeNull()
    closeHqScreen()
  })

  it('locks the same visit on a catalog change so the picker can expose unsent edits for copying', () => {
    state.activeView = 'og'
    const target = {
      id: 'sample',
      refId: 'version',
      kind: 'hq-intake',
      createdAt: 1,
      title: 'Export',
      body: null,
      room: null,
      project: null
    }
    openSelectedRoute(target, routerScope(useAppStore.getState()))
    state.repos = [{ id: 'new' }]
    state.notify()
    expect(currentRouterVisit()).toMatchObject({ target, stale: true })
    state.repos = []
    state.notify()
    expect(currentRouterVisit()).toMatchObject({ target, stale: true })
    state.setActiveView('terminal')
    expect(currentRouterVisit()).toBeNull()
  })

  it('disables delivery on a room broadcast but preserves the picker until a profile switch or exit', () => {
    state.activeView = 'og'
    const target = {
      id: 'incoming',
      refId: 'sample',
      kind: 'hq-intake',
      createdAt: 1,
      title: 'Request',
      body: null,
      room: null,
      project: null
    }
    const scope = routerScope(useAppStore.getState())
    state.settings.hqActiveSpace = 'other'
    expect(openSelectedRoute(target, scope)).toBe(false)
    state.settings.hqActiveSpace = null
    expect(openSelectedRoute(target, scope)).toBe(true)
    state.settings.hqActiveSpace = 'other'
    state.notify()
    expect(currentRouterVisit()).toMatchObject({ stale: true })
    state.settings.hqActiveSpace = null
    state.notify()
    expect(currentRouterVisit()).toMatchObject({ stale: true })
    state.activeOrcaProfileId = 'another'
    state.notify()
    expect(currentRouterVisit()).toBe('expired')
    state.setActiveView('terminal')
    expect(currentRouterVisit()).toBeNull()
  })
})
