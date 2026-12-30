import { expect, it, vi } from 'vitest'

const updater = vi.hoisted(() => ({
  setupAutoUpdater: vi.fn(),
  checkForUpdates: vi.fn(),
  checkForUpdatesFromMenu: vi.fn(),
  downloadUpdate: vi.fn(),
  applyAutomaticUpdatesSetting: vi.fn()
}))

vi.mock('../orca-plus/orca-plus-packaged-identity', () => ({
  ORCA_PLUS_STOCK_UPDATES_DISABLED: true
}))
vi.mock('./lifecycle/updater-setup', () => ({
  UpdaterSetup: class {
    constructor() {
      Object.assign(this, updater)
    }
  }
}))
vi.mock('../orca-profiles/cloud-auth/desktop-client-report', () => ({
  setDesktopReportUpdateStatus: vi.fn()
}))

it('never starts, checks or silently downloads stock Orca over Orca+', async () => {
  const service = await import('./updater-service')
  const slot = await import('./updater-service-slot')
  service.setupAutoUpdater(null)
  service.checkForUpdates()
  service.checkForUpdatesFromMenu()
  service.downloadUpdate()
  service.applyAutomaticUpdatesSetting()
  slot.applyAutomaticUpdatesSetting()
  for (const [name, call] of Object.entries(updater)) {
    expect(call, name).not.toHaveBeenCalled()
  }
})
