import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { keepRunning, readLife, START_ME_AGAIN } from './oge-life'
import type { OgeUsage } from './oge-limits'
import { runLoop } from './oge-loop'
import { createPulseFixture } from './pulse-fixture'

let home: string
let swapMb: number | null
let rssMb: number
let said: string[]
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'oge-'))
  createPulseFixture(join(home, 'pulse.db'), 1).close()
  swapMb = 100
  rssMb = 50
  said = []
  vi.spyOn(console, 'log').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(home, { recursive: true, force: true })
})

const usage = async (): Promise<OgeUsage> => ({ rssMb, swapMb })
const tell = async (title: string): Promise<boolean> => said.push(title) > 0
const real = (onLook: Parameters<Parameters<typeof keepRunning>[2]>[0]): Promise<string> =>
  runLoop({ home, pulseDb: join(home, 'pulse.db'), runsDir: home }, [], 'test', {
    everyMs: 1,
    usage,
    onLook
  })
const start = (run = real, version = 'test'): Promise<number> =>
  keepRunning(home, version, run, { usage, tell, minuteMs: 5 })
const until = (what: () => boolean): Promise<void> =>
  vi.waitFor(() => expect(what()).toBe(true), { timeout: 5000, interval: 2 })
const pause = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 60))
const stopByHand = (): void => writeFileSync(join(home, 'STOP'), '')

test('a swap stop starts again by itself when swap falls', async () => {
  swapMb = 12_289
  const running = start()
  await until(() => said.length === 1)
  // Under the limit, yet too close to it; and a reading that failed says nothing.
  for (const near of [10_241, null]) {
    swapMb = near
    await pause()
    expect(readLife(home).running).toBe(false)
  }
  swapMb = 10_240
  await until(() => said.length === 2)
  expect(readLife(home)).toMatchObject({ running: true, down: { kind: 'swap', falls: 1 } })
  expect(said).toEqual(['OGE stopped', 'OGE is back'])
  stopByHand()
  expect(await running).toBe(0)
})

test('a STOP file stays stopped', async () => {
  swapMb = 12_289
  const running = start()
  await until(() => said.length === 1)
  stopByHand()
  swapMb = 100
  expect(await running).toBe(0)
  expect(await start()).toBe(0)
  expect(existsSync(join(home, 'STOP'))).toBe(true)
  expect(readLife(home)).toEqual({ running: false, down: null })
  expect(said).toEqual(['OGE stopped'])
})

test('a stopped OGE tells the owner once', async () => {
  swapMb = 12_289
  const first = start()
  await until(() => said.length === 1)
  process.emit('SIGTERM', 'SIGTERM')
  expect(await first).toBe(0)
  // The next process finds the same stop, and falls once more before it is steady.
  let runs = 0
  const second = start(async (onLook) => {
    if (++runs === 1) {
      throw new Error('disk is full')
    }
    return real(onLook)
  })
  await pause()
  expect(said).toEqual(['OGE stopped'])
  swapMb = 100
  await until(() => said.length === 2)
  await pause()
  expect(said).toEqual(['OGE stopped', 'OGE is back'])
  expect(runs).toBe(2)
  stopByHand()
  expect(await second).toBe(0)
})

test('a notice that did not go out is said again', async () => {
  swapMb = 12_289
  let tries = 0
  const running = keepRunning(home, 'test', real, {
    usage,
    tell: async () => ++tries === 3,
    minuteMs: 5
  })
  await until(() => tries === 3)
  await pause()
  expect(tries).toBe(3)
  stopByHand()
  await running
})

test('too much own memory asks launchd for a fresh process, which goes on', async () => {
  rssMb = 201
  expect(await start()).toBe(START_ME_AGAIN)
  rssMb = 50
  const fresh = start()
  await until(() => said.length === 2)
  stopByHand()
  expect(await fresh).toBe(0)
  expect(said).toEqual(['OGE stopped', 'OGE is back'])
})

