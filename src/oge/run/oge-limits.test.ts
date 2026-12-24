import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { dropForeignEnv } from './oge-config'
import { parseSwapUsedMb } from './oge-limits'
import { OgeStore } from '../store/oge-store'
import { judgeHealth, runLoop, type OgeHealth } from './oge-loop'
import { createPulseFixture } from './pulse-fixture'

let home: string
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'oge-'))
  createPulseFixture(join(home, 'pulse.db'), 1).close()
})
afterEach(() => rmSync(home, { recursive: true, force: true }))

const run = (usage: { rssMb: number; swapMb: number | null }) =>
  runLoop({ home, pulseDb: join(home, 'pulse.db'), runsDir: home }, [], 'test', {
    everyMs: 5,
    usage: async () => usage
  })

test('a STOP file stops OGE', async () => {
  const running = run({ rssMb: 50, swapMb: 100 })
  await new Promise((resolve) => setTimeout(resolve, 100))
  expect(existsSync(join(home, 'stopped.txt'))).toBe(false)
  writeFileSync(join(home, 'STOP'), '')
  expect(await running).toBe('STOP file')
})

test('too much memory stops OGE with a reason', async () => {
  expect(await run({ rssMb: 201, swapMb: 100 })).toBe('memory 201 MB is over 200 MB')
  expect(readFileSync(join(home, 'stopped.txt'), 'utf8')).toContain('memory 201 MB')
  expect(await run({ rssMb: 50, swapMb: 12_289 })).toBe('swap 12289 MB is over 12288 MB')
  expect(parseSwapUsedMb('total = 13312.00M  used = 12.50G  free = 1.00M')).toBe(12_800)
})

test('no token and no ORCA_ variable survives the start', () => {
  const env = {
    PATH: '/bin',
    OGE_HOME: '/x',
    SLACK_TOKEN: 'a',
    ORCA_PANE_KEY: 'b',
    GITLAB_TOKEN: 'c'
  }
  dropForeignEnv(env)
  expect(env).toEqual({ PATH: '/bin', OGE_HOME: '/x' })
})

test('a part that keeps failing is named and not ok, but the reading still counts', async () => {
  let looks = 0
  const weak = {
    row: 'g2' as const,
    name: 'weak',
    onEvents: () => {
      looks++
      throw new Error('boom')
    }
  }
  const config = { home, pulseDb: join(home, 'pulse.db'), runsDir: home }
  const after = async (passes: number) => {
    looks = 0
    rmSync(join(home, 'STOP'), { force: true })
    await runLoop(config, [weak], 'test', {
      everyMs: 1,
      usage: async () => {
        if (looks >= passes) {
          writeFileSync(join(home, 'STOP'), '')
        }
        return { rssMb: 50, swapMb: 100 }
      }
    })
    const store = new OgeStore(join(home, 'oge.db'))
    const state = store.as('test').state<OgeHealth>('health')!
    store.close()
    return judgeHealth({ ...state, stopped: null }, Date.now())
  }
  expect(await after(2)).toMatchObject({ ok: true, reading: true, broken: [] })
  expect(await after(5)).toMatchObject({ ok: false, reading: true, broken: ['part:weak: boom'] })
})
