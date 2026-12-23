// Custom build (hq): HQ's Orca+ settings in the paired web client. They live on the Mac: HQ loads
// them when it opens, every settings read then carries the last copy, and HQ's own edits (linked
// ClickUp lists, closed deferred sessions) are written back there, so phone and desktop share them.
import type { PreloadApi } from '../../../../preload/api-types'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import {
  HQ_CLIENT_WRITABLE_SETTING_KEYS,
  type HqClientSettings
} from '../../../../shared/hq-client-settings'
import { callRuntimeResult } from '../runtime/client/web-runtime-calls'

let lastHqSettings: Partial<GlobalSettings> = {}

// Why without the look: the web client keeps its own palette and decoration, which the Mac's would overwrite.
function shared({
  hqPlusPalette: _palette,
  hqPlusDecor: _decor,
  ...settings
}: HqClientSettings): HqClientSettings {
  return settings
}

export async function loadRuntimeHqSettings(): Promise<HqClientSettings> {
  const settings = shared(
    await callRuntimeResult<HqClientSettings>('hqProjects.settings', undefined, 15_000)
  )
  lastHqSettings = settings
  return settings
}

async function writeRuntimeHqSettings(updates: Partial<GlobalSettings>): Promise<void> {
  const changed = Object.fromEntries(
    HQ_CLIENT_WRITABLE_SETTING_KEYS.filter((key) => updates[key] !== undefined).map((key) => [
      key,
      updates[key]
    ])
  )
  if (Object.keys(changed).length > 0) {
    lastHqSettings = shared(
      await callRuntimeResult<HqClientSettings>('hqProjects.updateSettings', changed)
    )
  }
}

/** The web settings API, carrying HQ's settings from the Mac and writing HQ's edits back there. */
export function withRuntimeHqSettings<Api extends { settings: Partial<PreloadApi['settings']> }>(
  api: Api
): Api {
  const { settings } = api
  const { get, getSync, set } = settings
  return {
    ...api,
    settings: {
      ...settings,
      ...(get ? { get: async () => ({ ...(await get()), ...lastHqSettings }) } : {}),
      ...(getSync
        ? {
            getSync: () => {
              const local = getSync()
              return local ? { ...local, ...lastHqSettings } : local
            }
          }
        : {}),
      ...(set
        ? {
            set: async (updates: Partial<GlobalSettings>) => {
              const result = await set(updates)
              await writeRuntimeHqSettings(updates)
              return { ...result, ...lastHqSettings }
            }
          }
        : {})
    }
  }
}
