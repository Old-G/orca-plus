import { describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { SettingsUpdate } from '../../../../shared/rpc-contract/client-ui/client-settings-params'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { RuntimeClientSettingsController } from './runtime-client-settings'

vi.mock('../../../claude/agent-view/agent-view-service', () => ({
  getClaudeAgentViewService: () => ({ reconcile: vi.fn().mockResolvedValue(undefined) })
}))

function createHarness() {
  let stored: GlobalSettings = getDefaultSettings('/home/user')
  const store = {
    getSettings: () => stored,
    updateSettings: (updates: Partial<GlobalSettings>) => {
      stored = { ...stored, ...updates }
      return stored
    },
    onSettingsChanged: () => () => {},
    runDurableMutation: vi.fn()
  }
  return {
    store,
    controller: new RuntimeClientSettingsController(store, undefined, undefined, () => true)
  }
}

describe('ownerNames over settings.update', () => {
  it('accepts ownerNames through settings.update', async () => {
    const { store, controller } = createHarness()
    const before = store.getSettings().notifications

    const reply = await controller.update(
      SettingsUpdate.parse({ hostNotifications: { ownerNames: ['  Ann ', 'ann', '', 'Bo'] } })
    )

    expect(store.getSettings().notifications.ownerNames).toEqual(['Ann', 'Bo'])
    expect(store.getSettings().notifications.enabled).toBe(before.enabled)
    expect(reply.hostNotifications?.ownerNames).toEqual(['Ann', 'Bo'])
    expect(controller.get().hostNotifications?.ownerNames).toEqual(['Ann', 'Bo'])
  })

  it('rejects ownerNames that are not a list of strings', () => {
    expect(() => SettingsUpdate.parse({ hostNotifications: { ownerNames: 'Ann' } })).toThrow()
    expect(() => SettingsUpdate.parse({ hostNotifications: { ownerNames: [1] } })).toThrow()
  })
})
