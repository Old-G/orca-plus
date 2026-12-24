import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { buildOge } from '../../../scripts/oge/build.mjs'
import { createPulseFixture } from './pulse-fixture'

let dir: string
let pulseDb: string
let runsDir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'oge-'))
  pulseDb = join(dir, 'pulse.db')
  runsDir = join(dir, 'runs')
  mkdirSync(runsDir)
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function count(db: DatabaseSync, query: string): number {
  return Number(db.prepare(query).get()?.n)
}

test('a killed run resumes without loss or repeats', async () => {
  createPulseFixture(pulseDb, 4000).close()
  const outfile = join(dir, 'oge.mjs')
  await buildOge(outfile)
  const home = join(dir, 'home')
  const env = { ...process.env, OGE_HOME: home, OGE_PULSE_DB: pulseDb, OGE_RUNS_DIR: runsDir }
  const start = () =>
    spawn(process.execPath, [outfile, 'run'], {
      env: { ...env, OGE_PAGE_ROWS: '10', OGE_NOTICE: 'off' }
    })
  const messages = (): number => {
    try {
      const db = new DatabaseSync(join(home, 'oge.db'), { readOnly: true, timeout: 1000 })
      try {
        return count(db, 'SELECT COUNT(*) AS n FROM message')
      } finally {
        db.close()
      }
    } catch {
      return 0
    }
  }
  const waitFor = async (enough: number): Promise<number> => {
    const until = Date.now() + 40_000
    let seen = messages()
    while (seen < enough && Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, 5))
      seen = messages()
    }
    return seen
  }

  const first = start()
  const died = new Promise((resolve) => first.once('exit', resolve))
  await waitFor(1)
  first.kill('SIGKILL')
  await died
  const partial = messages()
  expect(partial).toBeGreaterThan(0)
  expect(partial).toBeLessThan(4000)

  const second = start()
  const left = new Promise((resolve) => second.once('exit', resolve))
  expect(await waitFor(4000)).toBe(4000)
  second.kill('SIGTERM')
  await left
  const db = new DatabaseSync(join(home, 'oge.db'))
  expect(count(db, "SELECT COUNT(*) AS n FROM event WHERE kind = 'message.added'")).toBe(4000)
  expect(
    count(db, "SELECT COUNT(DISTINCT entity_id) AS n FROM event WHERE kind = 'message.added'")
  ).toBe(4000)
  expect(
    count(db, "SELECT COUNT(*) AS n FROM event WHERE kind LIKE '%.changed' AND actor = 'reader'")
  ).toBe(0)
  // No part repeats itself either.
  expect(
    db
      .prepare(
        `SELECT actor, kind, entity_id, payload, COUNT(*) AS n FROM event
         GROUP BY actor, kind, entity, entity_id, payload HAVING n > 1`
      )
      .all()
  ).toEqual([])
  db.close()
}, 90_000)
