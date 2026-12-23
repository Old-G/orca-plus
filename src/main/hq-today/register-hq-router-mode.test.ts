import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { closeTestStores, createStore, testState } from '../persistence/persistence-test-harness'
import { bindHqRouterMode, hqRouterMaySend } from './hq-router-mode'
import { setHqRouterMode } from './register-hq-router-mode'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  ipcMain: { handle: vi.fn() },
  safeStorage: { isEncryptionAvailable: () => false }
}))

afterEach(async () => {
  bindHqRouterMode(null)
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

it('the router mode survives a restart', async () => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-router-mode-'))
  const store = createStore()
  bindHqRouterMode(() => store.getSettings())
  const saved = setHqRouterMode(store, 'manual')
  expect(hqRouterMaySend()).toBe(false)
  await saved
  await closeTestStores()

  const next = createStore()
  bindHqRouterMode(() => next.getSettings())
  expect(next.getSettings().hqRouterMode).toBe('manual')
  expect(hqRouterMaySend()).toBe(false)
})