test('a process cut off without a word is told by the next one', async () => {
  writeFileSync(join(home, 'life.json'), JSON.stringify({ running: true, down: null }))
  const running = start()
  await until(() => said.length === 2)
  stopByHand()
  await running
  expect(said).toEqual(['OGE stopped', 'OGE is back'])
})

test('each new fall within the hour waits twice as long, and a new version does not wait', async () => {
  const waits: number[] = []
  let runs = 0
  const falling = async (): Promise<string> => {
    const { down } = readLife(home)
    if (down) {
      waits.push(down.notBefore)
    }
    if (++runs > 4) {
      stopByHand()
    }
    throw new Error('boom')
  }
  const from = Date.now()
  await start(falling)
  // 5 + 10 + 20 + 40 ms
  expect(Date.now() - from).toBeGreaterThanOrEqual(75)
  expect(waits).toHaveLength(4)
  expect(said).toEqual(['OGE stopped'])

  rmSync(join(home, 'STOP'))
  const down = { ...readLife(home).down, kind: 'error', why: 'boom', since: 1, told: 1 }
  const wait = { backAt: null, falls: 6, notBefore: Date.now() + 1_000_000, version: 'old' }
  writeFileSync(
    join(home, 'life.json'),
    JSON.stringify({ running: false, down: { ...down, ...wait } })
  )
  let started = false
  await start(async () => {
    started = true
    stopByHand()
    return 'STOP file'
  }, 'new')
  expect(started).toBe(true)
})

test('a full disk does not make it repeat itself, a broken life.json does not keep it down', async () => {
  writeFileSync(join(home, 'life.json'), '{"running": tr')
  // Nothing can be written to the file from here on.
  mkdirSync(join(home, 'life.json.tmp'))
  vi.spyOn(console, 'error').mockImplementation(() => {})
  let runs = 0
  const running = start(async (onLook) =>
    ++runs > 3 ? real(onLook) : 'memory 201 MB is over 200 MB'
  )
  await until(() => said.length === 2)
  await pause()
  stopByHand()
  expect(await running).toBe(0)
  expect(runs).toBe(4)
  expect(said).toEqual(['OGE stopped', 'OGE is back'])
})

test('a signal during a notice is still a stop by hand', async () => {
  const signalled = async (title: string): Promise<boolean> => {
    process.emit('SIGTERM', 'SIGTERM')
    return tell(title)
  }
  const options = { usage, tell: signalled, minuteMs: 5 }
  rssMb = 201
  expect(await keepRunning(home, 'test', real, options)).toBe(0)
  rssMb = 50
  let passes = 0
  const code = await keepRunning(
    home,
    'test',
    (onLook) =>
      real((health) => {
        passes = health.passes
        return onLook(health)
      }),
    options
  )
  expect(code).toBe(0)
  expect(said).toEqual(['OGE stopped', 'OGE is back'])
  expect(passes).toBe(5)
})

test('it is back only after five full looks in a row', async () => {
  let runs = 0
  const looks = [...'nyyyynyyyyy'].map((look) => look === 'y')
  const toldAfter: number[] = []
  await start(async (onLook) => {
    if (++runs === 1) {
      throw new Error('boom')
    }
    for (const [index, complete] of looks.entries()) {
      const last = { rows: 0, plans: 0, events: 0, errors: {}, complete }
      await onLook({ passes: index + 1, last } as Parameters<typeof onLook>[0])
      if (said.includes('OGE is back')) {
        toldAfter.push(index + 1)
      }
    }
    return 'SIGTERM'
  })
  expect(toldAfter).toEqual([looks.length])
})

test('a notice macOS has not taken yet is still to be said after a restart', async () => {
  swapMb = 12_289
  let written: number | null | undefined
  const running = keepRunning(home, 'test', real, {
    usage,
    tell: async () => {
      written = readLife(home).down?.told
      return true
    },
    minuteMs: 5
  })
  await until(() => written !== undefined)
  stopByHand()
  await running
  expect(written).toBeNull()
})
