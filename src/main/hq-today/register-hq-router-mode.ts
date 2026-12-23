// Custom build (hq-router mode): the owner's Auto / Manual switch, in force at once and kept on disk.
import { ipcMain } from 'electron'
import { hqRouterModeUpdate, type HqRouterMode } from '../../shared/hq-router-mode'
import type { Store } from '../persistence/loading-store/store'
import { bindHqRouterMode } from './hq-router-mode'

type ModeStore = Pick<Store, 'getSettings' | 'updateSettings' | 'updateSettingsAndFlush'>

/** In force before the disk write, which may wait for an earlier one; a failed write is thrown. */
export async function setHqRouterMode(store: ModeStore, mode: HqRouterMode): Promise<void> {
  const update = hqRouterModeUpdate(store.getSettings(), mode, Date.now())
  store.updateSettings(update, { notifyListeners: true })
  await store.updateSettingsAndFlush(update)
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
