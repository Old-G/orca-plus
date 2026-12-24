import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { hqIntakeBellItem } from '../../shared/hq-slack-intake'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import { closeTestStores, createStore, testState } from '../persistence/persistence-test-harness'
import { RuntimePulseCommands } from '../runtime/runtime-pulse-commands'
import { bindHqRouterMode, hqRouterMaySend } from './hq-router-mode'
import { ogeAnswerNow, ogeWhyNow, watchOgeView, type OgeViewWatch } from './oge-view-source'
import { setHqRouterEngine, setHqRouterMode } from './register-hq-router-mode'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  ipcMain: { handle: vi.fn() },
  safeStorage: { isEncryptionAvailable: () => false }
}))

let watch: OgeViewWatch | null = null
let db: PulseDb | null = null

afterEach(async () => {
  watch?.stop()
  db?.close()
  watch = null
  db = null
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

/** Two open messages of one person, which OGE's file puts in one talk. */
function twoMessages(): {
  commands: RuntimePulseCommands
  file: string
  write: (at: number) => void
} {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-router-engine-'))
  const file = join(testState.dir, 'hints.json')
  const pulse = new PulseDb(':memory:')
  db = pulse
  const cards = [1, 2].map((n) => {
    const { replaces: _replaces, ...input } = hqIntakeBellItem({
      channel: 'D1',
      ts: `${1_800_000_000 + n}.000100`,
      threadTs: null,
      author: 'Ann',
      authorSlackId: 'U1',
      venue: 'dm',
      text: `message ${n}`,
      links: [],
      files: [],
      permalink: null,
      at: n,
      via: 'mention',
      directRequest: true,
      repoId: null,
      project: null,
      summary: `message ${n}`
    })
    return pulse.addInboxItem(input).record.id
  })
  const write = (at: number): void =>
    writeFileSync(
      file,
      JSON.stringify({ v: 1, at, goodAt: at, hints: {}, talks: [{ id: 'talk:1', cards }] })
    )
  write(Date.now())
  return { commands: new RuntimePulseCommands(() => pulse), file, write }
}

it('the switch is off by default', async () => {
  const { commands, file } = twoMessages()
  const store = createStore()
  watch = watchOgeView(() => store.getSettings(), vi.fn(), file)
  await watch.check()
  expect(ogeAnswerNow()).toBeNull()
  expect(ogeWhyNow()).toBeNull()
  expect((await commands.pulseReadInbox(false)).map((row) => row.engine)).toEqual([
    undefined,
    undefined
  ])
})

it('the owner switches to OGE and back without a restart', async () => {
  const { commands, file, write } = twoMessages()
  const store = createStore()
  const raw = await commands.pulseReadInbox(false)
  const changed = vi.fn()
  const view = watchOgeView(() => store.getSettings(), changed, file)
  watch = view
  await view.check()

  // The disk answers only at the end: the cards must not wait for it.
  let written = (): void => {}
  const disk = new Promise<void>((resolve) => (written = resolve))
  const slow = {
    getSettings: () => store.getSettings(),
    updateSettings: store.updateSettings.bind(store),
    updateSettingsAndFlush: async (...args: Parameters<typeof store.updateSettingsAndFlush>) => {
      await disk
      return store.updateSettingsAndFlush(...args)
    }
  }
  const on = setHqRouterEngine(slow, view, 'oge')
  expect(ogeWhyNow()).toBeNull()
  await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1), { timeout: 2_000 })
  const byOge = await commands.pulseReadInbox(false)
  expect(byOge.map((row) => row.engine?.members.length)).toEqual([1, 1])

  const off = setHqRouterEngine(slow, view, 'orca')
  expect(changed).toHaveBeenCalledTimes(2)
  expect(await commands.pulseReadInbox(false)).toEqual(raw)

  // An answer read long ago gives no reason while the file is being read again.
  write(Date.now() - 121_000)
  const again = setHqRouterEngine(slow, view, 'oge')
  expect(ogeWhyNow()).toBeNull()
  await vi.waitFor(() => expect(ogeWhyNow()).toBe('stale'), { timeout: 2_000 })
  written()
  await Promise.all([on, off, again])
})

it('a file read while the switch was turned back is forgotten', async () => {
  const { file } = twoMessages()
  let engine: 'orca' | 'oge' = 'oge'
  const view = watchOgeView(() => ({ hqRouterEngine: engine }), vi.fn(), file)
  watch = view
  const reading = view.check()
  engine = 'orca'
  await reading
  engine = 'oge'
  expect(ogeAnswerNow()).toBeNull()
})

it('the switch is saved before the next start', async () => {
  const { file } = twoMessages()
  const store = createStore()
  const view = watchOgeView(() => store.getSettings(), vi.fn(), file)
  watch = view
  await setHqRouterEngine(store, view, 'oge')
  view.stop()
  await closeTestStores()

  const next = createStore()
  expect(next.getSettings().hqRouterEngine).toBe('oge')
  watch = watchOgeView(() => next.getSettings(), vi.fn(), file)
  await watch.check()
  expect(ogeAnswerNow()?.ok).toBe(true)
})
