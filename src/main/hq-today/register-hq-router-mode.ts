// Custom build (hq-router mode): the owner's Auto / Manual switch, in force at once and kept on disk.
import { ipcMain } from 'electron'
import { hqRouterModeUpdate, type HqRouterMode } from '../../shared/hq-router-mode'
import type { CustomBuildSettings } from '../../shared/custom-build-settings'
import type { Store } from '../persistence/loading-store/store'
import { bindHqRouterMode } from './hq-router-mode'
import type { OgeViewWatch } from './oge-view-source'

type ModeStore = Pick<Store, 'getSettings' | 'updateSettings' | 'updateSettingsAndFlush'>

/** In force before the disk write, which may wait for an earlier one; a failed write is thrown. */
export async function setHqRouterMode(store: ModeStore, mode: HqRouterMode): Promise<void> {
  const update = hqRouterModeUpdate(store.getSettings(), mode, Date.now())
  store.updateSettings(update, { notifyListeners: true })
  await store.updateSettingsAndFlush(update)
}

/** Whose grouping and address the cards show: the view follows at once, not after the disk or the timer. */
export async function setHqRouterEngine(
  store: ModeStore,
  view: Pick<OgeViewWatch, 'check'>,
  engine: NonNullable<CustomBuildSettings['hqRouterEngine']>
): Promise<void> {
  const update = { hqRouterEngine: engine }
  store.updateSettings(update, { notifyListeners: true })
  void view.check().catch((error: unknown) => console.warn('[oge-view] check failed:', error))
  await store.updateSettingsAndFlush(update)
}

export function registerHqRouterEngine(store: ModeStore, view: Pick<OgeViewWatch, 'check'>): void {
  ipcMain.handle('hqRouter:setEngine', async (_event, engine: unknown) => {
    if (engine !== 'orca' && engine !== 'oge') {
      throw new Error('Unknown router engine')
    }
    await setHqRouterEngine(store, view, engine)
  })
}

export function registerHqRouterMode(store: ModeStore): void {
  bindHqRouterMode(() => store.getSettings())
  ipcMain.handle('hqRouter:setMode', async (_event, mode: unknown) => {
    if (mode !== 'auto' && mode !== 'manual') {
      throw new Error('Unknown router mode')
    }
    await setHqRouterMode(store, mode)
  })
}
