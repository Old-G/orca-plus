import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { OgePart } from '../kernel/part'
import { OgeStore } from '../store/oge-store'
import { runLoop, type OgeHealth } from './oge-loop'
import { createPulseFixture } from './pulse-fixture'

let home: string
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'oge-'))
  createPulseFixture(join(home, 'pulse.db'), 1).close()
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(home, { recursive: true, force: true })
})

/** Two looks and a stop; what the last health says. */
async function healthAfter(parts: readonly OgePart[]): Promise<OgeHealth> {
  let asked = 0
  await runLoop({ home, pulseDb: join(home, 'pulse.db'), runsDir: home }, parts, 'test', {
    everyMs: 1,
    usage: async () => {
      if (++asked === 3) {
        writeFileSync(join(home, 'STOP'), '')
      }
      return { rssMb: 50, swapMb: 100 }
    }
  })
  const store = new OgeStore(join(home, 'oge.db'), parts)
  try {
    return store.as('test').state<OgeHealth>('health')!
  } finally {
    store.close()
  }
}

test('a part without a service lives as before', async () => {
  let seen = 0
  const health = await healthAfter([
    { row: 'g2', name: 'plain', onEvents: (events) => void (seen += events.length) }
  ])
  expect(health).toMatchObject({ down: {}, off: {}, passes: 2, stopped: 'STOP file' })
  expect(health.last).toMatchObject({ errors: {}, complete: true })
  expect(seen).toBeGreaterThan(0)
})

test('a service that fails is named in health and stops nobody else', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  let seen = 0
  const stopped: string[] = []
  const service = (name: string, problem: string | null): OgePart => ({
    row: 'g8',
    name,
    start: () => ({
      problem: () => problem,
      stop: () => {
        stopped.push(name)
        throw new Error('stuck')
      }
    })
  })
  const health = await healthAfter([
    {
      row: 'g8',
      name: 'broken',
      start: () => {
        throw new Error('no secret')
      }
    },
    service('busy', 'the port is taken'),
    service('well', null),
    { row: 'g8', name: 'off', start: () => ({ off: 'not wanted' }) },
    { row: 'g2', name: 'plain', onEvents: (events) => void (seen += events.length) }
  ])
  expect(health.down).toEqual({ broken: 'no secret', busy: 'the port is taken' })
  expect(health.off).toEqual({ off: 'not wanted' })
  expect(health).toMatchObject({ passes: 2, last: { errors: {}, complete: true } })
  expect(seen).toBeGreaterThan(0)
  expect(stopped).toEqual(['busy', 'well'])
})
